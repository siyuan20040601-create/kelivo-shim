// Two private cards, plus content-free receipt hashes for durable deduplication.
// Synchronous read/rename is one transaction in the single-process bot.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

export const DEFAULT_WHERE_FILE = '/persona/where-is-anan/recent.json';
const fields = { location_label: 120, nickname: 80, status: 60, mood: 120 };
export function validateCard(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('请填写地点。');
  const card = {};
  for (const [key, max] of Object.entries(fields)) {
    if (raw[key] === undefined || raw[key] === null || raw[key] === '') continue;
    if (typeof raw[key] !== 'string' || [...raw[key]].length > max) throw new Error('文字太长或格式不正确。');
    const text = raw[key].trim();
    if (text) card[key] = text;
  }
  if (!card.location_label && !card.nickname) throw new Error('请填写地点或地点昵称。');
  const battery = raw.battery_percent;
  if (battery !== undefined && battery !== null && battery !== '') {
    if (!Number.isInteger(battery) || battery < 0 || battery > 100) throw new Error('电量请填 0–100 的整数。');
    card.battery_percent = battery;
  }
  return card;
}

export class WhereStore {
  constructor({ file = DEFAULT_WHERE_FILE, now = Date.now } = {}) { this.file = file; this.now = now; }
  read() {
    let data;
    try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return { version: 1, cards: [], receipts: [] }; throw new Error('标记存储暂时无法读取。'); }
    if (data?.version !== 1 || !Array.isArray(data.cards) || data.cards.length > 2 || !Array.isArray(data.receipts)) throw new Error('标记存储暂时无法读取。');
    for (const c of data.cards) {
      validateCard(c);
      if (!c.report_id || !Number.isFinite(Date.parse(c.reported_at))) throw new Error('标记存储暂时无法读取。');
    }
    return data;
  }
  recent() { return this.read().cards; }
  save(reportId, raw, weather = null) {
    if (typeof reportId !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(reportId)) throw new Error('草稿已失效，请重新打开。');
    const card = validateCard(raw), data = this.read();
    const receipt = createHash('sha256').update(reportId).digest('hex');
    if (data.receipts.includes(receipt)) return { duplicate: true, record: data.cards.find(c => c.report_id === reportId) || null };
    const record = { report_id: reportId, reported_at: new Date(this.now()).toISOString(), ...card };
    if (weather && Number.isFinite(weather.temperature_c) && typeof weather.description === 'string' && Number.isFinite(Date.parse(weather.weather_at))) {
      record.weather = { temperature_c: weather.temperature_c, description: weather.description, code: weather.code };
      if (Number.isFinite(weather.apparent_temperature_c)) record.weather.apparent_temperature_c = weather.apparent_temperature_c;
      record.weather_at = weather.weather_at;
    }
    const next = { version: 1, cards: [record, ...data.cards].slice(0, 2), receipts: [...data.receipts, receipt] };
    const directory = path.dirname(this.file);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = this.file + '.tmp-' + randomUUID();
    let fd;
    try {
      fd = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(fd, JSON.stringify(next) + '\n'); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
      fs.renameSync(temporary, this.file);
      const parent = fs.openSync(directory, 'r'); try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
    } finally { if (fd !== undefined) fs.closeSync(fd); try { fs.unlinkSync(temporary); } catch {} }
    return { duplicate: false, record };
  }
}

export function whereTime(iso, timeZone = 'UTC') {
  return new Intl.DateTimeFormat('zh-CN', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}
export function renderWhere(card, { timeZone = 'UTC', icon = '✦', draft = false } = {}) {
  const lines = [icon + ' Where is AnAn' + (draft ? ' · 预览' : ' · ' + whereTime(card.reported_at, timeZone)),
    '安安在「' + (card.nickname || card.location_label || '还没填写地点') + '」。'];
  if (card.weather) lines.push('周围约 ' + Math.round(card.weather.temperature_c) + '°C，' + card.weather.description + '。');
  const details = [];
  if (card.battery_percent !== undefined) details.push('电量 ' + card.battery_percent + '%');
  if (card.status) details.push('状态：' + card.status);
  if (card.mood) details.push('心情：' + card.mood);
  if (details.length) lines.push(details.join(' · '));
  return lines.join('\n');
}
