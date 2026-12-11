// A separate web voice client for the existing resident conversation.
// It never spawns a model, changes a persona, or cancels the resident process.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { atomicWrite } from './session-state.js';
import { guardSpeech } from './speech-guard.js';

const BASE = '/call';
const UUID = /^[a-f0-9-]{36}$/i;
const escape = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const MODE = '（网页通话模式，仅本轮：对面用文字与你通话，沿用当前身份、记忆和关系。用英文自然口语回应，简短，通常1–4句。每句英文用<say>...</say>包住，紧接对应中文翻译<sub>...</sub>。只朗读say内的台词，不朗读动作、工具或翻译。不要虚构对方说过的话，不需开场测试或重建会话。）\n';

export function callLines(raw) {
  const clean = guardSpeech(raw).text.replace(/‖/g, '\n');
  const out = [];
  for (const m of clean.matchAll(/<say>([\s\S]*?)<\/say>\s*(?:<sub>([\s\S]*?)<\/sub>)?/gi)) {
    const spoken = m[1].replace(/<[^>]*>/g, '').trim();
    if (spoken) out.push({ spoken: spoken.slice(0, 1600), subtitle: (m[2] || '').replace(/<[^>]*>/g, '').trim().slice(0, 1600) });
  }
  if (out.length) return out.slice(0, 8);
  // Existing voice-marker responses remain usable without reading the markers.
  const voice = [...clean.matchAll(/[\[【]语音[\]】]([\s\S]*?)[\[【][/／]语音[\]】]/g)].map(m => m[1].trim()).filter(Boolean);
  if (voice.length) return voice.slice(0, 8).map(spoken => ({ spoken: spoken.slice(0, 1600), subtitle: '' }));
  // Never speak an unrecognized tool/protocol payload as a fallback.
  return [];
}

export async function residentReply({ upstream, key, text, id, fetcher = fetch }) {
  const r = await fetcher(new URL('/v1/messages', upstream), {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'idempotency-key': 'web-call:' + id },
    body: JSON.stringify({ stream: false, messages: [{ role: 'user', content: MODE + text }] }),
    signal: AbortSignal.timeout(10 * 60e3),
  });
  if (!r.ok) throw new Error(r.status === 409 ? '会话正在处理这条消息，请稍候。' : '张辰暂时没有接上，请稍后再试。');
  const j = await r.json();
  const raw = (j.content || []).filter(b => b.type === 'text').map(b => b.text || '').join('');
  if (!raw.trim()) throw new Error('这次没有收到回复，稍后再试。');
  return raw.slice(0, 24000);
}

export async function currentVoice({ upstream, key, fetcher = fetch }) {
  const r = await fetcher(new URL('/voice', upstream), { headers: { 'x-api-key': key }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('暂时读不到当前音色设置。');
  const j = await r.json();
  if (!j.ready || !j.cfg?.voiceId) throw new Error('当前语音服务尚未配置好。');
  return j.cfg;
}

export async function voiceAudio({ line, cfg, apiKey, signal, fetcher = fetch }) {
  const voice_settings = Object.fromEntries(['speed','stability','similarity_boost','style','use_speaker_boost'].filter(k => cfg[k] !== undefined).map(k => [k, cfg[k]]));
  const r = await fetcher('https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(cfg.voiceId) + '/stream?output_format=mp3_44100_128', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'xi-api-key': apiKey },
    body: JSON.stringify({ text: line.spoken, model_id: cfg.modelId, voice_settings }), signal,
  });
  if (!r.ok) throw new Error(r.status === 401 || r.status === 402 || r.status === 429 ? '语音额度或服务权限暂时不足，文字回复已保留。' : '这句语音暂时没有生成成功，文字回复已保留。');
  const data = Buffer.from(await r.arrayBuffer());
  if (!data.length || data.length > 3 * 1024 * 1024) throw new Error('语音未能正常生成，文字回复已保留。');
  return data;
}

export function createCallServer({ key, file, upstream, apiKey, name = '对话', reply, voice, speak, now = Date.now } = {}) {
  if (!key || !file) throw new Error('Call service requires existing authentication and private storage');
  let store = { version: 1, calls: [] };
  if (fs.existsSync(file)) {
    store = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (store.version !== 1 || !Array.isArray(store.calls)) throw new Error('Invalid call history; refusing to replace it');
    for (const c of store.calls) for (const m of c.messages || []) if (m.state === 'pending') m.state = 'uncertain';
  }
  const save = () => atomicWrite(file, JSON.stringify(store) + '\n');
  save();
  const sessions = new Map(), jobs = new Map();
  let failures = [], active = null;
  const getVoice = voice || (() => currentVoice({ upstream, key }));
  const getReply = reply || (args => residentReply({ upstream, key, ...args }));
  const getAudio = speak || (args => voiceAudio({ apiKey, ...args }));
  const prune = () => {
    for (const [t,s] of sessions) if (s.until < now()) sessions.delete(t);
    for (const [id,j] of jobs) if (j.done && j.at < now() - 15 * 60e3) jobs.delete(id);
  };
  const emit = (job, type, data) => {
    const event = { type, data, id: job.events.length + 1 };
    job.events.push(event);
    for (const sink of job.sinks) sink(event);
  };
  const run = async job => {
    const c = store.calls.find(c => c.id === job.callId), message = c.messages.find(m => m.id === job.id);
    try {
      emit(job, 'status', { text: '他正在想怎么回答…' });
      const raw = await getReply({ text: message.user, id: job.id });
      const lines = callLines(raw);
      message.reply = guardSpeech(raw).text; message.lines = lines; message.state = 'complete'; save();
      emit(job, 'reply', { lines, text: lines.length ? '' : message.reply });
      if (!lines.length) emit(job, 'warning', { text: '这次先收到文字回复，已保留在通话记录中。' });
      if (lines.length && !job.cancelled) {
        try {
          const cfg = await getVoice();
          let spokenChars = 0;
          for (let index = 0; index < lines.length; index++) {
            if (job.cancelled) break;
            spokenChars += lines[index].spoken.length;
            if (spokenChars > 4000) { emit(job, 'warning', { text: '这次回复较长，剩余内容可在通话记录里查看。' }); break; }
            emit(job, 'status', { text: index ? '他在继续说…' : '声音正在接通…' });
            const signal = AbortSignal.any([job.audioAbort.signal, AbortSignal.timeout(60000)]);
            const audio = await getAudio({ line: lines[index], cfg, signal });
            job.audioBytes = (job.audioBytes || 0) + audio.length;
            if (job.audioBytes > 4 * 1024 * 1024) { emit(job,'warning',{text:'剩余内容已保留在通话记录里。'}); break; }
            if (!job.cancelled) emit(job, 'audio', { index, audio: audio.toString('base64') });
          }
        } catch (e) { if (!job.cancelled) emit(job, 'warning', { text: e.message }); }
      }
    } catch (e) { message.state = 'error'; message.error = e.message; save(); emit(job, 'failure', { text: e.message }); }
    finally { job.done = true; active = null; emit(job, 'done', { cancelled: job.cancelled }); }
  };
  const headers = {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; media-src 'self' blob:; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    'Permissions-Policy': 'microphone=(), camera=()',
  };
  const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); };
  const loginPage = message => `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>通话</title><link rel="stylesheet" href="/call/app.css"><body class="door"><main class="login"><span class="eyebrow">A LITTLE CLOSER</span><h1>听见你的声音</h1><p>${escape(message || '输入聊天服务的主密钥，进入我们的通话。')}</p><form method="post" action="/call/login"><label for="key">主密钥</label><input id="key" name="key" type="password" autocomplete="current-password" required><button class="primary" type="submit">进入通话</button></form><small>使用当前聊天服务的主密钥。不是 OB 密码或语音平台密钥。</small></main></body></html>`;
  const bodyOf = async req => {
    let n = 0, chunks = [];
    for await (const chunk of req) { n += chunk.length; if (n > 12000) throw new Error('消息太长，请分成两句。'); chunks.push(chunk); }
    const raw = Buffer.concat(chunks).toString('utf8');
    return (req.headers['content-type'] || '').includes('application/json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw));
  };
  const server = http.createServer(async (req, res) => {
    for (const [h,v] of Object.entries(headers)) res.setHeader(h,v);
    try {
      prune();
      const u = new URL(req.url, 'http://localhost'), route = u.pathname;
      if (route === '/health' && req.method === 'GET') return json(res, 200, { ok: true, busy: !!active });
      if (req.method === 'POST') {
        let origin; try { origin = new URL(req.headers.origin); } catch {}
        if (!origin || !['http:','https:'].includes(origin.protocol) || origin.host !== req.headers.host || req.headers['sec-fetch-site'] === 'cross-site') return json(res,403,{ error: '请从本页提交。' });
      }
      if (req.method === 'GET' && ['/call/app.css','/call/app.js'].includes(route)) {
        res.setHeader('Content-Type', route.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8');
        return res.end(fs.readFileSync(new URL('./web/call-app.' + (route.endsWith('.css') ? 'css' : 'js'), import.meta.url)));
      }
      const token = (req.headers.cookie || '').split(';').map(s=>s.trim()).find(s=>s.startsWith('call_door='))?.slice(10);
      const session = token && sessions.get(token);
      if (route === '/call/login' && req.method === 'POST') {
        failures = failures.filter(t=>t > now() - 10*60e3);
        if (failures.length >= 5) { res.writeHead(429,{'Content-Type':'text/html; charset=utf-8'}); return res.end(loginPage('尝试太频繁，请10分钟后再试。')); }
        const body = await bodyOf(req);
        if (!equal(body.key,key)) { failures.push(now()); res.writeHead(401,{'Content-Type':'text/html; charset=utf-8'}); return res.end(loginPage('主密钥不对，请再确认一下。')); }
        if (sessions.size >= 32) sessions.delete(sessions.keys().next().value);
        const id = randomUUID(); sessions.set(id,{ until:now()+30*86400e3,csrf:randomUUID() });
        res.writeHead(303,{'Location':BASE,'Set-Cookie':`call_door=${id}; HttpOnly; Secure; SameSite=Strict; Path=/call; Max-Age=2592000`}); return res.end();
      }
      if (!session) {
        if (route === BASE || route === BASE + '/') { res.writeHead(401,{'Content-Type':'text/html; charset=utf-8'}); return res.end(loginPage()); }
        return json(res,401,{error:'请重新登录通话页面。'});
      }
      if (req.method === 'POST' && !equal(req.headers['x-call-csrf'], session.csrf)) return json(res,403,{error:'页面验证已过期，请刷新。'});
      if ((route === BASE || route === BASE + '/') && req.method === 'GET') { res.setHeader('Content-Type','text/html; charset=utf-8'); return res.end(fs.readFileSync(new URL('./web/call-app.html',import.meta.url))); }
      if (route === BASE+'/api/state' && req.method === 'GET') return json(res,200,{name,csrf:session.csrf,busy:!!active,activeJob:active?.id || null,calls:store.calls.map(c=>({id:c.id,started:c.started,ended:c.ended,count:c.messages.length})).reverse()});
      if (route === BASE+'/api/calls' && req.method === 'POST') {
        if (active) return json(res,409,{error:'上一句还在处理，请稍候。'});
        if (store.calls.length >= 1000) return json(res,409,{error:'通话记录已满，请先整理记录。'});
        const c={id:randomUUID(),started:new Date(now()).toISOString(),ended:null,messages:[]};store.calls.push(c);save();return json(res,201,c);
      }
      const history = route.match(/^\/call\/api\/calls\/([a-f0-9-]{36})$/i);
      if (history && req.method === 'GET') { const c=store.calls.find(c=>c.id===history[1]);return json(res,c?200:404,c||{error:'找不到这段通话。'}); }
      if (route === BASE+'/api/end' && req.method === 'POST') {
        const b=await bodyOf(req), c=store.calls.find(c=>c.id===b.callId);
        if (!c) return json(res,404,{error:'找不到这段通话。'});
        c.ended ||= new Date(now()).toISOString();save();
        if(active?.callId===c.id){active.cancelled=true;active.audioAbort.abort();}
        return json(res,200,{ok:true});
      }
      if (route === BASE+'/api/turn' && req.method === 'POST') {
        const b=await bodyOf(req);
        if (!UUID.test(b.id||'') || typeof b.text!=='string' || !b.text.trim() || b.text.length>1200) return json(res,400,{error:'请输入1–1200字的消息。'});
        const c=store.calls.find(c=>c.id===b.callId);
        if (!c || c.ended) return json(res,409,{error:'这段通话已结束，请重新接通。'});
        const previous=store.calls.flatMap(c=>c.messages).find(m=>m.id===b.id);
        if(previous) return previous.user===b.text.trim() && jobs.has(b.id) ? json(res,200,{id:b.id}) : json(res,409,{error:'这条消息已处理过，请查看通话记录。'});
        if(active) return json(res,409,{error:'上一句还在处理，请稍候。'});
        if (c.messages.length>=200 || JSON.stringify(store).length>12e6) return json(res,409,{error:'这段通话已很长，请结束后重新接通。'});
        c.messages.push({id:b.id,user:b.text.trim(),at:new Date(now()).toISOString(),state:'pending'});save();
        const j={id:b.id,callId:c.id,at:now(),events:[],sinks:new Set(),audioAbort:new AbortController(),cancelled:false,done:false};
        if(jobs.size>=6) { const old=[...jobs.values()].find(j=>j.done);if(old)jobs.delete(old.id); }
        jobs.set(j.id,j);active=j;json(res,202,{id:j.id});void run(j);return;
      }
      const stream=route.match(/^\/call\/api\/turn\/([a-f0-9-]{36})\/events$/i);
      if(stream && req.method==='GET') {
        const j=jobs.get(stream[1]);if(!j)return json(res,404,{error:'这段回复已保留在通话记录中。'});
        res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no','Connection':'keep-alive'});res.flushHeaders();
        const send=e=>res.write(`id: ${e.id}\nevent: ${e.type}\ndata: ${JSON.stringify(e.data)}\n\n`);
        const last=Number(req.headers['last-event-id']||0);
        for(const e of j.events)if(e.id>last)send(e);
        if(j.done)return res.end();
        const sink=e=>{send(e);if(e.type==='done')res.end();};j.sinks.add(sink);
        const timer=setInterval(()=>res.write(': keepalive\n\n'),15000);res.on('close',()=>{clearInterval(timer);j.sinks.delete(sink);});return;
      }
      if(route===BASE+'/api/interrupt'&&req.method==='POST') {
        const b=await bodyOf(req),j=jobs.get(b.id);if(j){j.cancelled=true;j.audioAbort.abort();}return json(res,200,{ok:true});
      }
      return json(res,404,{error:'找不到这个页面。'});
    } catch { if(!res.headersSent)return json(res,500,{error:'暂时没有接通，请稍后再试。'});res.end(); }
  });
  return server;
}
