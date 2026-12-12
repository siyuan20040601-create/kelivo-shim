import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWhereTelegram } from '../where-telegram.js';
import { WhereStore } from '../where-store.js';
function setup(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'where-tg-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new WhereStore({ file: path.join(dir, 'cards.json') }), calls = []; let id = 0;
  const api = async (method, payload) => { calls.push({ method, payload }); return { ok: true, result: { message_id: ++id } }; };
  const bot = createWhereTelegram({ ownerId: 123, store, api, timeZone: 'Asia/Ho_Chi_Minh', weather: async () => null, ...extra });
  const message = (text, extra = {}) => bot.message({ from: { id: 123 }, chat: { id: 123, type: 'private' }, text, ...extra });
  const panel = () => [...calls].reverse().find(c => c.method === 'sendMessage' && c.payload.reply_markup?.inline_keyboard);
  const button = (action, data = {}) => {
    const p = panel(), buttons = p.payload.reply_markup.inline_keyboard.flat();
    const callback_data = buttons.find(b => b.callback_data?.endsWith(':' + action)).callback_data;
    // The first sendMessage result determines the original preview ID.
    const previewId = calls.indexOf(p) + 1;
    return bot.callback({ id: 'q-' + calls.length, from: { id: 123 }, data: callback_data,
      message: { message_id: previewId, chat: { id: 123, type: 'private' } }, ...data });
  };
  const fill = async (field, value) => {
    await button(field);
    const prompt = calls.at(-1), promptId = calls.indexOf(prompt) + 1;
    return message(value, { reply_to_message: { message_id: promptId } });
  };
  return { store, calls, bot, message, button, fill };
}
test('preview stays unsaved; ordinary chat passes through; explicit fields save once and a stale callback cannot write again', async t => {
  const x = setup(t); await x.message('/where'); assert.deepEqual(x.store.recent(), []);
  assert.equal(await x.message('正常聊天不算地点'), false);
  await x.fill('location_label', '图书馆附近'); await x.fill('nickname', '靠窗那桌');
  await x.fill('battery_percent', '0'); await x.fill('status', '歇一会儿'); await x.fill('mood', '松了一口气');
  assert.equal(x.store.recent().length, 0);
  await Promise.all([x.button('send'), x.button('send')]);
  assert.equal(x.store.recent().length, 1); assert.equal(x.store.recent()[0].nickname, '靠窗那桌');
  assert.equal(x.store.recent()[0].battery_percent, 0);
  await x.message('/where_recent'); assert.match(x.calls.at(-1).payload.text, /上报时/);
  await x.button('send'); assert.equal(x.store.recent().length, 1);
});
test('refusing location still permits manual save; weather failure and missing battery are valid', async t => {
  const x = setup(t); await x.message('/where'); await x.button('loc');
  assert.equal(x.calls.at(-1).payload.reply_markup.keyboard[0][0].request_location, true);
  await x.fill('nickname', '只有自己懂的地点'); await x.button('send');
  assert.equal(x.store.recent()[0].weather, undefined); assert.equal(x.store.recent()[0].battery_percent, undefined);
  await x.message('/where'); await x.message('', { location: { latitude: 10.77321, longitude: 106.69876 } });
  await x.fill('location_label', '附近的小店'); await x.button('send');
  assert.equal(x.store.recent().length, 2); assert.ok(!fs.readFileSync(x.store.file, 'utf8').includes('106.69876'));
});
test('cancel, live location, unauthorized users/groups and expired drafts never save or disclose', async t => {
  let clock = Date.now(); const x = setup(t, { now: () => clock });
  await x.message('/where', { from: { id: 999 }, chat: { id: 999, type: 'private' } }); assert.equal(x.calls.length, 0);
  await x.message('/where', { chat: { id: 123, type: 'group' } }); assert.equal(x.calls.length, 0);
  await x.message('/where'); const count = x.calls.length;
  await x.button('send', { from: { id: 999 } }); assert.equal(x.calls.length, count + 1); assert.equal(x.calls.at(-1).method, 'answerCallbackQuery');
  await x.message('', { location: { latitude: 0, longitude: 0, live_period: 3600 } }); assert.match(x.calls.at(-1).payload.text, /实时位置/);
  await x.fill('nickname', '取消的草稿'); await x.message('/cancel'); assert.equal(x.store.recent().length, 0);
  assert.equal(await x.message('/cancel'), false);
  await x.message('/where'); await x.fill('nickname', '过期的草稿'); clock += 21 * 60e3;
  await x.button('send'); assert.equal(x.store.recent().length, 0);
});
