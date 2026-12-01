import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { StickerLibrary } from "../sticker-library.js";
import { stickerRpc, mountStickerMcp, stickerMcpConfig, createTurnStickerSender } from "../sticker-mcp.js";

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sticker-mcp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const library = new StickerLibrary({ file: path.join(dir, "stickers.json") });
  const item = library.add("抱抱", { file_id: "hug" });
  return { dir, library, item };
}
const call = (name, args, id = 1) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

test("only look/send are exposed; fuzzy/disabled/deleted targets cannot be sent", async t => {
  const { library, item } = setup(t);
  let sends = 0;
  const opts = { library, send: async () => { sends++; } };
  const list = await stickerRpc({ id: 1, method: "tools/list" }, opts);
  assert.deepEqual(list.result.tools.map(x => x.name), ["look", "send"]);
  const found = await stickerRpc(call("look", { query: "抱保" }), opts);
  assert.equal(JSON.parse(found.result.content[0].text).items[0].id, item.id);
  assert.equal((await stickerRpc(call("send", { identifier: "抱保" }), opts)).result.isError, true);
  assert.equal(sends, 0);
  assert.equal((await stickerRpc(call("send", { identifier: item.id }), opts)).result.isError, false);
  library.update(item.id, { ai_enabled: false });
  assert.equal((await stickerRpc(call("send", { identifier: item.id }), opts)).result.isError, true);
  library.remove(item.id);
  assert.equal((await stickerRpc(call("send", { identifier: item.id }), opts)).result.isError, true);
  assert.equal(sends, 1);
  for (const args of [{ query: 42 }, { query: "好".repeat(65) }, { limit: 100 }, { offset: -1 }, { foo: 1 }]) {
    assert.equal((await stickerRpc(call("look", args), opts)).result.isError, true);
  }
});

test("same-turn duplicate/concurrent sends are delivered once; a failure is never reported as success", async t => {
  const { item, library } = setup(t);
  let turn = {}, count = 0;
  const send = createTurnStickerSender({ getTurn: () => turn, send: async () => { count++; await new Promise(r => setTimeout(r, 5)); return true; } });
  await Promise.all([send(item), send(item)]);
  assert.equal(count, 1); assert.equal(turn.stickerDelivered, true);
  turn = {}; await send(item); assert.equal(count, 2);
  turn = {};
  const failed = createTurnStickerSender({ getTurn: () => turn, send: async () => false });
  const result = await stickerRpc(call("send", { identifier: item.id }), { library, send: failed });
  assert.equal(result.result.isError, true); assert.equal(turn.stickerDelivered, undefined);
  turn = null; await assert.rejects(send(item), /没有可发送/);
});

test("runtime MCP copy preserves the original tools and keeps its bearer credential private", t => {
  const { dir } = setup(t);
  const source = path.join(dir, ".mcp.json");
  const original = JSON.stringify({ mcpServers: { memory: { type: "http", url: "http://memory.test/mcp" } } });
  fs.writeFileSync(source, original);
  const copy = stickerMcpConfig(source, { port: 8787, token: "test-only" });
  assert.equal(fs.readFileSync(source, "utf8"), original);
  const cfg = JSON.parse(fs.readFileSync(copy, "utf8"));
  assert.equal(cfg.mcpServers.memory.url, "http://memory.test/mcp");
  assert.equal(cfg.mcpServers.stickers.headers.Authorization, "Bearer test-only");
  assert.equal(fs.statSync(copy).mode & 0o777, 0o600);
  fs.writeFileSync(source, "broken");
  assert.throws(() => stickerMcpConfig(source, { port: 8787, token: "test-only" }));
  assert.equal(fs.readFileSync(source, "utf8"), "broken");
});

test("HTTP endpoint requires bearer auth even for a loopback reverse proxy; only concise labels are logged", async t => {
  const { library, item } = setup(t);
  const logs = []; let sends = 0;
  const app = express(); app.use(express.json());
  mountStickerMcp(app, { library, token: "secret-test", send: async () => { sends++; }, log: (...args) => logs.push(args) });
  const server = app.listen(0, "127.0.0.1");
  await new Promise(r => server.once("listening", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/mcp/stickers`;
  const post = (data, authorization) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) }, body: JSON.stringify(data) });
  assert.equal((await post(call("send", { identifier: item.id }))).status, 403);
  assert.equal((await post(call("send", { identifier: item.id }), "Bearer wrong")).status, 403);
  assert.equal(sends, 0);
  const res = await post(call("send", { identifier: item.id }), "Bearer secret-test");
  assert.equal(res.status, 200); assert.equal(sends, 1);
  assert.deepEqual(logs, [["[sticker] 表情包"]]);
  assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" }, "Bearer secret-test")).status, 202);
  assert.equal((await fetch(url)).status, 405);
});
