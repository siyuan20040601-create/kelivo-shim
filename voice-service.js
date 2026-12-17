import http from 'node:http';
import fs from 'node:fs';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { atomicWrite } from './session-state.js';
import { speechTurn, spokenText } from './voice-bridge.js';
import { englishSegments } from './voice-english.js';
import {createCallControls,callControlRpc} from './call-control.js';

const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const invitationParam=value=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value)?value:'';
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export function createVoiceService({key,file,name='通话',captionNames=[],createToken,residentReply,renderReply,controlKey,notifyInvite,publicUrl,now=Date.now}) {
  if (!key || !file || !createToken || !residentReply || !renderReply) throw new Error('Voice service configuration incomplete');
  const sessions=new Map(),sockets=new Map(),pending=new Map(),captionStreams=new Map();let failures=[],issuing=false,chain=Promise.resolve(),liveSequence=0;
  let store=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{version:1,calls:[]};
  if(store.version!==1||!Array.isArray(store.calls))throw new Error('Refusing to replace invalid voice history');
  for(const c of store.calls){if(!c.ended){c.ended=new Date(now()).toISOString();c.endReason||='service-restarted';}for(const m of c.messages)if(m.state==='pending')m.state='uncertain';}
  const liveState=c=>{const m=c.messages.at(-1);return {revision:`${m?`${m.id}:${m.state}:${m.renderState}:${m.stage||''}`:'empty'}:${c.ended||''}:${m?.responseSentAt||''}:${JSON.stringify(c.agentEnd||null)}`,sequence:liveSequence,speed:c.speed||1,ended:!!c.ended,endReason:c.endReason||null,agentEnd:c.agentEnd||null,message:m?{id:m.id,text:m.text,at:m.at,stage:m.stage||null,state:m.state,renderState:m.renderState,responseSentAt:m.responseSentAt||null,segments:m.segments||[],error:m.renderError||m.error||null}:null};};
  const publish=c=>{const streams=captionStreams.get(c.id);if(!streams)return;const value=liveState(c);for(const stream of streams){if(stream.revision!==value.revision&&!stream.res.destroyed){stream.res.write('data: '+JSON.stringify(value)+'\n\n');stream.revision=value.revision;}if(c.ended)stream.res.end();}};
  const save=()=>{atomicWrite(file,JSON.stringify(store)+'\n');liveSequence++;for(const c of store.calls)publish(c);};save();
  const active=()=>store.calls.find(c=>!c.ended&&now()-Date.parse(c.started)<31*60000);
  const controls=createCallControls({store,save,active,notifyInvite,publicUrl,name,captionNames,now});
  const end=(c,reason='manual')=>{if(c){c.ended||=new Date(now()).toISOString();c.endReason||=reason;sockets.get(c.conversationId)?.close();sockets.delete(c.conversationId);save();}};
  const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
  const body=async req=>{let size=0,parts=[];for await(const p of req){size+=p.length;if(size>8000)throw new Error('body too large');parts.push(p);}const s=Buffer.concat(parts).toString();return req.headers['content-type']?.includes('application/json')?JSON.parse(s||'{}'):Object.fromEntries(new URLSearchParams(s));};
  const login=(message,invite='')=>`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>语音通话</title><link rel="stylesheet" href="/call/app.css"><body class="door"><main class="login"><span class="eyebrow">A LITTLE CLOSER</span><h1>听见彼此</h1><p>${esc(message||'输入原聊天服务的主密钥，进入语音通话。')}</p><form method="post" action="/call/login"><input type="hidden" name="invite" value="${esc(invite)}"><label for="key">主密钥</label><input id="key" name="key" type="password" autocomplete="current-password" required><button class="primary">进入通话</button></form><small>接通后可以直接说话，页面会显示识别文字。</small></main></body></html>`;
  const server=http.createServer(async(req,res)=>{
    // Native form POSTs derive Origin from this policy. `no-referrer` makes
    // Origin null even for our own login form, conflicting with the POST guard.
    // same-origin retains that header locally and sends no cross-origin referrer.
    Object.entries({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'same-origin',
      'Permissions-Policy':'microphone=(self), camera=()',
      'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://api.elevenlabs.io wss://api.elevenlabs.io https://*.livekit.cloud wss://*.livekit.cloud https://*.elevenlabs.io wss://*.elevenlabs.io; media-src 'self' blob:; img-src 'self' data:; worker-src blob:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"}).forEach(([k,v])=>res.setHeader(k,v));
    try{
      const requestUrl=new URL(req.url,'http://localhost'),route=requestUrl.pathname;
      if(route==='/call/internal/mcp'){
        if(req.method!=='POST')return json(res,405,{error:'method not allowed'});
        if(!controlKey||!eq(req.headers.authorization,'Bearer '+controlKey)||req.headers.origin||req.headers['sec-fetch-site']==='cross-site')return json(res,403,{error:'forbidden'});
        const b=await body(req),batch=Array.isArray(b)?b:[b];if(!batch.length||batch.length>10)return json(res,400,{error:'invalid batch'});
        const replies=[];for(const msg of batch){const r=await callControlRpc(msg,controls);if(r)replies.push(r);}
        if(!replies.length){res.writeHead(202);return res.end();}return json(res,200,Array.isArray(b)?replies:replies[0]);
      }
      if(req.method==='POST'){
        let origin;try{origin=new URL(req.headers.origin);}catch{}
        if(!origin||origin.host!==req.headers.host||req.headers['sec-fetch-site']==='cross-site')return json(res,403,{error:'请从通话页面操作。'});
      }
      if(route==='/health'&&req.method==='GET')return json(res,200,{ok:true,transport:'speech-engine',busy:!!active()});
      // Serve the pinned SDK's exact worklet under script-src 'self'; its
      // default blob/data loader is blocked by our intentionally strict CSP.
      if(route==='/call/raw-audio-processor.js'&&req.method==='GET'){res.setHeader('Content-Type','text/javascript; charset=utf-8');return res.end(fs.readFileSync(new URL('./deploy/voice/node_modules/@elevenlabs/client/worklets/rawAudioProcessor.js',import.meta.url)));}
      const assets={'/call/app.css':['voice-app.css','text/css'],'/call/app.js':['voice-app.bundle.js','text/javascript']};
      if(assets[route]&&req.method==='GET'){const [f,t]=assets[route];res.setHeader('Content-Type',t+'; charset=utf-8');return res.end(fs.readFileSync(new URL('./web/'+f,import.meta.url)));}
      if(route==='/call/preview'&&req.method==='GET'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(fs.readFileSync(new URL('./web/voice-app.html',import.meta.url)));}
      for(const [id,s]of sessions)if(s.until<now())sessions.delete(id);
      const token=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('voice_door='))?.slice(11),session=sessions.get(token);
      if(route==='/call/login'&&req.method==='POST'){
        const b=await body(req),invite=invitationParam(b.invite);
        failures=failures.filter(t=>t>now()-600000);if(failures.length>=5){res.writeHead(429,{'Content-Type':'text/html; charset=utf-8'});return res.end(login('尝试较多，请10分钟后再试。',invite));}
        if(!eq(b.key,key)){failures.push(now());res.writeHead(401,{'Content-Type':'text/html; charset=utf-8'});return res.end(login('主密钥不对，请再确认一下。',invite));}
        if(sessions.size>=32)sessions.delete(sessions.keys().next().value);
        const t=randomUUID();sessions.set(t,{until:now()+30*86400000,csrf:randomUUID()});res.writeHead(303,{'Location':invite?'/call?invite='+invite:'/call','Set-Cookie':`voice_door=${t}; HttpOnly; Secure; SameSite=Strict; Path=/call; Max-Age=2592000`});return res.end();
      }
      if(!session){if(['/call','/call/'].includes(route)){res.writeHead(401,{'Content-Type':'text/html; charset=utf-8'});return res.end(login('',invitationParam(requestUrl.searchParams.get('invite'))));}return json(res,401,{error:'请先登录通话页面。'});}
      if(req.method==='POST'&&!eq(req.headers['x-call-csrf'],session.csrf))return json(res,403,{error:'页面验证已过期，请刷新。'});
      if(['/call','/call/'].includes(route)&&req.method==='GET'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(fs.readFileSync(new URL('./web/voice-app.html',import.meta.url)));}
      if(route==='/call/api/state'&&req.method==='GET')return json(res,200,{name,csrf:session.csrf,transport:'speech-engine',busy:!!active(),calls:store.calls.map(c=>({id:c.id,started:c.started,ended:c.ended,count:c.messages.length})).reverse()});
      const invitation=route.match(/^\/call\/api\/invitations\/([a-f0-9-]{36})$/i);
      if(invitation&&req.method==='GET'){const i=controls.invitation(invitation[1]);return json(res,i?200:404,i||{error:'找不到这条来电邀请。'});}
      if(route==='/call/api/decline'&&req.method==='POST'){
        const b=await body(req);
        if(!controls.invitation(b.invitationId))return json(res,404,{error:'找不到这条来电邀请。'});
        return json(res,200,controls.decline(b.invitationId));
      }
      if(route==='/call/api/playback-complete'&&req.method==='POST'){
        const b=await body(req),c=store.calls.find(c=>c.id===b.callId);
        try{const done=controls.acknowledge(c,b);if(done)end(c,'agent-ended');return json(res,200,{ok:true,ended:done});}
        catch{return json(res,409,{error:'挂断请求已失效或语音尚未发送。'});}
      }
      if(route==='/call/api/connect'&&req.method==='POST'){
        const input=await body(req);
        const opening=input.invitationId?controls.openingFor(input.invitationId):null;
        if(input.invitationId&&!opening)return json(res,409,{error:'这条来电邀请已失效，你可以直接拨回。'});
        if(issuing||active())return json(res,409,{error:'已有通话正在进行，请先挂断。'});
        session.starts=(session.starts||[]).filter(t=>t>now()-60000);
        if(session.starts.length>=4)return json(res,429,{error:'接通有些频繁，请稍后再试。'});
        if(store.calls.length>=1000||JSON.stringify(store).length>12000000)return json(res,409,{error:'通话记录已满，请先整理。'});
        issuing=true;session.starts.push(now());
        try{
          const t=await createToken({firstMessage:!!opening});if(!t.token||!t.conversationId)throw new Error('Invalid provider token response');
          const c={id:randomUUID(),conversationId:t.conversationId,speed:Number(t.speed)||1,started:new Date(now()).toISOString(),ended:null,messages:[]};
          if(input.invitationId&&!controls.canAccept(input.invitationId))return json(res,409,{error:'这条来电邀请已失效，你可以直接拨回。'});
          if(input.invitationId)controls.accept(input.invitationId,c.id);store.calls.push(c);save();
          return json(res,200,{token:t.token,callId:c.id,...(opening?{opening,speed:c.speed}:{})});
        }catch{return json(res,502,{error:'语音服务暂时未接通，请稍后再试。'});}finally{issuing=false;}
      }
      if(route==='/call/api/end'&&req.method==='POST'){const b=await body(req),c=store.calls.find(c=>c.id===b.callId);const reason=['manual','page-hidden','page-unloaded','client-error','provider-ended','provider-error','agent-ended'].includes(b.reason)?b.reason:'manual';if(c&&!c.ended&&reason==='agent-ended')return json(res,409,{error:'请先确认最后一句已播完。'});if(c)c.clientEndReason=reason;end(c,reason);return json(res,200,{ok:true});}
      const stream=route.match(/^\/call\/api\/live\/([a-f0-9-]{36})\/events$/i);
      if(stream&&req.method==='GET'){
        const c=store.calls.find(c=>c.id===stream[1]);if(!c)return json(res,404,{error:'找不到这段通话。'});
        let streams=captionStreams.get(c.id);if(!streams){streams=new Set();captionStreams.set(c.id,streams);}
        if(streams.size>=4)return json(res,429,{error:'字幕连接过多，请关闭重复页面。'});
        res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no'});res.flushHeaders();res.write('retry: 1000\n\n');
        const subscriber={res,revision:null};streams.add(subscriber);publish(c);
        const heartbeat=setInterval(()=>{if(!res.destroyed)res.write(': keepalive\n\n');},20000);heartbeat.unref();
        res.once('close',()=>{clearInterval(heartbeat);streams.delete(subscriber);if(!streams.size)captionStreams.delete(c.id);});
        return;
      }
      const live=route.match(/^\/call\/api\/live\/([a-f0-9-]{36})$/i);
      if(live&&req.method==='GET'){
        const c=store.calls.find(c=>c.id===live[1]);if(!c)return json(res,404,{error:'找不到这段通话。'});
        const value=liveState(c);
        if(requestUrl.searchParams.get('since')===value.revision)return json(res,200,{unchanged:true});
        return json(res,200,value);
      }
      const m=route.match(/^\/call\/api\/calls\/([a-f0-9-]{36})$/i);
      if(m&&req.method==='GET'){const c=store.calls.find(c=>c.id===m[1]);return json(res,c?200:404,c?{id:c.id,started:c.started,ended:c.ended,endReason:c.endReason||null,clientEndReason:c.clientEndReason||null,messages:c.messages}:{error:'找不到这段通话。'});}
      return json(res,404,{error:'找不到这个页面。'});
    }catch{if(!res.headersSent)json(res,500,{error:'通话暂时中断了，请稍后再试。'});else res.end();}
  });
  const enqueue=(id,work)=>{const job=chain.catch(()=>{}).then(work);chain=job;pending.set(id,job);job.finally(()=>{if(pending.get(id)===job)pending.delete(id);}).catch(()=>{});return job;};
  const deliver=async(message,c,signal,socket)=>{
    if(signal.aborted||c.ended){if(message.renderState!=='ready'){message.renderState='cancelled';save();}return;}
    if(message.renderState!=='ready'){
      message.renderState='preparing';message.stage='english';delete message.renderError;save();
      try{message.segments=englishSegments(await renderReply({text:spokenText(message.reply),signal}),{names:captionNames});message.spoken=message.segments.map(s=>s.en).join(' ');message.renderState='ready';message.stage='playback';save();}
      catch{message.renderState=signal.aborted?'cancelled':'error';if(!signal.aborted)controls.cancelEnd(c,'render-failed');if(!signal.aborted)message.renderError='英文语音暂未生成，原回复已保留在记录中。';save();return;}
    }
    if(!signal.aborted&&!c.ended&&socket.isOpen){try{await socket.sendResponse(message.spoken);message.responseSentAt=new Date(now()).toISOString();save();}catch{message.deliveryError='playback-send-failed';controls.cancelEnd(c,'delivery-failed');save();}}
  };
  const closeFromProvider=(socket,reason)=>{if(sockets.get(socket.conversationId)!==socket)return;const c=store.calls.find(c=>c.conversationId===socket.conversationId);if(c&&!c.ended){c.ended=new Date(now()).toISOString();c.endReason||=reason;save();}sockets.delete(socket.conversationId);};
  const callbacks={debug:false,
    onInit(conversationId,socket){const c=active();if(!c||c.conversationId!==conversationId){socket.close();return;}const old=sockets.get(conversationId);sockets.set(conversationId,socket);old?.close();},
    onTranscript(transcript,signal,socket){
      const c=store.calls.find(c=>c.conversationId===socket.conversationId&&!c.ended);
      if(!c||sockets.get(socket.conversationId)!==socket)return;
      let input;try{input=speechTurn(transcript,socket.conversationId);}catch{socket.close();return;}
      if(!input)return;
      const previous=c.messages.find(m=>m.id===input.id);
      if(previous){return enqueue(input.id,async()=>{if(previous.state==='complete'&&previous.reply)await deliver(previous,c,signal,socket);});}
      if(c.messages.length>=200){end(c,'turn-limit');return;}
      controls.cancelEnd(c,'new-user-turn');
      const message={...input,at:new Date(now()).toISOString(),stage:'queued',state:'pending',renderState:'waiting'};c.messages.push(message);save();
      return enqueue(input.id,async()=>{
        try{
          message.stage='resident';message.nativeStartedAt=new Date(now()).toISOString();save();
          // Deliberately not cancelled by the speech interruption signal.
          const raw=await residentReply(input);message.reply=raw;message.state='complete';message.nativeCompletedAt=new Date(now()).toISOString();message.renderState='preparing';save();
        }catch{
          message.state='uncertain';message.error='这句话的处理结果暂不确定，已保留记录，没有自动重发。';save();
          c.endReason||='resident-error';socket.close();return;
        }
        await deliver(message,c,signal,socket);
      });
    },
    onClose(socket){closeFromProvider(socket,'provider-ended');},
    onDisconnect(socket){closeFromProvider(socket,'provider-disconnected');},
    onError(error,socket){const c=store.calls.find(c=>c.conversationId===socket?.conversationId&&!c.ended);if(c){c.lastTransportError='provider-error';save();}/* Do not log raw provider errors, transcripts or keys. */},
  };
  return {server,callbacks};
}

