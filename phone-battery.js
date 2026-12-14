// A phone-owned, write-only upload. Stores one latest battery sample, never places.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { validateInitData } from './note-app.js';
import { whereTime } from './where-store.js';
export class PhoneBatteryStore {
  constructor({ file = '/persona/phone-battery/latest.json', now = Date.now } = {}) { this.file = file; this.now = now; }
  write(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(k => k !== 'battery_percent')
      || typeof raw.battery_percent !== 'number' || !Number.isFinite(raw.battery_percent) || raw.battery_percent < 0 || raw.battery_percent > 100) throw new Error('invalid_battery');
    const sample = { battery_percent: Math.round(raw.battery_percent), reported_at: new Date(this.now()).toISOString() };
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = this.file + '.tmp-' + randomUUID(); let fd;
    try { fd = fs.openSync(temp, 'wx', 0o600); fs.writeFileSync(fd, JSON.stringify(sample)+'\n'); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined; fs.renameSync(temp, this.file); }
    finally { if (fd !== undefined) fs.closeSync(fd); try { fs.unlinkSync(temp); } catch {} }
    return sample;
  }
  read({ timeZone = 'UTC' } = {}) {
    let b; try { b = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch(e) { if(e.code === 'ENOENT') return null; throw new Error('battery_unavailable'); }
    const age = this.now() - Date.parse(b.reported_at);
    if (!Number.isInteger(b.battery_percent) || b.battery_percent < 0 || b.battery_percent > 100 || !Number.isFinite(age) || age < 0) throw new Error('battery_unavailable');
    return { battery_percent: b.battery_percent, reported_at: b.reported_at, reported_local: whereTime(b.reported_at, timeZone), age_minutes: Math.floor(age / 60000), is_stale: age > 30*60e3 };
  }
}
const equal = (a,b) => { const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y); };
export function mountPhoneBattery(app, { store, token, botToken, ownerId, publicUrl, now = Date.now, log = () => {} }) {
  if (!token || token.length < 32 || !Number.isSafeInteger(ownerId) || ownerId <= 0) throw new Error('battery_configuration_required');
  const origin = new URL(publicUrl).origin;
  if (new URL(origin).protocol !== 'https:') throw new Error('battery_https_required');
  let writes = [];
  app.post('/phone-battery', (req,res) => {
    res.set('Cache-Control','no-store');
    if (!equal(req.get('authorization'), 'Bearer '+token)) return res.status(401).json({ok:false,error:'unauthorized'});
    writes = writes.filter(t=>now()-t<60000);
    if(writes.length>=30)return res.status(429).json({ok:false,error:'try_later'});
    try { const sample=store.write(req.body);writes.push(now());log('[battery] synced');res.json({ok:true,reported_at:sample.reported_at}); }
    catch(e) { res.status(e.message==='invalid_battery'?400:503).json({ok:false,error:e.message==='invalid_battery'?'invalid_battery':'storage_unavailable'}); }
  });
  app.get('/phone-battery', (_req,res)=>res.status(405).end());
  app.use('/battery-setup', (_req,res,next)=>{res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'none'; script-src 'self' https://telegram.org; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org https://*.telegram.org"});next();});
  for(const [suffix,name,type] of [['','battery-setup.html','html'],['/app.js','battery-setup.js','application/javascript'],['/app.css','battery-setup.css','text/css']]) {
    app.get('/battery-setup'+suffix,(_req,res)=>res.type(type).send(fs.readFileSync(new URL('./web/'+name,import.meta.url),'utf8')));
  }
  app.post('/battery-setup/api/config',(req,res)=>{
    const v=validateInitData(req.body?.initData,botToken,{now:now(),maxAgeMs:30*60e3});
    if(!v.ok)return res.status(401).json({error:'请从 Telegram 的电量同步按钮打开。'});
    if(v.userId!==ownerId)return res.status(403).json({error:'仅本人可用。'});
    res.json({write_url:origin+'/phone-battery',write_token:token});
  });
}
