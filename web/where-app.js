const tg = window.Telegram?.WebApp;
const $ = id => document.getElementById(id);
const form = $('form');
let position = null, draftId = null, sending = false;
tg?.ready(); tg?.expand();
const call = async (name, body = {}) => {
  if (!tg?.initData) throw new Error('请从 Telegram 的小标记按钮打开。');
  const response = await fetch('/where-app/api/' + name, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, initData: tg.initData }) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || '这次没有完成，请再试一次。'); return result;
};
const forgetPreview = async () => {
  const previous = draftId; draftId = null;
  if (previous) await call('cancel', { draft_id: previous }).catch(() => {});
};
$('locate').addEventListener('click', async () => {
  const button = $('locate'); button.disabled = true;
  $('location-status').textContent = '正在取这一次的位置…';
  try {
    const manager = tg?.LocationManager;
    if (!manager || !tg.isVersionAtLeast?.('8.0')) throw new Error('当前设备不支持，可以手填地点。');
    const raw = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('定位有些久，可以重试或手填地点。')), 12000);
      const get = () => manager.getLocation(value => { clearTimeout(timer); value ? resolve(value) : reject(new Error('没有取得定位权限，可以手填地点。')); });
      if (manager.isInited) get(); else manager.init(get);
    });
    // Exact coordinates remain transient in this callback; only coarse values go to the backend.
    if (!Number.isFinite(raw.latitude) || !Number.isFinite(raw.longitude)) throw new Error('这次位置没有取到，可以手填地点。');
    position = { latitude: Math.round(raw.latitude * 10) / 10, longitude: Math.round(raw.longitude * 10) / 10 };
    $('location-status').textContent = '已取得一次位置，将用附近区域查询天气。地点名由你填写。';
    button.textContent = '重新定位 ↗';
  } catch (e) { position = null; $('location-status').textContent = e.message; }
  finally { button.disabled = false; }
});
document.querySelectorAll('.choices button').forEach(button => button.addEventListener('click', () => {
  $('status').value = button.dataset.value;
  document.querySelectorAll('.choices button').forEach(other => other.setAttribute('aria-pressed', String(other === button)));
}));
form.addEventListener('submit', async event => {
  event.preventDefault(); $('error').textContent = ''; $('preview').disabled = true;
  try {
    await forgetPreview();
    const card = Object.fromEntries(new FormData(form));
    card.battery_percent = card.battery_percent === '' ? null : Number(card.battery_percent);
    const result = await call('preview', { card, position });
    draftId = result.draft_id; $('card').textContent = result.preview;
    form.hidden = true; $('confirmation').hidden = false;
  } catch (e) { $('error').textContent = e.message; }
  finally { $('preview').disabled = false; }
});
$('edit').addEventListener('click', async () => {
  if (sending) return;
  await forgetPreview(); $('confirmation').hidden = true; form.hidden = false;
});
$('send').addEventListener('click', async () => {
  if (sending || !draftId) return;
  sending = true; $('send').disabled = true; $('edit').disabled = true; $('send-error').textContent = '';
  try {
    await call('send', { draft_id: draftId });
    position = null; draftId = null;
    form.reset(); $('confirmation').hidden = true; $('cancel').hidden = true;
    $('saved').hidden = false; $('saved').textContent = '✦ 标记留下了。';
    // Close only after the backend has confirmed persistence.
    tg?.close();
  } catch (e) { $('send-error').textContent = e.message; }
  finally { sending = false; $('send').disabled = false; $('edit').disabled = false; }
});
$('cancel').addEventListener('click', async () => {
  if (sending) return;
  await forgetPreview(); position = null; form.reset(); tg?.close();
});
// No localStorage, background location watch or coordinate-bearing URL.
