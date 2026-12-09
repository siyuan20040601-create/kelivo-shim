import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CedarGameWatcher, gameControl, gamePrompt, roomsToAct } from "../cedar-game-watch.js";
import { patchCedarGameWatch } from "../scripts/install-cedar-game-watch.mjs";

const room = (overrides = {}) => ({ room_id: "ROOM1234", game_type: "gomoku", status: "playing",
  terminal: false, stake: 0, revision: 1, viewer_role: "ai", viewer_is_participant: true,
  viewer_seat: 1, current_actor: { seat: 1, player_id: "ai" }, ...overrides });
const response = rooms => new Response(JSON.stringify({ jsonrpc: "2.0", result: {
  content: [{ type: "text", text: JSON.stringify({ ok: true, rooms }) }],
} }), { status: 200 });
const settle = () => new Promise(r => setImmediate(() => setImmediate(r)));

function fixture(t, overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cedar-watch-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mcpConfig = path.join(dir, "mcp.json"), file = path.join(dir, "watch.json");
  fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { cedartoy: {
    type: "http", url: "https://cedar.invalid/", headers: { Authorization: "Bearer test-secret" },
  } } }));
  let clock = 100000, data = [room()], ready = true;
  const calls = [], wakes = [], notices = [];
  const watcher = new CedarGameWatcher({ file, mcpConfig, now: () => clock,
    canWake: () => ready, fetchImpl: async (...args) => { calls.push(args); return response(data); },
    wake: async e => { wakes.push(e); return true; }, notify: async s => notices.push(s), ...overrides });
  watcher.control("开启自动下棋");
  const realCancel = watcher.cancelWaits.bind(watcher);
  watcher.cancelWaits = async () => ({ cancelled: 0 });
  return { watcher, calls, wakes, notices, file, mcpConfig, realCancel,
    time: n => { clock += n; }, data: r => { data = r; }, ready: r => { ready = r; } };
}

test("waiting for the human never wakes the model; a new AI revision wakes once", async t => {
  const f = fixture(t);
  f.data([room({ current_actor: { seat: 0 } })]);
  for (let i = 0; i < 4; i++) await f.watcher.poll();
  assert.equal(f.calls.length, 4); assert.equal(f.wakes.length, 0);
  f.data([room()]); await f.watcher.poll(); await settle();
  for (let i = 0; i < 4; i++) await f.watcher.poll();
  assert.equal(f.wakes.length, 1);
  f.data([room({ revision: 2 })]); await f.watcher.poll(); await settle();
  assert.equal(f.wakes.length, 2);
  assert.notEqual(f.wakes[0].id, f.wakes[1].id);
  const sent = JSON.parse(f.calls[0][1].body);
  assert.equal(sent.params.arguments.action, "rooms");
  assert.equal(sent.params.arguments.params.wait, undefined);
});

test("chat has priority before and after the metadata request", async t => {
  const f = fixture(t);
  f.ready(false); await f.watcher.poll(); assert.equal(f.calls.length, 0);
  f.ready(true);
  f.watcher.fetch = async () => { f.ready(false); return response([room()]); };
  await f.watcher.poll(); await settle(); assert.equal(f.wakes.length, 0);
});

test("pause during a metadata request prevents a wake; pause during a move schedules no more", async t => {
  let release;
  const f = fixture(t, { fetchImpl: () => new Promise(r => { release = r; }) });
  const poll = f.watcher.poll();
  assert.match(f.watcher.control("暂停自动下棋"), /已暂停/);
  release(response([room()])); await poll; await settle();
  assert.equal(f.wakes.length, 0);
  let finish;
  f.watcher.fetch = async () => response([room()]);
  f.watcher.wake = () => new Promise(r => { finish = r; });
  f.watcher.control("开启自动下棋"); await f.watcher.poll(); await settle();
  assert.ok(f.watcher.inFlight);
  f.watcher.control("暂停自动下棋"); finish(true); await settle();
  await f.watcher.poll(); assert.equal(f.watcher.inFlight, null);
  assert.equal(JSON.parse(fs.readFileSync(f.file)).enabled, false);
});

test("dedup survives restart and unchanged turns retry at most twice", async t => {
  const f = fixture(t);
  await f.watcher.poll(); await settle();
  const restored = new CedarGameWatcher({ file: f.file, mcpConfig: f.mcpConfig,
    now: () => 100100, canWake: () => true, fetchImpl: async () => response([room()]),
    wake: async () => { throw new Error("duplicate after restart"); } });
  await restored.poll(); assert.equal(restored.inFlight, null);
  f.time(60000); await f.watcher.poll(); await settle(); assert.equal(f.wakes.length, 2);
  f.time(60000); await f.watcher.poll(); await settle();
  await f.watcher.poll(); assert.equal(f.wakes.length, 2); assert.equal(f.notices.length, 1);
  f.watcher.control("继续自动下棋"); await f.watcher.poll(); await settle();
  assert.equal(f.wakes.length, 3);
});

test("spectators, another AI, unknown actors, pending rooms and stakes do not trigger moves", () => {
  assert.deepEqual(roomsToAct({ ok: true, rooms: [
    room({ viewer_is_participant: false }), room({ viewer_role: "human" }),
    room({ current_actor: { seat: 2 } }), room({ current_actor: {} }),
    room({ stake: 1 }), room({ status: "pending" }), room({ terminal: true }),
    room({ revision: "1" }), room({ room_id: "bad\nmessage" }),
  ] }), []);
  assert.throws(() => roomsToAct({ rooms: [] }), /invalid/);
});

test("auth failure pauses safely and never exposes credentials or response bodies", async t => {
  const f = fixture(t, { fetchImpl: async () => new Response("secret response body", { status: 403 }) });
  await f.watcher.poll(); await settle();
  assert.equal(f.watcher.state.enabled, false); assert.equal(f.wakes.length, 0);
  const output = JSON.stringify({ state: f.watcher.state, status: f.watcher.statusText(), notices: f.notices });
  assert.doesNotMatch(output, /test-secret|secret response body/);
});

test("bad state remains paused without overwriting the damaged file", t => {
  const f = fixture(t); fs.writeFileSync(f.file, "broken");
  const broken = new CedarGameWatcher({ file: f.file, mcpConfig: f.mcpConfig });
  assert.equal(broken.state.enabled, false); assert.match(broken.control("开启自动下棋"), /修复/);
  assert.equal(fs.readFileSync(f.file, "utf8"), "broken");
});

test("explicit controls have a narrow scope; room numbers are never invitation codes", () => {
  assert.deepEqual(gameControl("开启自动下棋 room1234"), { action: "on", roomId: "ROOM1234" });
  assert.equal(gameControl("我们为什么不能开启自动下棋？"), null);
  assert.equal(gameControl("暂停"), null);
  assert.equal(gameControl("/gamewatch off").action, "off");
  assert.equal(gameControl("停止挂等").action, "off");
  const prompt = gamePrompt({ roomId: "ROOM1234", game: "gomoku", revision: 3 });
  assert.match(prompt, /不是邀请码/); assert.match(prompt, /一个合法动作/); assert.match(prompt, /wait=false/);
});

test("stop cancels remote waits outside a running model turn, without another wake", async t => {
  const f = fixture(t); f.watcher.cancelWaits = f.realCancel;
  let finish;
  f.watcher.wake = () => new Promise(r => { finish = r; });
  const actions = [];
  f.watcher.fetch = async (_url, options) => {
    const a = JSON.parse(options.body).params.arguments; actions.push(a.action);
    if (a.action === "rooms") return response([room()]);
    assert.equal(a.action, "cancel_wait");
    assert.equal(a.params.room_id, "ROOM1234");
    return new Response(JSON.stringify({ result: { content: [{ type: "text",
      text: JSON.stringify({ ok: true, status: "wait_cancelled" }) }] } }));
  };
  await f.watcher.poll(); await settle(); assert.ok(f.watcher.inFlight);
  assert.match(f.watcher.control("停止挂等"), /正在直接取消/);
  await settle();
  assert.ok(actions.includes("cancel_wait")); assert.ok(f.watcher.inFlight);
  assert.equal(f.watcher.state.enabled, false); assert.equal(f.notices.length, 1);
  finish(true); await settle(); await f.watcher.poll();
  assert.equal(f.watcher.inFlight, null);
});

test("installer preserves a deployment's server and is idempotent", () => {
  const current = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  assert.equal(patchCedarGameWatch(current), current);
  assert.match(current, /const gameControlReply = cedarGameWatch\?\.control\(text\)/);
  assert.match(current, /turn.kind === "game"/);
});
