import { randomUUID } from 'node:crypto';
import { validateCard, renderWhere } from './where-store.js';
import { fetchWhereWeather, coarseLocation } from './where-weather.js';
const labels = { location_label: '地点', nickname: '地点昵称', battery_percent: '电量', status: '状态', mood: '心情' };
const TTL = 20 * 60e3;
export function createWhereTelegram({ ownerId, store, api, timeZone = 'UTC', icon = '✦', appUrl = '', batterySetupUrl = '', readBattery = null, weather = fetchWhereWeather, now = Date.now, log = () => {} }) {
  let draft = null;
  const ownMessage = m => Number.isSafeInteger(ownerId) && ownerId > 0 && m?.from?.id === ownerId && m?.chat?.type === 'private' && m.chat.id === ownerId;
  const active = () => { if (draft && now() - draft.createdAt > TTL) draft = null; return draft; };
  const send = async (text, reply_markup) => {
    const result = await api('sendMessage', { chat_id: ownerId, text, ...(reply_markup ? { reply_markup } : {}) });
    if (!result.ok) throw new Error('telegram_delivery_failed');
    return result.result;
  };
  const keyboard = d => ({ inline_keyboard: [
    ...(appUrl ? [[{ text: icon + ' 打开小标记', web_app: { url: appUrl } }]] : []),
    ...(batterySetupUrl ? [[{ text: '🔋 电量自动同步设置', web_app: { url: batterySetupUrl } }]] : []),
    [{ text: '📍 取一次位置', callback_data: `w:${d.id}:loc` }, { text: '地点', callback_data: `w:${d.id}:location_label` }],
    [{ text: '地点昵称', callback_data: `w:${d.id}:nickname` }, { text: '电量', callback_data: `w:${d.id}:battery_percent` }],
    [{ text: '状态', callback_data: `w:${d.id}:status` }, { text: '心情', callback_data: `w:${d.id}:mood` }],
    [{ text: '发送标记', callback_data: `w:${d.id}:send` }, { text: '取消', callback_data: `w:${d.id}:cancel` }],
  ] });
  const preview = async d => {
    const text = renderWhere({ ...d.fields, ...(d.weather ? { weather: d.weather } : {}) }, { timeZone, icon, draft: true }) + '\n\n改好以后再点「发送标记」。不取位置也可以手填地点。';
    if (d.previewId) {
      const result = await api('editMessageText', { chat_id: ownerId, message_id: d.previewId, text, reply_markup: keyboard(d) });
      if (result.ok || /message is not modified/i.test(result.description || '')) return;
    }
    d.previewId = (await send(text, keyboard(d)))?.message_id;
  };
  const cancel = async () => { draft = null; await send('这次标记已取消。', { remove_keyboard: true }); };
  return {
    async message(m) {
      const text = (m?.text || '').trim(), command = /^\/(where_recent|where|battery|cancel)(?:@[a-zA-Z0-9_]+)?(?:\s|$)/.exec(text)?.[1];
      const entry = text === icon + ' 留下我的标记';
      // Do not capture another feature's /cancel when no Where draft is open.
      if (command === 'cancel' && !active()) return false;
      if (!ownMessage(m)) return !!(command || entry);
      if (command === 'where' || entry) {
        draft = { id: randomUUID(), fields: {}, createdAt: now(), weather: null };
        await preview(draft); return true;
      }
      if (command === 'battery') {
        const kb = batterySetupUrl ? { inline_keyboard: [[{ text: '🔋 电量自动同步设置', web_app: { url: batterySetupUrl } }]] } : undefined;
        if (!readBattery) { await send('电量同步尚未启用。'); return true; }
        try { const b = readBattery(); await send(b ? '最近同步的手机电量：' + b.battery_percent + '%\n同步时间：' + b.reported_local + ' · ' + timeZone + (b.is_stale ? '\n这次同步有些旧了，当前电量可能已变化。' : '') : '还没有同步电量。先打开下面的设置，配置一次快捷指令。', kb); }
        catch { await send('电量暂时无法读取，请稍后再试。', kb); }
        return true;
      }
      if (command === 'where_recent') {
        try {
          const cards = store.recent();
          await send(cards.length ? cards.map(c => renderWhere(c, { timeZone, icon })).join('\n\n') + '\n\n以上是上报时的标记。时区：' + timeZone : '还没有标记。');
        } catch { await send('标记暂时无法读取，请稍后再试。'); }
        return true;
      }
      if (command === 'cancel') { await cancel(); return true; }
      const d = active(); if (!d) return false;
      if (m.location) {
        if (m.location.live_period || m.edit_date) { await send('请发送一次当前位置。实时位置不参与标记。'); return true; }
        const position = coarseLocation(m.location);
        if (!position) { await send('这次位置没有取到，可以手填地点。'); return true; }
        d.position = position; d.weather = await weather(position);
        if (active() !== d) return true;
        await send('已取一次位置' + (d.weather ? '和本次天气' : '，天气暂时没有取到') + '。地点可以改成你认得的名字。', { remove_keyboard: true });
        await preview(d); return true;
      }
      if (d.pending && m.reply_to_message?.message_id === d.pending.messageId && text) {
        const field = d.pending.field, value = text === '-' ? '' : text;
        let converted = value;
        if (field === 'battery_percent' && value !== '') converted = /^\d{1,3}$/.test(value) ? Number(value) : NaN;
        const next = { ...d.fields, [field]: converted };
        try { validateCard({ nickname: '预览', ...next }); }
        catch (e) { await send(e.message + ' 请继续回复刚才的填写提示，或 /cancel。'); return true; }
        d.fields = next; d.pending = null; await preview(d); return true;
      }
      return false;
    },
    async callback(q) {
      if (typeof q?.data !== 'string' || !q.data.startsWith('w:')) return false;
      if (!ownMessage({ from: q.from, chat: q.message?.chat })) {
        await api('answerCallbackQuery', { callback_query_id: q.id, text: '这个标记仅本人可用。' }); return true;
      }
      await api('answerCallbackQuery', { callback_query_id: q.id });
      const [, id, action] = q.data.split(':'), d = active();
      if (!d || d.id !== id || q.message.message_id !== d.previewId) { await send('这份草稿已结束，请用 /where 重新打开。'); return true; }
      if (action === 'cancel') { await cancel(); return true; }
      if (action === 'loc') {
        await send('点下面的按钮取一次位置。若不授权，仍可回到预览手填地点。', { keyboard: [[{ text: '📍 取一次位置', request_location: true }]], resize_keyboard: true, one_time_keyboard: true });
      } else if (action === 'send') {
        try {
          const saved = store.save(d.id, d.fields, d.weather);
          draft = null;
          await api('editMessageReplyMarkup', { chat_id: ownerId, message_id: d.previewId, reply_markup: { inline_keyboard: [] } });
          await send(saved.record ? renderWhere(saved.record, { timeZone, icon }) : '这条标记已保存过。', { remove_keyboard: true });
          log('[where] saved');
        } catch (e) {
          // A save failure keeps the draft; a delivery failure never rewrites it.
          await send(draft ? e.message : '标记已经保存，回执暂时没送到，可用 /where_recent 查看。');
        }
      } else if (labels[action]) {
        const hint = action === 'battery_percent' ? '0–100，' : '';
        const prompt = await send('回复这条消息填写' + labels[action] + '（' + hint + '填 - 清空）。', { force_reply: true, selective: true, input_field_placeholder: labels[action] });
        d.pending = { field: action, messageId: prompt.message_id };
      }
      return true;
    },
  };
}
