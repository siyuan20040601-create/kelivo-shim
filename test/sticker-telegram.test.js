import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StickerLibrary } from "../sticker-library.js";
import { createStickerTelegram } from "../sticker-telegram.js";

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sticker-telegram-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const library = new StickerLibrary({ file: path.join(dir, "stickers.json") });
  const messages = [], requests = [], previews = [];
  let time = 100;
  const chat = { id: 123, type: "private" };
  const controller = createStickerTelegram({ library, getChatId: () => 123, now: () => time,
    api: async (method, payload) => { requests.push({ method, payload }); return { ok: true, result: { message_id: 88 } }; },
    sendText: async text => { messages.push(text); },
    sendSticker: async (id, opts) => { previews.push({ id, opts }); return true; } });
  const manage = (text = "", extra = {}) => controller.manage({ chat, ...extra }, text);
  return { library, messages, requests, previews, controller, manage, chat, setTime: v => { time = v; } };
}

test("normal stickers still reach AI; explicit reply intake supports animations and preserves IDs when renamed", async t => {
  const s = setup(t);
  const sticker = { file_id: "animated", file_unique_id: "unique", is_animated: true };
  assert.equal(await s.manage("", { sticker }), false);
  assert.equal(await s.manage("你看这个可爱吗"), false);
  assert.equal(await s.manage("入库:抱抱", { reply_to_message: { sticker } }), true);
  const item = s.library.find("抱抱"); assert.equal(item.is_animated, true);
  assert.equal(await s.manage(`改名表情:${item.id} 抱紧你`), true);
  assert.equal(s.library.find("抱紧你").id, item.id);
  await s.manage(`停用表情:${item.id}`);
  assert.equal(s.library.find(item.id, { aiOnly: true }), null);
  await s.manage(`启用表情:${item.id}`);
  assert.ok(s.library.find(item.id, { aiOnly: true }));
  await s.manage(`删除贴纸:${item.id}`);
  assert.equal(s.library.find(item.id), null);
});

test("pending intake expires, quoted stickers take precedence and invalid commands never enter AI history", async t => {
  const s = setup(t);
  await s.manage("", { sticker: { file_id: "old" } });
  s.setTime(100 + 11 * 60e3);
  assert.equal(await s.manage("入库:太晚了"), true);
  assert.equal(s.library.records().length, 0);
  assert.equal(await s.manage("入库:新图", { reply_to_message: { sticker: { file_id: "new", is_video: true } } }), true);
  assert.equal(s.library.find("新图").file_id, "new");
  assert.equal(await s.manage("/renamesticker"), true);
  assert.equal(await s.manage("/savesticker"), true);
  assert.equal(await s.manage("入库:别人", { chat: { id: 999, type: "private" } }), false);
});

test("search panels paginate; previews are private and stale/deleted callbacks never send a sticker", async t => {
  const s = setup(t);
  for (let i = 0; i < 10; i++) s.library.add("开心" + i, { file_id: "file" + i });
  assert.equal(await s.manage("表情包 开心"), true);
  const panel = s.requests.at(-1).payload;
  assert.equal(panel.reply_markup.inline_keyboard.length, 9);
  const data = panel.reply_markup.inline_keyboard[0][0].callback_data;
  assert.ok(Buffer.byteLength(data) <= 64);
  const callback = (data, extra = {}) => s.controller.callback({ id: "cb", data, from: { id: 123 }, message: { chat: s.chat, message_id: 88 }, ...extra });
  assert.equal(await callback("note:open:any"), false, "other callback features are left alone");
  await callback(data, { from: { id: 999 } }); assert.equal(s.previews.length, 0);
  await callback(data); assert.equal(s.previews.length, 1); assert.equal(s.previews[0].opts.aiOnly, false);
  await callback("stk:page:8");
  assert.equal(s.requests.at(-1).method, "editMessageText");
  assert.equal(s.requests.at(-1).payload.reply_markup.inline_keyboard.length, 3);
  s.library.remove(s.previews[0].id);
  await callback(data); assert.equal(s.previews.length, 1);
  await callback("stk:page:0", { message: { chat: s.chat, message_id: 77 } });
  assert.match(s.messages.at(-1), /已过期/);
});
