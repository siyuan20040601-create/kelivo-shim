import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(new URL("../server.js", import.meta.url)));
const sleep = ms => new Promise(r => setTimeout(r, ms));
test("real shim polling wakes only for the AI; controls and ordinary chat remain available", { timeout: 15000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cedar-shim-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const port = await new Promise(resolve => {
    const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  const stateFile = path.join(dir, "watch.json"), roomFile = path.join(dir, "rooms.json");
  const inputFile = path.join(dir, "input.txt"), pollsFile = path.join(dir, "polls.txt");
  const room = { room_id: "ROOM1234", game_type: "gomoku", status: "playing", stake: 0,
    revision: 1, viewer_role: "ai", viewer_is_participant: true, viewer_seat: 1, current_actor: { seat: 0 } };
  fs.writeFileSync(roomFile, JSON.stringify([room]));
  fs.writeFileSync(stateFile, JSON.stringify({ version: 1, enabled: true, roomIds: [], attempts: {} }));
  fs.writeFileSync(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: {
    cedartoy: { type: "http", url: "https://cedar.invalid/" },
  } }));
  const child = spawn(process.execPath, ["--import", path.join(root, "dev/fake-cedar-network.mjs"), path.join(root, "server.js")], {
    cwd: dir, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env,
      PORT: String(port), SHIM_KEY: "test-key", CLAUDE_BIN: path.join(root, "dev/fake-claude.mjs"),
      FAKE_INPUT_OUT: inputFile, FAKE_CEDAR_ROOMS: roomFile, FAKE_CEDAR_POLLS: pollsFile,
      CEDAR_GAME_WATCH_FILE: stateFile, CEDAR_GAME_WATCH_INTERVAL_MS: "1000",
      TG_BOT_TOKEN: "123:fake", TG_CHAT_ID: "42", STICKER_TOOLS: "0", STICKER_REGISTRY: path.join(dir, "stickers.json"),
      STICKER_DIR: path.join(dir, "stickers"), SHIM_SESSION_DIR: "", REPORT_TOKEN: "",
      BARK_KEY: "", ELEVENLABS_API_KEY: "", EARS_URL: "", COMPACT_HOOK: "0", TIME_STAMP: "0",
    },
  });
  let logs = ""; child.stdout.on("data", x => { logs += x; }); child.stderr.on("data", x => { logs += x; });
  t.after(() => child.kill());
  const base = `http://127.0.0.1:${port}`;
  const text = () => fs.existsSync(inputFile) ? fs.readFileSync(inputFile, "utf8") : "";
  const games = () => text().split("【CedarToy 对局事件】").length - 1;
  const say = async message => {
    const response = await fetch(base + "/messages", { method: "POST",
      headers: { "content-type": "application/json", "x-api-key": "test-key" },
      body: JSON.stringify({ stream: false, messages: [{ role: "user", content: message }] }) });
    return response.json();
  };
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + "/health")).ok) { ready = true; break; } } catch {}
    if (child.exitCode !== null) break;
    await sleep(100);
  }
  assert.ok(ready, logs);
  await sleep(1200);
  assert.ok(fs.existsSync(pollsFile)); assert.equal(games(), 0);
  await say("我们先正常聊一句"); assert.match(text(), /我们先正常聊一句/);
  const beforeStatus = text(); const status = await say("自动下棋状态");
  assert.match(status.content[0].text, /已开启/); assert.equal(text(), beforeStatus);
  room.current_actor.seat = 1; room.revision = 2;
  fs.writeFileSync(roomFile, JSON.stringify([room]));
  for (let i = 0; i < 35 && games() === 0; i++) await sleep(100);
  assert.equal(games(), 1, logs);
  await sleep(300); await say("落子后我仍然能聊天"); assert.match(text(), /落子后我仍然能聊天/);
  const paused = await say("暂停自动下棋"); assert.match(paused.content[0].text, /已暂停/);
  room.revision = 3; fs.writeFileSync(roomFile, JSON.stringify([room]));
  await sleep(1300); assert.equal(games(), 1);
  const health = await (await fetch(base + "/health")).json();
  assert.equal(health.ok, true); assert.equal(health.busy, false);
});
