import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createResidentVoiceAdapter,speechTurn,spokenText,engineSettings} from '../voice-bridge.js';
import {createVoiceService} from '../voice-service.js';
import {EndAfterPlayback} from '../web/voice-call-control.js';

test('voice input preserves the resident system verbatim and submits only the real utterance',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'resident-voice-')),file=path.join(dir,'state.json');
  const saved=JSON.stringify({sessionId:'existing-session',context:{system:'existing worldbook 世界书'}});fs.writeFileSync(file,saved);
  const requests=[];
  try{
    const reply=createResidentVoiceAdapter({upstream:'http://resident:8080',key:'private-shim-key',stateFile:file,fetcher:async(url,options)=>{
      requests.push({url:String(url),options});
      return String(url).endsWith('/health')?Response.json({ok:true,busy:false,queued:0,session:{phase:'ready'}}):Response.json({content:[{type:'thinking',thinking:'private reasoning'},{type:'text',text:'自然回复。'}]});
    }});
    assert.equal(await reply({text:'我今天很开心',id:'real-utterance-id'}),'自然回复。');
    const input=JSON.parse(requests[1].options.body);
    assert.deepEqual(input,{stream:false,system:'existing worldbook 世界书',messages:[{role:'user',content:'我今天很开心'}]});
    assert.equal(requests[1].options.headers['idempotency-key'],'real-utterance-id');
    assert.equal(fs.readFileSync(file,'utf8'),saved);
    fs.writeFileSync(file,JSON.stringify({sessionId:'same-session',context:{system:'new existing worldbook'}}));
    await reply({text:'下一句',id:'next'});assert.equal(JSON.parse(requests[3].options.body).system,'new existing worldbook');
    fs.writeFileSync(file,JSON.stringify({sessionId:'same-session'}));
    await assert.rejects(reply({text:'安全停止',id:'missing-system'}),/无法确认当前会话/);
    assert.equal(requests.filter(r=>r.url.endsWith('/v1/messages')).length,2);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('provider transcript history is not replayed and two repeated user utterances stay distinct',()=>{
  const a=speechTurn([{role:'agent',content:'old reply'},{role:'user',content:'你好'}],'conv-test');
  assert.equal(a.text,'你好');assert.doesNotMatch(a.text,/old reply|say|sub|通话模式/);
  assert.deepEqual(a,speechTurn([{role:'agent',content:'old reply'},{role:'user',content:'你好'}],'conv-test'));
  const b=speechTurn([{role:'user',content:'你好'},{role:'agent',content:'你好呀'},{role:'user',content:'你好'}],'conv-test');
  assert.notEqual(a.id,b.id);assert.equal(speechTurn([{role:'agent',content:'agent only'}],'conv-test'),null);
  assert.equal(spokenText('你好。‖[回应:❤️]'),'你好。');
  assert.equal(spokenText('正文。[语音]Hello, there.[/语音]'),'Hello, there.');
});

test('engine settings preserve the original voice identity and protect private conversations',()=>{
  const v=engineSettings({wsUrl:'wss://private.example/call/speech/ws',voice:{voiceId:'original-voice',modelId:'original-model',speed:.8,stability:.6,similarity_boost:.7}});
  assert.deepEqual(v.tts,{voiceId:'original-voice',modelId:'original-model',speed:.8,stability:.6,similarityBoost:.7,textNormalisationType:'elevenlabs'});
  assert.equal(v.auth.enableAuth,true);assert.equal(v.privacy.recordVoice,false);assert.equal(v.callLimits.burstingEnabled,false);
  assert.equal(v.turn.speculativeTurn,false);assert.equal(v.overrides.firstMessage,false);assert.equal(v.callLimits.agentConcurrencyLimit,1);
  assert.equal(v.turn.silenceEndCallTimeout,-1);assert.equal(v.conversation.maxDurationSeconds,1800);
});

async function setup(residentReply=async()=> '自然回复。',renderReply=async({text})=>[{en:'An English reply.',zh:text}],options={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'voice-engine-')),file=path.join(dir,'calls.json');let tokens=0;
  const tokenRequests=[];
  const s=createVoiceService({...options,key:'existing-key',file,residentReply,renderReply,createToken:async request=>{
    tokenRequests.push(request);return {token:'private-room-token',conversationId:'conv-'+(++tokens)};
  }});
  s.server.listen(0,'127.0.0.1');await new Promise(r=>s.server.once('listening',r));const origin='http://127.0.0.1:'+s.server.address().port;let cookie='',csrf='';
  const req=(route,body,headers={})=>fetch(origin+'/call'+route,{method:body===undefined?'GET':'POST',redirect:'manual',headers:{Cookie:cookie,Origin:origin,'Content-Type':'application/json','x-call-csrf':csrf,...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const login=async()=>{const r=await req('/login',{key:'existing-key'});cookie=r.headers.get('set-cookie').split(';')[0];csrf=(await(await req('/api/state')).json()).csrf;return r;};
  const connect=async()=>{const r=await req('/api/connect',{});return r.json();};
  const socket=id=>({conversationId:id,isOpen:true,sent:[],closed:0,async sendResponse(text){this.sent.push(text);},close(){this.closed++;this.isOpen=false;}});
  const rpc=(name,args={},headers={})=>fetch(origin+'/call/internal/mcp',{method:'POST',headers:{Authorization:'Bearer private-control-key','Content-Type':'application/json',...headers},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
  return {...s,file,req,login,connect,socket,rpc,tokenRequests,tokens:()=>tokens,close:async()=>{s.server.closeAllConnections();await new Promise(r=>s.server.close(r));fs.rmSync(dir,{recursive:true,force:true});}};
}

test('owner login and CSRF gate room tokens; reading pages and history makes no token/model requests',async()=>{
  const s=await setup();try{
    assert.equal((await s.req('/api/connect',{})).status,401);
    assert.equal((await s.req('/login',{key:'existing-key'},{Origin:'https://other.example'})).status,403);
    const door=await s.req('');assert.equal(door.status,401);assert.doesNotMatch(await door.text(),/existing-key|private-room-token/);
    const r=await s.login();assert.match(r.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Strict/);
    assert.equal((await s.req('/api/connect',{}, {'x-call-csrf':'wrong'})).status,403);
    assert.equal(s.tokens(),0);const connection=await s.connect();assert.equal(connection.token,'private-room-token');
    const state=await(await s.req('/api/state')).text();assert.doesNotMatch(state,/private-room-token|existing-key|conv-1/);
    assert.equal((await s.req('/api/connect',{})).status,409);
    assert.equal(fs.statSync(s.file).mode&0o777,0o600);
    await s.req('/api/end',{callId:connection.callId});
  }finally{await s.close();}
});

test('pinned audio worklet is served from self without relaxing the page script policy',async()=>{
  const s=await setup();try{
    const r=await s.req('/raw-audio-processor.js');assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/javascript/);
    const code=await r.text();assert.equal(code,fs.readFileSync(new URL('../deploy/voice/node_modules/@elevenlabs/client/worklets/rawAudioProcessor.js',import.meta.url),'utf8'));
    assert.match(code,/registerProcessor\("rawAudioProcessor@/);assert.match(r.headers.get('content-security-policy'),/script-src 'self';/);
    assert.equal(s.tokens(),0);
  }finally{await s.close();}
});

test('native login form policy preserves same-origin posts; null, missing and foreign origins stay blocked',async()=>{
  const s=await setup();try{
    const origin='http://127.0.0.1:'+s.server.address().port;
    const door=await s.req('');
    assert.equal(door.headers.get('referrer-policy'),'same-origin');
    assert.match(await door.text(),/<form method="post" action="\/call\/login">/);
    const submit=originHeader=>fetch(origin+'/call/login',{method:'POST',redirect:'manual',
      headers:{'Content-Type':'application/x-www-form-urlencoded',...(originHeader===undefined?{}:{Origin:originHeader})},
      body:new URLSearchParams({key:'existing-key'})});
    for(const invalid of [undefined,'null','https://foreign.example'])assert.equal((await submit(invalid)).status,403);
    const accepted=await submit(origin);assert.equal(accepted.status,303);assert.equal(accepted.headers.get('location'),'/call');
    assert.match(accepted.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Strict/);
    assert.equal(s.tokens(),0);
  }finally{await s.close();}
});

test('only server-issued conversation IDs reach the resident; duplicate provider events run once',async()=>{
  let calls=0;const s=await setup(async({text})=>{calls++;return '回答：'+text;});
  try{
    await s.login();const c=await s.connect();
    const stranger=s.socket('unissued-conversation');s.callbacks.onInit(stranger.conversationId,stranger);assert.equal(stranger.closed,1);
    await s.callbacks.onTranscript([{role:'user',content:'untrusted'}],new AbortController().signal,stranger);assert.equal(calls,0);
    const retired=s.socket('conv-1');s.callbacks.onInit('conv-1',retired);
    const socket=s.socket('conv-1');s.callbacks.onInit('conv-1',socket);s.callbacks.onDisconnect(retired);assert.equal(retired.closed,1);
    const t=[{role:'user',content:'你好'}];
    await s.callbacks.onTranscript(t,new AbortController().signal,socket);
    await s.callbacks.onTranscript(t,new AbortController().signal,socket);assert.equal(calls,1);
    const history=await(await s.req('/api/calls/'+c.callId)).json();assert.equal(history.messages.length,1);assert.equal(history.messages[0].state,'complete');
    await s.req('/api/end',{callId:c.callId});assert.equal(socket.closed,1);
  }finally{await s.close();}
});

test('interruptions and hangup stop speech while the real resident turn finishes and is retained',async()=>{
  let resolve,calls=0;const s=await setup(()=>{calls++;return new Promise(r=>{resolve=r;});});
  try{
    await s.login();const c=await s.connect(),socket=s.socket('conv-1'),controller=new AbortController();s.callbacks.onInit('conv-1',socket);
    const pending=s.callbacks.onTranscript([{role:'user',content:'真实发言'}],controller.signal,socket);
    while(!resolve)await new Promise(r=>setTimeout(r,1));controller.abort();await s.req('/api/end',{callId:c.callId});resolve('回复已经完成。');await pending;
    const history=await(await s.req('/api/calls/'+c.callId)).json();assert.equal(history.messages[0].reply,'回复已经完成。');assert.equal(history.messages[0].state,'complete');assert.deepEqual(socket.sent,[]);assert.equal(calls,1);
  }finally{await s.close();}
});

test('a provider retry takes over a cancelled reply without submitting the user utterance twice',async()=>{
  let resolveReply,started,calls=0,translated=0;const began=new Promise(r=>{started=r;});
  const s=await setup(()=>{calls++;started();return new Promise(r=>{resolveReply=r;});},async()=>{translated++;return[{en:'I am here.',zh:'我在。'}];});
  try{
    await s.login();const c=await s.connect(),socket=s.socket('conv-1'),old=new AbortController(),retry=new AbortController();s.callbacks.onInit('conv-1',socket);
    const transcript=[{role:'user',content:'你在吗？'}],first=s.callbacks.onTranscript(transcript,old.signal,socket);await began;
    old.abort();const second=s.callbacks.onTranscript(transcript,retry.signal,socket);resolveReply('我在。');await Promise.all([first,second]);
    assert.equal(calls,1);assert.equal(translated,1);assert.deepEqual(socket.sent,['I am here.']);
    const saved=JSON.parse(fs.readFileSync(s.file)).calls[0];assert.equal(saved.messages.length,1);assert.equal(saved.messages[0].state,'complete');assert.equal(saved.messages[0].renderState,'ready');assert.ok(saved.messages[0].responseSentAt);
    const live=await(await s.req('/api/live/'+c.callId)).json();assert.equal(live.message.stage,'playback');assert.ok(live.message.at);
  }finally{await s.close();}
});

test('retry during cancelled English rendering recovers presentation only and applies the name glossary',async()=>{
  let rendering,calls=0,translations=0;const began=new Promise(r=>{rendering=r;});
  const s=await setup(async()=>{calls++;return "Mwah. Sleep well, An'an.";},async({signal})=>{
    translations++;if(translations===1){rendering();await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true}));}
    return[{en:"Mwah. Sleep well, An'an.",zh:"啵。睡吧，An'an。"}];
  },{captionNames:[{en:"An'an",zh:'安安'},{en:'Mwah',zh:'mua',aliases:['啵','mua']}]});
  try{
    await s.login();const c=await s.connect(),socket=s.socket('conv-1'),old=new AbortController();s.callbacks.onInit('conv-1',socket);
    const transcript=[{role:'user',content:'晚安。'}],first=s.callbacks.onTranscript(transcript,old.signal,socket);await began;
    old.abort();const retry=s.callbacks.onTranscript(transcript,new AbortController().signal,socket);await Promise.all([first,retry]);
    assert.equal(calls,1);assert.equal(translations,2);assert.deepEqual(socket.sent,["Mwah. Sleep well, An'an."]);
    const saved=JSON.parse(fs.readFileSync(s.file)).calls[0].messages[0];assert.equal(saved.reply,"Mwah. Sleep well, An'an.");assert.equal(saved.segments[0].zh,'mua。睡吧，安安。');
    await s.req('/api/end',{callId:c.callId,reason:'provider-error'});const detail=await(await s.req('/api/calls/'+c.callId)).json();assert.equal(detail.endReason,'provider-error');assert.equal(detail.clientEndReason,'provider-error');
  }finally{await s.close();}
});

test('uncertain turns survive restart and never automatically resubmit; audio errors preserve completed replies',async()=>{
  let calls=0;const s=await setup(async()=>{calls++;return '已完成的原回复。';});
  try{
    await s.login();await s.connect();const socket=s.socket('conv-1');socket.sendResponse=async()=>{throw new Error('playback lost');};s.callbacks.onInit('conv-1',socket);
    await s.callbacks.onTranscript([{role:'user',content:'不要重发'}],new AbortController().signal,socket);
    assert.equal(JSON.parse(fs.readFileSync(s.file)).calls[0].messages[0].state,'complete');
    const saved=JSON.parse(fs.readFileSync(s.file));saved.calls[0].messages.push({id:'pending',state:'pending',text:'连接断开前的原话'});fs.writeFileSync(s.file,JSON.stringify(saved));
    const restarted=createVoiceService({key:'existing-key',file:s.file,residentReply:async()=>{calls++;},renderReply:async()=>[],createToken:async()=>{}});restarted.server.close();
    const history=JSON.parse(fs.readFileSync(s.file));assert.equal(history.calls[0].messages[1].state,'uncertain');assert.equal(calls,1);assert.ok(history.calls[0].ended);
  }finally{await s.close();}
});

test('English speech and Chinese captions are presentation-only; live captions require authentication',async()=>{
  const s=await setup(async()=> '但是安安，我说真的。',async({text})=>{assert.equal(text,'但是安安，我说真的。');return[{en:"But An'an, I'm being serious.",zh:'但是安安，我说真的。'}];});
  try{
    assert.equal((await s.req('/api/live/00000000-0000-0000-0000-000000000000')).status,401);
    await s.login();const c=await s.connect(),socket=s.socket('conv-1');s.callbacks.onInit('conv-1',socket);
    await s.callbacks.onTranscript([{role:'user',content:'你是认真的吗？'}],new AbortController().signal,socket);
    assert.deepEqual(socket.sent,["But An'an, I'm being serious."]);
    const live=await(await s.req('/api/live/'+c.callId)).json();assert.equal(live.message.renderState,'ready');assert.equal(live.message.segments[0].zh,'但是安安，我说真的。');
    assert.equal((await(await s.req('/api/live/'+c.callId+'?since='+encodeURIComponent(live.revision))).json()).unchanged,true);
    const saved=JSON.parse(fs.readFileSync(s.file)).calls[0].messages[0];assert.equal(saved.reply,'但是安安，我说真的。');assert.equal(saved.state,'complete');
  }finally{await s.close();}
});

test('failed English rendering never speaks the Chinese reply or changes its completed native state',async()=>{
  const s=await setup(async()=> '原来的中文回复。',async()=>{throw new Error('renderer offline');});
  try{
    await s.login();const c=await s.connect(),socket=s.socket('conv-1');s.callbacks.onInit('conv-1',socket);
    await s.callbacks.onTranscript([{role:'user',content:'你好'}],new AbortController().signal,socket);
    assert.deepEqual(socket.sent,[]);const live=await(await s.req('/api/live/'+c.callId)).json();assert.equal(live.message.renderState,'error');
    const saved=JSON.parse(fs.readFileSync(s.file)).calls[0].messages[0];assert.equal(saved.reply,'原来的中文回复。');assert.equal(saved.state,'complete');
  }finally{await s.close();}
});

test('authenticated subtitle stream publishes ready captions before audio submission and closes on hangup', {timeout:5000},async()=>{
  let calls=0,reader;
  const s=await setup(async()=>{calls++;return '我在这里。';},async()=>[{en:'I am here.',zh:'我在这里。'}]);
  try{
    assert.equal((await s.req('/api/live/00000000-0000-0000-0000-000000000000/events')).status,401);
    await s.login();const c=await s.connect(),response=await s.req('/api/live/'+c.callId+'/events');
    assert.match(response.headers.get('content-type'),/text\/event-stream/);assert.equal(response.headers.get('cache-control'),'no-store');
    reader=response.body.getReader();let buffer='';const decoder=new TextDecoder();
    const next=async()=>{for(;;){const at=buffer.indexOf('\n\n');if(at>=0){const frame=buffer.slice(0,at);buffer=buffer.slice(at+2);if(frame.startsWith('data: '))return JSON.parse(frame.slice(6));continue;}const chunk=await reader.read();if(chunk.done)return null;buffer+=decoder.decode(chunk.value,{stream:true});}};
    assert.equal((await next()).message,null);assert.equal(calls,0);
    const ready=(async()=>{for(;;){const value=await next();assert.ok(value);if(value.message?.renderState==='ready')return value;}})();
    const socket=s.socket('conv-1');s.callbacks.onInit('conv-1',socket);
    socket.sendResponse=async text=>{const value=await ready;assert.equal(value.message.segments[0].zh,'我在这里。');assert.equal(value.message.segments[0].en,text);socket.sent.push(text);};
    await s.callbacks.onTranscript([{role:'user',content:'你在吗？'}],new AbortController().signal,socket);
    assert.equal(calls,1);assert.deepEqual(socket.sent,['I am here.']);
    await s.req('/api/end',{callId:c.callId});
    let frame;do{frame=await next();assert.ok(frame);}while(!frame.ended);
    assert.equal(await next(),null);
  }finally{await reader?.cancel().catch(()=>{});await s.close();}
});


const controlOptions={controlKey:'private-control-key',publicUrl:'https://example.test'};
async function callTool(service,name,args){
  const response=await service.rpc(name,args);
  assert.equal(response.status,200);
  return (await response.json()).result;
}
const toolValue=result=>{
  assert.equal(result.isError,false,result.content[0].text);
  return JSON.parse(result.content[0].text);
};

test('an invitation creates only one Telegram card and can be accepted only once by the owner',async()=>{
  const notices=[];
  const opening={en:'Hey, I wanted to hear your voice.',zh:'嘿，想听听你的声音。'};
  const service=await setup(undefined,undefined,{...controlOptions,notifyInvite:async notification=>{
    notices.push(notification);
    return {ok:true,messageId:1};
  }});
  try{
    assert.equal((await service.rpc('invite_call',{}, {Authorization:'Bearer existing-key'})).status,403);
    assert.equal((await service.rpc('invite_call',{}, {Origin:'https://other.example'})).status,403);
    const first=toolValue(await callTool(service,'invite_call',{note:'想聊两句。',opening}));
    const again=toolValue(await callTool(service,'invite_call',{}));
    assert.equal(first.id,again.id);
    assert.equal(notices.length,1);
    assert.equal(notices[0].url,'https://example.test/call?invite='+first.id);
    assert.equal(notices[0].opening,undefined);
    assert.equal(service.tokens(),0);
    assert.equal((await service.req('/api/invitations/'+first.id)).status,401);
    const login=await service.req('/login',{key:'existing-key',invite:first.id});
    assert.equal(login.headers.get('location'),'/call?invite='+first.id);
    await service.login();
    const preview=await(await service.req('/api/invitations/'+first.id)).json();
    assert.equal(preview.state,'ringing');assert.equal(preview.opening,undefined);
    const accepted=await service.req('/api/connect',{invitationId:first.id});
    assert.equal(accepted.status,200);
    const joined=await accepted.json();
    assert.deepEqual(joined.opening,opening);
    assert.deepEqual(service.tokenRequests,[{firstMessage:true}]);
    await service.req('/api/end',{callId:joined.callId});
    assert.equal((await service.req('/api/connect',{invitationId:first.id})).status,409);
    assert.equal(service.tokens(),1);
    const outgoing=await service.connect();
    assert.equal(outgoing.opening,undefined);
    assert.deepEqual(service.tokenRequests,[{firstMessage:true},{firstMessage:false}]);
  }finally{await service.close();}
});

test('an invalid greeting does not notify and older invitations get a short greeting on acceptance',async()=>{
  let sent=0;
  const service=await setup(undefined,undefined,{...controlOptions,notifyInvite:async()=>({ok:!!++sent})});
  try{
    const rejected=await callTool(service,'invite_call',{opening:{en:'',zh:'你好。'}});
    assert.equal(rejected.isError,true);
    assert.equal(sent,0);
    const invitation=toolValue(await callTool(service,'invite_call'));
    await service.login();
    const response=await service.req('/api/connect',{invitationId:invitation.id});
    assert.equal(response.status,200);
    assert.match((await response.json()).opening.en,/glad you picked up/);
    assert.deepEqual(service.tokenRequests,[{firstMessage:true}]);
  }finally{await service.close();}
});

test('declined and expired invitations cannot create calls',async()=>{
  let time=Date.now();
  const service=await setup(undefined,undefined,{...controlOptions,now:()=>time,notifyInvite:async()=>({ok:true})});
  try{
    await service.login();
    const first=toolValue(await callTool(service,'invite_call'));
    assert.equal((await(await service.req('/api/decline',{invitationId:first.id})).json()).state,'declined');
    assert.equal((await service.req('/api/connect',{invitationId:first.id})).status,409);
    time+=61000;
    const second=toolValue(await callTool(service,'invite_call'));
    time+=301000;
    assert.equal((await(await service.req('/api/invitations/'+second.id)).json()).state,'expired');
    assert.equal((await service.req('/api/connect',{invitationId:second.id})).status,409);
    assert.equal(service.tokens(),0);
  }finally{await service.close();}
});

test('only a scoped hangup request and completed playback can end the live call',async()=>{
  let release;
  let entered;
  const residentStarted=new Promise(resolve=>{entered=resolve;});
  const service=await setup(async({text})=>{
    if(text==='晚安。')return '晚安。';
    entered();
    return new Promise(resolve=>{release=resolve;});
  },undefined,controlOptions);
  try{
    await service.login();
    const call=await service.connect();
    const socket=service.socket('conv-1');service.callbacks.onInit('conv-1',socket);
    const transcript=[{role:'user',content:'晚安。'}];
    await service.callbacks.onTranscript(transcript,new AbortController().signal,socket);
    assert.equal(socket.closed,0);
    assert.equal((await(await service.req('/api/live/'+call.callId)).json()).agentEnd,null);
    const work=service.callbacks.onTranscript([...transcript,{role:'user',content:'你准备结束电话吗？'}],new AbortController().signal,socket);
    await residentStarted;
    const status=toolValue(await callTool(service,'call_status')).active;
    assert.equal((await callTool(service,'end_call',{callId:call.callId,turnId:'earlier-turn'})).isError,true);
    const armed=toolValue(await callTool(service,'end_call',{callId:call.callId,turnId:status.turnId}));
    const proof={callId:call.callId,requestId:armed.requestId,turnId:status.turnId};
    assert.equal((await service.req('/api/playback-complete',proof)).status,409);
    assert.equal(socket.closed,0);
    release('我先挂啦，等会儿见。');await work;
    assert.equal(socket.closed,0);
    assert.equal((await service.req('/api/playback-complete',{...proof,requestId:'other'})).status,409);
    assert.deepEqual(await (await service.req('/api/playback-complete',proof)).json(),{ok:true,ended:true});
    assert.equal(socket.closed,1);
    assert.equal((await(await service.req('/api/live/'+call.callId)).json()).endReason,'agent-ended');
  }finally{release?.('结束。');await service.close();}
});

test('interruption cancels an armed hangup and leaves the call open',async()=>{
  const service=await setup(undefined,undefined,controlOptions);
  try{
    await service.login();
    const call=await service.connect(),socket=service.socket('conv-1');
    service.callbacks.onInit('conv-1',socket);
    await service.callbacks.onTranscript([{role:'user',content:'我还想再聊一下。'}],new AbortController().signal,socket);
    const {turnId}=toolValue(await callTool(service,'call_status')).active;
    const {requestId}=toolValue(await callTool(service,'end_call',{callId:call.callId,turnId}));
    const proof={callId:call.callId,requestId,turnId};
    assert.deepEqual(await(await service.req('/api/playback-complete',{...proof,interrupted:true})).json(),{ok:true,ended:false});
    assert.equal((await service.req('/api/playback-complete',proof)).status,409);
    assert.equal(socket.closed,0);
  }finally{await service.close();}
});

test('a pause before the final words never acknowledges playback',()=>{
  const playback=new EndAfterPlayback();
  const target={id:'hangup-1',turnId:'reply-1'};
  const message={id:'reply-1',responseSentAt:'sent',renderState:'ready',segments:[{en:'Talk soon.',zh:'待会儿聊。'}]};
  const align=(text,ms)=>({chars:[...text],char_start_times_ms:[...text].map((_,i)=>ms*i/text.length),char_durations_ms:[...text].map(()=>ms/text.length)});
  playback.update(target,message);
  playback.response('Talk soon.');
  playback.mode('speaking',0);
  for(let ms=0;ms<=500;ms+=50)playback.sample(ms,true);
  playback.mode('listening',520);
  assert.equal(playback.ready(2000,[align('Talk ',650)]),null);
  assert.equal(playback.ready(2000,[align('Talk soon.',1500)]),null);
  playback.mode('speaking',2100);
  for(let ms=2100;ms<=3000;ms+=50)playback.sample(ms,true);
  playback.mode('listening',3100);
  assert.equal(playback.ready(3200,[align('Talk soon.',1500)]),null);
  assert.deepEqual(playback.ready(4100,[align('Talk soon.',1500)]),{requestId:'hangup-1',turnId:'reply-1'});
  assert.equal(playback.ready(4200,[align('Talk soon.',1500)]),null);
});
