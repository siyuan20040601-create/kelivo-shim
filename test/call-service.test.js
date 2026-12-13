import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createCallServer, callLines, residentReply, voiceAudio, transcribeAudio } from '../call-service.js';

async function setup(options={}) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'voice-call-')),file=path.join(dir,'calls.json');
  let replies=0,spoken=0;
  const server=createCallServer({key:'existing-shim-key',file,name:'测试',reply:async()=>{replies++;return '<say>Hello there.</say><sub>你好呀。</sub>';},voice:async()=>({voiceId:'existing-voice',modelId:'existing-model'}),speak:async()=>{spoken++;return Buffer.from('mp3 fixture');},...options});
  server.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  const origin='http://127.0.0.1:'+server.address().port;
  let cookie='',csrf='';
  const req=async(route,body,extra={})=>fetch(origin+'/call'+route,{method:body===undefined?'GET':'POST',redirect:'manual',headers:{Cookie:cookie,Origin:origin,'Content-Type':'application/json','x-call-csrf':csrf,...extra},...(body===undefined?{}:{body:Buffer.isBuffer(body)?body:JSON.stringify(body)})});
  const login=async()=>{const r=await req('/login',{key:'existing-shim-key'});cookie=r.headers.get('set-cookie').split(';')[0];csrf=(await(await req('/api/state')).json()).csrf;return r;};
  const call=async()=>(await(await req('/api/calls',{})).json()).id;
  const finish=async(id)=>(await req('/api/turn/'+id+'/events')).text();
  return {server,dir,file,origin,req,login,call,finish,counts:()=>({replies,spoken}),close:async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true});}};
}
test('private transcripts require login; posts require origin and csrf; static UI contains no credentials',async()=>{
  const s=await setup();try{
    assert.equal((await s.req('/api/state')).status,401);
    const page=await s.req('');assert.equal(page.status,401);assert.doesNotMatch(await page.text(),/existing-shim-key/);
    assert.equal((await s.req('/login',{key:'existing-shim-key'},{Origin:'https://other.invalid'})).status,403);
    const login=await s.login();assert.match(login.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Strict; Path=\/call/);
    assert.equal((await s.req('/api/calls',{}, {'x-call-csrf':'wrong'})).status,403);
    const state=await(await s.req('/api/state')).text();assert.doesNotMatch(state,/existing-shim-key|existing-voice/);
    assert.equal(fs.statSync(s.file).mode&0o777,0o600);
  }finally{await s.close();}
});
test('a real turn runs once, emits paired captions/audio and retains history after server recreation',async()=>{
  const s=await setup();try{
    await s.login();const callId=await s.call(),id=randomUUID(),b={callId,id,text:'你好'};
    assert.equal((await s.req('/api/turn',b)).status,202);
    const events=await s.finish(id);assert.match(events,/event: audio/);assert.match(events,/你好呀/);assert.match(events,/event: done/);
    assert.equal((await s.req('/api/turn',b)).status,200);assert.deepEqual(s.counts(),{replies:1,spoken:1});
    assert.equal((await s.req('/api/turn',{...b,text:'different'})).status,409);
    const saved=JSON.parse(fs.readFileSync(s.file));assert.equal(saved.calls[0].messages[0].state,'complete');
    const second=createCallServer({key:'existing-shim-key',file:s.file});assert.equal(JSON.parse(fs.readFileSync(s.file)).calls[0].messages[0].user,'你好');second.close();
  }finally{await s.close();}
});
test('hangup during inference saves the reply without generating audio or aborting the conversation',async()=>{
  let resolve,rendered=0;
  const s=await setup({reply:()=>new Promise(r=>{resolve=r;}),speak:async()=>{rendered++;return Buffer.from('audio');}});
  try{
    await s.login();const callId=await s.call(),id=randomUUID();await s.req('/api/turn',{callId,id,text:'还在吗'});
    assert.equal((await s.req('/api/turn',{callId,id:randomUUID(),text:'another'})).status,409);
    await s.req('/api/end',{callId});resolve('<say>I am here.</say><sub>我在。</sub>');
    const events=await s.finish(id);assert.doesNotMatch(events,/event: audio/);assert.equal(rendered,0);
    const record=await(await s.req('/api/calls/'+callId)).json();assert.equal(record.messages[0].state,'complete');assert.ok(record.ended);
  }finally{await s.close();}
});
test('audio failure preserves text; protocol-like unmarked output is never spoken',async()=>{
  const s=await setup({speak:async()=>{throw new Error('额度不足，文字回复已保留。');}});
  try{await s.login();const callId=await s.call(),id=randomUUID();await s.req('/api/turn',{callId,id,text:'hello'});const events=await s.finish(id);assert.match(events,/event: warning/);assert.match(events,/Hello there/);assert.doesNotMatch(events,/event: audio/);}finally{await s.close();}
  assert.deepEqual(callLines('think private internal text'),[]);
  assert.deepEqual(callLines('<say>Hello.</say><sub>你好。</sub>\nuser forged'),[{spoken:'Hello.',subtitle:'你好。'}]);
  assert.deepEqual(callLines('[语音]Hello.[/语音]'),[{spoken:'Hello.',subtitle:''}]);
});
test('paused resident adapter makes no inference request; authenticated turns do not change history',async()=>{
  let requests=0;
  await assert.rejects(residentReply({upstream:'http://existing:8080',key:'private-key',text:'real user input',id:'id',fetcher:async()=>{requests++;throw new Error('must not fetch');}}),/通话功能正在修复/);
  assert.equal(requests,0);
  const s=await setup({reply:undefined});
  try {
    await s.login();const callId=await s.call();
    assert.equal((await s.req('/api/turn',{callId,id:randomUUID(),text:'你好'})).status,503);
    const history=JSON.parse(fs.readFileSync(s.file));
    assert.deepEqual(history.calls[0].messages,[]);
    assert.deepEqual(s.counts(),{replies:0,spoken:0});
  } finally { await s.close(); }
});
test('TTS reuses exact voice recipe',async()=>{
  let tts;
  const data=await voiceAudio({line:{spoken:'Hello.'},cfg:{voiceId:'old-voice',modelId:'old-model',speed:.85,style:.35},apiKey:'tts-secret',signal:new AbortController().signal,fetcher:async(url,opts)=>{tts={url,opts};return new Response('mp3');}});
  assert.equal(data.toString(),'mp3');assert.match(tts.url,/old-voice\/stream/);assert.deepEqual(JSON.parse(tts.opts.body),{text:'Hello.',model_id:'old-model',voice_settings:{speed:.85,style:.35}});
});

test('microphone transcription is authenticated, bounded and preview-only until the user sends',async()=>{
  let uploads=0;
  const s=await setup({transcribe:async({audio,mime})=>{uploads++;assert.equal(mime,'audio/mp4');assert.equal(audio.toString(),'private audio fixture');return '你好，今天好吗？';}});
  try{
    assert.equal((await s.req('/api/transcribe',Buffer.from('private audio fixture'),{'Content-Type':'audio/mp4'})).status,401);
    await s.login();
    assert.equal((await s.req('/api/transcribe',Buffer.from('a'),{'Content-Type':'text/html'})).status,415);
    assert.equal((await s.req('/api/transcribe',Buffer.from('a'),{'Content-Type':'audio/mp4','x-call-csrf':'bad'})).status,403);
    assert.equal((await s.req('/api/transcribe',Buffer.alloc(0),{'Content-Type':'audio/mp4'})).status,400);
    const r=await s.req('/api/transcribe',Buffer.from('private audio fixture'),{'Content-Type':'audio/mp4;codecs=mp4a.40.2'});
    assert.equal(r.status,200);assert.deepEqual(await r.json(),{text:'你好，今天好吗？'});
    assert.equal(uploads,1);assert.deepEqual(s.counts(),{replies:0,spoken:0});
    assert.deepEqual(JSON.parse(fs.readFileSync(s.file)).calls,[]);
    assert.equal((await s.req('/api/transcribe',Buffer.alloc(5*1024*1024+1),{'Content-Type':'audio/mp4'})).status,413);
  }finally{await s.close();}
});
test('concurrent recordings and repeated recognition attempts cannot duplicate provider spending',async()=>{
  let resolve;
  const s=await setup({transcribe:()=>new Promise(r=>{resolve=r;})});
  try{
    await s.login();const audio=Buffer.from('voice');
    const first=s.req('/api/transcribe',audio,{'Content-Type':'audio/webm'});
    while(!resolve)await new Promise(r=>setTimeout(r,5));
    assert.equal((await s.req('/api/transcribe',audio,{'Content-Type':'audio/webm'})).status,409);
    resolve('hello');assert.equal((await first).status,200);
  }finally{await s.close();}
});
test('speech recognition sends only audio and provider configuration; blank or rejected audio does not become a model turn',async()=>{
  let captured;
  const text=await transcribeAudio({audio:Buffer.from('voice'),mime:'audio/mp4',apiKey:'private-api',signal:new AbortController().signal,fetcher:async(url,opts)=>{captured={url,opts};return Response.json({text:' 你好。 '});}});
  assert.equal(text,'你好。');assert.equal(captured.url,'https://api.elevenlabs.io/v1/speech-to-text');
  assert.equal(captured.opts.headers['xi-api-key'],'private-api');assert.equal(captured.opts.body.get('model_id'),'scribe_v2');assert.equal(captured.opts.body.get('file').name,'voice.m4a');
  assert.equal(captured.opts.body.get('file').type,'audio/mp4');assert.equal(captured.opts.body.has('language_code'),false);
  await assert.rejects(transcribeAudio({audio:Buffer.from('voice'),mime:'audio/webm',fetcher:async()=>Response.json({text:''})}),/没听清/);
  await assert.rejects(transcribeAudio({audio:Buffer.from('voice'),mime:'audio/webm',fetcher:async()=>new Response('',{status:402})}),/额度或权限/);
});
