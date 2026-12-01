import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHmac } from "node:crypto";
import express from "express";
import { StickerLibrary } from "../sticker-library.js";
import { StaticStickerImages } from "../sticker-images.js";
import { mountStickerApp, stickerAppUrl } from "../sticker-app.js";
import { PNG, JPEG, upload } from "../dev/sticker-fixtures.mjs";

export function signedStickerInit(token, { user = 123, query = "test-query", time = Date.now() } = {}) {
  const params = new URLSearchParams({ user: JSON.stringify({ id: user }), auth_date: String(Math.floor(time / 1000)), ...(query ? { query_id: query } : {}) });
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  const hash = createHmac("sha256", secret).update([...params.entries()].map(([k, v]) => k + "=" + v).sort().join("\n")).digest("hex");
  params.set("hash", hash); return params.toString();
}

async function setup(t, { failSend = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sticker-app-"));
  const library = new StickerLibrary({ file: path.join(dir, "stickers.json") });
  const images = new StaticStickerImages({ directory: path.join(dir, "images"), library });
  const calls = [], selections = [];
  let now = Date.now();
  const app = express(); app.use(express.json({ limit: "2mb" }));
  mountStickerApp(app, { library, images, botToken: "test-bot-token", getChatId: () => 123,
    publicUrl: "https://stickers.example/sticker-app", now: () => now,
    api: async (method, payload) => { calls.push({ method, payload }); await new Promise(r => setTimeout(r, 5)); return { ok: !failSend }; },
    getImage: item => images.read(item), onSelected: (item, image, receipt) => { selections.push({ item, image, receipt }); } });
  const server = app.listen(0, "127.0.0.1"); await new Promise(r => server.once("listening", r));
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (route, { token, body, method = body ? "POST" : "GET" } = {}) => fetch(base + "/sticker-app/api/" + route, { method,
    headers: { ...(token ? { Authorization: "Bearer " + token } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  const session = async (opts) => (await request("session", { body: { initData: signedStickerInit("test-bot-token", { time: now, ...opts }) } })).json();
  return { dir, library, images, calls, selections, base, request, session, advance: ms => { now += ms; } };
}

test("drawer is private; owner can add, preview, search, edit and delete actual static images", async t => {
  const s = await setup(t);
  const page = await fetch(s.base + "/sticker-app");
  assert.equal(page.status, 200); assert.match(await page.text(), /id="file"/);
  assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
  assert.equal((await s.request("library")).status, 401);
  for (const initData of [signedStickerInit("wrong"), signedStickerInit("test-bot-token", { time: Date.now() - 2 * 3600e3 })]) {
    assert.equal((await s.request("session", { body: { initData } })).status, 401);
  }
  assert.equal((await s.request("session", { body: { initData: signedStickerInit("test-bot-token", { user: 999 }) } })).status, 403);
  const { token } = await s.session();
  const added = await s.request("add", { token, body: upload() }); assert.equal(added.status, 201);
  const item = await added.json(); assert.equal(item.number, "001"); assert.equal(item.description, "期待、开心和崇拜");
  assert.equal((await s.request("image/" + item.id)).status, 401);
  const image = await s.request("image/" + item.id, { token });
  assert.equal(image.headers.get("content-type"), "image/png"); assert.deepEqual(Buffer.from(await image.arrayBuffer()), PNG);
  const list = await (await s.request("library?query=" + encodeURIComponent("崇拜"), { token })).json();
  assert.equal(list.items[0].id, item.id); assert.equal(list.items[0].file_id, undefined); assert.equal(list.items[0].image_file, undefined);
  assert.equal((await s.request("edit", { token, body: { id: item.id, name: "开心", description: "满眼期待", ai_enabled: false } })).status, 200);
  assert.equal(s.library.find("001", { aiOnly: true }), null);
  assert.equal((await s.request("delete", { token, body: { id: item.id } })).status, 200);
  assert.equal((await s.request("image/" + item.id, { token })).status, 400);
});

test("select sends a real user photo, delivers original pixels to AI exactly once, and expires its temporary media URL", async t => {
  const s = await setup(t), { token } = await s.session();
  const item = await (await s.request("add", { token, body: upload() })).json();
  const send = () => s.request("send", { token, body: { id: item.id, web_app_query_id: "untrusted-ignored" } });
  const results = await Promise.all([send(), send()]);
  assert.ok(results.every(r => r.status === 200)); assert.equal(s.calls.length, 1); assert.equal(s.selections.length, 1);
  const call = s.calls[0]; assert.equal(call.method, "answerWebAppQuery"); assert.equal(call.payload.web_app_query_id, "test-query");
  assert.equal(call.payload.result.type, "photo"); assert.equal(call.payload.result.input_message_content, undefined);
  const shareUrl = new URL(call.payload.result.photo_url); assert.equal(shareUrl.origin, "https://stickers.example");
  assert.ok(!shareUrl.href.includes(token));
  const publicImage = await fetch(s.base + shareUrl.pathname);
  assert.equal(publicImage.status, 200); assert.deepEqual(Buffer.from(await publicImage.arrayBuffer()), JPEG);
  const actual = s.selections[0].image;
  assert.equal(actual.type, "image"); assert.equal(actual.source.media_type, "image/png");
  assert.deepEqual(Buffer.from(actual.source.data, "base64"), PNG, "not a text substitute or merely a thumbnail");
  assert.equal((await send()).status, 200); assert.equal(s.calls.length, 1);
  s.advance(6 * 60e3); assert.equal((await fetch(s.base + shareUrl.pathname)).status, 404);
  s.advance(31 * 60e3); assert.equal((await s.request("library", { token })).status, 401);
});

test("Telegram failure never becomes an AI message; missing signed query cannot send and URLs must be trusted HTTPS", async t => {
  const s = await setup(t, { failSend: true }), { token } = await s.session();
  const item = await (await s.request("add", { token, body: upload() })).json();
  for (let i = 0; i < 2; i++) assert.equal((await s.request("send", { token, body: { id: item.id } })).status, 400);
  assert.equal(s.calls.length, 1); assert.equal(s.selections.length, 0);
  const blank = await s.session({ query: "" }); assert.equal(blank.can_send, false);
  assert.equal((await s.request("send", { token: blank.token, body: { id: item.id } })).status, 400);
  assert.equal(stickerAppUrl("https://stickers.example/sticker-app/"), "https://stickers.example/sticker-app");
  for (const url of ["http://localhost/sticker-app", "https://user:pass@example.test/sticker-app", "https://example.test/wrong", "https://example.test/sticker-app?token=x"]) assert.throws(() => stickerAppUrl(url));
});
