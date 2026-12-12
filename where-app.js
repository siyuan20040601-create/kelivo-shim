import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { validateInitData } from './note-app.js';
import { validateCard, renderWhere } from './where-store.js';
import { coarseLocation, fetchWhereWeather } from './where-weather.js';
export function whereAppUrl(raw) {
  if (!raw) return '';
  const u = new URL(raw);
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || u.pathname.replace(/\/$/, '') !== '/where-app') throw new Error('Invalid Where app URL');
  return u.origin + '/where-app';
}
export function mountWhereApp(app, { store, botToken, ownerId, api, timeZone = 'UTC', icon = '✦', weather = fetchWhereWeather, now = Date.now, log = () => {} }) {
  const drafts = new Map(), ttl = 20 * 60e3;
  const prune = () => { for (const [id, d] of drafts) if (now() - d.createdAt > ttl) drafts.delete(id); };
  app.use('/where-app', (_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; script-src 'self' https://telegram.org; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org https://*.telegram.org" });
    next();
  });
  for (const [suffix, file, type] of [['', 'where-app.html', 'html'], ['/app.js', 'where-app.js', 'application/javascript'], ['/app.css', 'where-app.css', 'text/css']]) {
    app.get('/where-app' + suffix, (_req, res) => res.type(type).send(fs.readFileSync(new URL('./web/' + file, import.meta.url), 'utf8')));
  }
  const auth = (req, res) => {
    const v = validateInitData(req.body?.initData, botToken, { now: now(), maxAgeMs: 30 * 60e3 });
    if (!v.ok) { res.status(401).json({ error: '请回到 Telegram，重新打开小标记。' }); return false; }
    if (!Number.isSafeInteger(ownerId) || ownerId <= 0 || v.userId !== ownerId) { res.status(403).json({ error: '这个小标记仅本人可用。' }); return false; }
    // Signed Mini App identity is sufficient; direct navigation has no initData.
    return true;
  };
  app.post('/where-app/api/preview', async (req, res) => {
    if (!auth(req, res)) return;
    prune();
    if (drafts.size >= 50) return res.status(429).json({ error: '草稿有些多，请稍后再试。' });
    try {
      const fields = validateCard(req.body?.card), position = coarseLocation(req.body?.position);
      const current = position ? await weather(position) : null;
      const id = randomUUID(), d = { createdAt: now(), fields, weather: current, done: false };
      drafts.set(id, d);
      const card = { ...fields, ...(current ? { weather: { temperature_c: current.temperature_c, description: current.description } } : {}) };
      res.json({ draft_id: id, preview: renderWhere(card, { timeZone, icon, draft: true }), weather_available: !!current });
    } catch { res.status(400).json({ error: '请填写地点或昵称，并检查电量是否为 0–100 的整数。' }); }
  });
  app.post('/where-app/api/cancel', (req, res) => {
    if (!auth(req, res)) return;
    drafts.delete(req.body?.draft_id); res.json({ ok: true });
  });
  app.post('/where-app/api/send', async (req, res) => {
    if (!auth(req, res)) return;
    prune(); const id = req.body?.draft_id, d = drafts.get(id);
    if (!d) return res.status(409).json({ error: '预览已过期，请重新预览后发送。' });
    if (d.done) return res.json({ ok: true, duplicate: true, reported_at: d.reported_at });
    let saved;
    try { saved = store.save(id, d.fields, d.weather); }
    catch { return res.status(503).json({ error: '标记没有存好，草稿还在，可以重试。' }); }
    d.done = true; d.reported_at = saved.record?.reported_at;
    delete d.fields; delete d.weather;
    let receiptSent = false;
    if (!saved.duplicate && saved.record) {
      try { receiptSent = !!(await api('sendMessage', { chat_id: ownerId, text: renderWhere(saved.record, { timeZone, icon }) })).ok; } catch {}
    }
    log('[where] saved');
    res.json({ ok: true, duplicate: saved.duplicate, reported_at: d.reported_at, receipt_sent: receiptSent });
  });
}
