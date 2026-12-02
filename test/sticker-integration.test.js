// Run the real server and its actual Telegram/MCP wiring without contacting TG.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { PNG, upload } from "../dev/sticker-fixtures.mjs";

const root = path.resolve(import.meta.dirname, "..");
const pause = () => new Promise(r => setTimeout(r, 20));

test("real server registers its two tools, sends native stickers once, reloads old registries and keeps MCP auth", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sticker-wiring-"));
  const registry = path.join(dir, "stickers.json"), calls = path.join(dir, "telegram-calls.jsonl");
  const inputs = path.join(dir, "model-inputs.jsonl");
  fs.writeFileSync(registry, JSON.stringify({ 抱抱: { file_id: "test-hug" } }));
  fs.writeFileSync(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { memory: { type: "http", url: "http://memory.test/mcp" } } }));
  const preload = path.join(dir, "telegram-mock.mjs");
  fs.writeFileSync(preload, `
    import fs from 'node:fs';
    const fetchOriginal = globalThis.fetch;
    globalThis.fetch = async (url, opts = {}) => {
      const u = new URL(String(url));
      if (u.hostname !== 'api.telegram.org') return fetchOriginal(url, opts);
      const method = u.pathname.split('/').at(-1);
      if (method === 'getUpdates') {
        await new Promise(r => setTimeout(r, 50));
        return Response.json({ ok: true, result: [] });
      }
      const payload = typeof opts.body === 'string' ? JSON.parse(opts.body) : {};
      fs.appendFileSync(process.env.TEST_TG_CALLS, JSON.stringify({ method, payload }) + '\\n');
      if (Object.values(payload).some(value => value !== null && typeof value === 'object')) {
        return Response.json({ ok: false, error_code: 400, description: 'Structured parameters must be JSON strings' });
      }
      return Response.json({ ok: true, result: { message_id: 99, sticker: { file_id: 'test-hug' } } });
    };
  `);
  const cli = path.join(dir, "fake-sticker-claude.mjs");
  fs.writeFileSync(cli, `#!/usr/bin/env node
    import fs from 'node:fs';
    import readline from 'node:readline';
    const out = o => process.stdout.write(JSON.stringify(o) + '\\n');
    for await (const line of readline.createInterface({ input: process.stdin })) {
      const input = JSON.parse(line).message.content;
      fs.appendFileSync(process.env.TEST_AI_INPUTS, JSON.stringify(input) + '\\n');
      const text = typeof input === 'string' ? input : input.map(x => x.text || '').join('');
      if (text.includes('TOOL_STICKER')) {
        const arg = process.argv.indexOf('--mcp-config');
        const cfg = JSON.parse(fs.readFileSync(process.argv[arg + 1], 'utf8'));
        const tool = cfg.mcpServers.stickers;
        const rpc = async (name, args, id) => {
          const r = await fetch(tool.url, { method: 'POST', headers: { ...tool.headers, 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) });
          return (await r.json()).result;
        };
        const result = await rpc('look', { query: '抱抱' }, 1);
        const item = JSON.parse(result.content[0].text).items[0];
        out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: 'mcp__stickers__send', id: 'sticker-call' } } });
        const sent = await Promise.all([rpc('send', { identifier: item.id }, 2), rpc('send', { identifier: item.id }, 3)]);
        if (sent.some(r => r.isError)) throw new Error('tool failed');
      } else {
        out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '[贴纸:抱抱]' } } });
      }
      out({ type: 'result', subtype: 'success', usage: { output_tokens: 5 } });
    }
  `, { mode: 0o700 });
  const probe = net.createServer(); await new Promise(r => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port; await new Promise(r => probe.close(r));
  const base = `http://127.0.0.1:${port}`;
  const p = spawn(process.execPath, [path.join(root, "server.js")], { cwd: dir,
    env: { ...process.env, PORT: String(port), CLAUDE_BIN: cli, SHIM_KEY: "test-local-key", TG_BOT_TOKEN: "test-only-token",
      TG_CHAT_ID: "123", STICKER_REGISTRY: registry, SHIM_SESSION_DIR: "", MCP_CONFIG: ".mcp.json",
      STICKER_DIR: path.join(dir, "images"), STICKER_APP_URL: "https://stickers.example/sticker-app", TEST_AI_INPUTS: inputs,
      NODE_OPTIONS: `--import=${preload}`, TEST_TG_CALLS: calls, TIME_STAMP: "0", BARK_KEY: "", COMPACT_HOOK: "0",
      WINDOW_AUTO_ARCHIVE: "0", STATUS_WRITE_TOKEN: "", STICKER_TOOLS: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  p.stdout.on("data", x => { logs += x; }); p.stderr.on("data", x => { logs += x; });
  t.after(async () => {
    if (p.exitCode === null) { const done = new Promise(r => p.once("exit", r)); p.kill(); await done; }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base + "/health")).ok) { ready = true; break; } } catch {}
    if (p.exitCode !== null) break;
    await pause();
  }
  assert.ok(ready, logs);
  const send = async text => {
    const res = await fetch(base + "/messages", { method: "POST", headers: { "x-api-key": "test-local-key", "content-type": "application/json" },
      body: JSON.stringify({ stream: false, messages: [{ role: "user", content: text }] }) });
    assert.equal(res.status, 200, await res.clone().text());
    return res.json();
  };
  await send("TOOL_STICKER");
  const captured = fs.readFileSync(calls, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(captured.filter(x => x.method === "sendSticker").length, 1);
  assert.deepEqual(captured.find(x => x.method === "sendSticker").payload, { chat_id: 123, sticker: "test-hug" });
  const auth = { "x-api-key": "test-local-key" };
  const list = await (await fetch(base + "/stickers", { headers: auth })).json();
  assert.match(list.items[0].id, /^s-[a-f0-9]{12}$/);
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, ".mcp.json.stickers-runtime.json"), "utf8"));
  assert.ok(cfg.mcpServers.memory); assert.ok(cfg.mcpServers.stickers);
  assert.equal((await fetch(base + "/mcp/stickers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: 2, method: "tools/list" }) })).status, 403);
  assert.ok(!logs.includes("test-local-key"));
  assert.equal((await fetch(base + "/stickers/reload", { method: "POST", headers: auth })).status, 200);
  // Follow the real Mini App -> shared image -> submitTurn wiring into Claude.
  const params = new URLSearchParams({ user: JSON.stringify({ id: 123 }), auth_date: String(Math.floor(Date.now() / 1000)), query_id: "real-server-picture-query" });
  const secret = createHmac("sha256", "WebAppData").update("test-only-token").digest();
  params.set("hash", createHmac("sha256", secret).update([...params.entries()].map(([k, v]) => k + "=" + v).sort().join("\n")).digest("hex"));
  const appRequest = (route, body, token) => fetch(base + "/sticker-app/api/" + route, { method: "POST", headers: {
    "content-type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: JSON.stringify(body) });
  const session = await (await appRequest("session", { initData: params.toString() })).json();
  const imageItem = await (await appRequest("add", upload("图片表情"), session.token)).json();
  assert.equal(imageItem.number, "002");
  const submitted = await appRequest("send", { id: imageItem.id }, session.token);
  assert.equal(submitted.status, 200, await submitted.clone().text());
  let received;
  for (let i = 0; i < 100; i++) {
    const rows = fs.readFileSync(inputs, "utf8").trim().split("\n").map(JSON.parse);
    received = rows.find(row => Array.isArray(row) && row.some(b => b.type === "image"));
    if (received) break;
    await pause();
  }
  assert.ok(received, "actual image reaches the running Claude process");
  assert.deepEqual(Buffer.from(received.find(b => b.type === "image").source.data, "base64"), PNG);
  const after = fs.readFileSync(calls, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(after.filter(x => x.method === "answerWebAppQuery").length, 1);
  const menu = after.find(x => x.method === "setChatMenuButton").payload.menu_button;
  assert.equal(typeof menu, "string");
  assert.equal(JSON.parse(menu).text, "表情包");
  const result = after.find(x => x.method === "answerWebAppQuery").payload.result;
  assert.equal(typeof result, "string");
  assert.equal(JSON.parse(result).type, "photo");
});
