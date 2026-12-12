import {Conversation} from '../deploy/voice/node_modules/@elevenlabs/client/dist/platform/web/index.js';
import {CaptionPlayback} from './voice-captions.js';
import {VoiceMotion,pcm16Level} from './voice-visualizer.js';
import {loadRawAudioProcessor} from '../deploy/voice/node_modules/@elevenlabs/client/dist/platform/web/rawAudioProcessor.generated.js';
const $=id=>document.getElementById(id),preview=location.pathname.endsWith('/preview');
let csrf='',conversation=null,callId=null,started=0,epoch=0,connecting=false,micMuted=false,soundMuted=false,mode='listening';
let liveTimer=null,liveStream=null,liveRevision='',liveSequence=-1,liveId=null,renderedId=null,playback=null,shown=null,agentText='',providerEvent=null,appliedAlignment=0,alignments=new Map();
const motion=new VoiceMotion();let outputAt=-Infinity,outputLevel=0,replyAudioAt=null,demoAudio=null;
let waiting=null;
const status=text=>{$('status').textContent=text;};
const caption=(en,zh)=>{$('spoken').textContent=en;$('subtitle').textContent=zh;};
async function api(route,body){const r=await fetch('/call/api/'+route,{method:body===undefined?'GET':'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-call-csrf':csrf},...(body===undefined?{}:{body:JSON.stringify(body)})});const j=await r.json();if(!r.ok){if(r.status===401)location.reload();throw new Error(j.error||'通话暂未接通，请稍后再试。');}return j;}
function resetCues(){playback=null;shown=null;renderedId=null;agentText='';providerEvent=null;appliedAlignment=0;alignments.clear();replyAudioAt=null;outputAt=-Infinity;outputLevel=0;motion.reset();}
function idle(){document.body.classList.remove('speaking','recording','voicing');document.documentElement.style.setProperty('--level','0');$('hangup').hidden=true;$('connect').hidden=false;$('connect').disabled=false;$('connect').setAttribute('aria-label','重新接通');$('microphone').disabled=true;$('speaker').disabled=true;$('connection').textContent='通话已结束';connecting=false;waiting=null;clearTimeout(liveTimer);liveTimer=null;liveStream?.close();liveStream=null;resetCues();}
async function end(reason='通话已结束。',code='manual'){epoch++;const c=conversation,id=callId,demo=demoAudio;conversation=null;callId=null;demoAudio=null;idle();caption(code==='manual'?'Talk soon.':'Connection ended.',reason);status('');await Promise.allSettled([c?.endSession(),demo?.close(),id?api('end',{callId:id,reason:code}):Promise.resolve()]);}
function showWait(){if(!waiting)return;const seconds=Math.max(0,Math.floor((Date.now()-waiting.at)/1000));const label=waiting.stage==='english'?'正在准备英文语音':waiting.stage==='queued'?'上一句还在处理':'正在等张辰回复';status(label+(seconds>=8?' · '+seconds+' 秒':'…'));}
function applyAlignment(){const chunks=alignments.get(providerEvent)||[];while(playback&&appliedAlignment<chunks.length)playback.addAlignment(chunks[appliedAlignment++]);}
function receiveLive(value){
  if(value.unchanged||value.sequence<liveSequence)return;
  liveSequence=value.sequence;liveRevision=value.revision;
  const m=value.message;if(!m)return;
  $('transcript').textContent=m.text;
  if(m.id!==liveId){liveId=m.id;playback?.interrupt();
    const sameAudio=m.renderState==='ready'&&agentText===m.segments.map(s=>s.en).join(' ');
    if(!sameAudio){agentText='';providerEvent=null;appliedAlignment=0;alignments.clear();replyAudioAt=null;}
  }
  if(m.renderState==='ready'&&m.segments.length&&renderedId!==m.id){
    renderedId=m.id;playback=new CaptionPlayback(m.segments,value.speed,performance.now());shown=playback.cue(performance.now());
    // Show immediately, even if the whole short audio response has already
    // finished. Later speaking/listening transitions never erase this cue.
    waiting=null;caption(shown.en,shown.zh);appliedAlignment=0;applyAlignment();if(replyAudioAt!==null)playback.audioStart(replyAudioAt);else if(mode==='speaking')playback.start(performance.now());status('');
  }else if(m.error){waiting=null;status(m.error);}else if(m.state==='pending'||m.renderState==='preparing'){const at=Date.parse(m.at);waiting={stage:m.stage,at:Number.isFinite(at)?at:Date.now()};showWait();}else waiting=null;
}
async function pollLive(generation){
  if(generation!==epoch||!callId)return;
  try{const value=await api('live/'+callId+'?since='+encodeURIComponent(liveRevision));if(generation!==epoch)return;
    receiveLive(value);
  }catch{if(generation===epoch)status('字幕连接正在恢复…');}
  finally{if(generation===epoch&&callId&&liveStream?.readyState!==1)liveTimer=setTimeout(()=>void pollLive(generation),500);}
}
function watchLive(generation){
  liveStream?.close();clearTimeout(liveTimer);liveTimer=null;
  if(typeof EventSource!=='undefined'){
    const stream=new EventSource('/call/api/live/'+callId+'/events');liveStream=stream;
    stream.onopen=()=>{if(generation===epoch){clearTimeout(liveTimer);liveTimer=null;}};
    stream.onmessage=event=>{if(generation!==epoch)return;try{receiveLive(JSON.parse(event.data));}catch{status('字幕连接正在恢复…');}};
    stream.onerror=()=>{if(generation===epoch&&callId&&!liveTimer)liveTimer=setTimeout(()=>void pollLive(generation),200);};
  }
  void pollLive(generation);
}
async function start(){
  if(connecting||conversation)return;if(!navigator.mediaDevices?.getUserMedia){status('请在 Safari 或 Chrome 中打开，并允许麦克风。');return;}
  connecting=true;const generation=++epoch;$('connect').disabled=true;status('正在打开麦克风…');let issued;
  try{
    const permission=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false});permission.getTracks().forEach(t=>t.stop());if(generation!==epoch)return;
    const state=await api('state');csrf=state.csrf;if(generation!==epoch)return;status('正在接通…');issued=await api('connect',{});callId=issued.callId;liveRevision='';liveSequence=-1;liveId=null;mode='listening';resetCues();
    if(generation!==epoch){await api('end',{callId:issued.callId});return;}
    const c=await Conversation.startSession({conversationToken:issued.token,connectionType:'webrtc',workletPaths:{rawAudioProcessor:'/call/raw-audio-processor.js'},
      onConnect(){if(generation!==epoch)return;started=Date.now();$('timer').textContent='00:00';$('connect').hidden=true;$('hangup').hidden=false;$('microphone').disabled=false;$('speaker').disabled=false;$('connection').textContent='已接通。英文语音，中文字幕。';caption("I'm listening.",'你说，我在听。');status('');watchLive(generation);},
      onDisconnect(details){if(generation===epoch)void end(details.reason==='error'?'声音连接中断，你的发言已保留在通话记录里。':waiting?'等待回复时连接结束，你的发言已保留。':'通话已结束。',details.reason==='error'?'provider-error':'provider-ended');},
      onError(){if(generation===epoch)status('声音连接中断，请重新接通。');},
      onMessage({role,message,event_id}){if(generation!==epoch)return;if(role==='user'){$('transcript').textContent=message;status('正在回应…');}else{agentText=message;providerEvent=event_id;applyAlignment();if(/\p{Script=Han}/u.test(message))status('英文语音暂未准备好。');}},
      onAudio(data){if(generation!==epoch)return;outputLevel=pcm16Level(data);outputAt=performance.now();if(outputLevel>.003&&replyAudioAt===null){replyAudioAt=outputAt;playback?.audioStart(replyAudioAt);}},
      onModeChange({mode:next}){if(generation!==epoch)return;mode=next;document.body.classList.toggle('speaking',next==='speaking');if(next==='speaking'){playback?.start(performance.now());status('');}else{status(micMuted?'麦克风已暂停':'');}},
      onVadScore({vadScore}){if(generation===epoch&&!micMuted)document.body.classList.toggle('recording',vadScore>.4&&mode!=='speaking');},
      onInterruption(){if(generation===epoch){playback?.interrupt();status('');}},
      onIncomingEvent(event){if(generation!==epoch)return;if(event.type==='tentative_user_transcript'){const t=event.tentative_user_transcription_event?.user_transcript;if(t)$('transcript').textContent=t;}
        if(event.type==='audio'&&event.audio_event?.alignment){const id=event.audio_event.event_id,a=event.audio_event.alignment;if(!alignments.has(id)){if(alignments.size>=4)alignments.delete(alignments.keys().next().value);alignments.set(id,[]);}const chunks=alignments.get(id);if(chunks.length<300)chunks.push(a);if(id===providerEvent)applyAlignment();}},
    });
    if(generation!==epoch){await c.endSession();return;}conversation=c;micMuted=false;soundMuted=false;connecting=false;$('microphone').setAttribute('aria-pressed','false');$('speaker').setAttribute('aria-pressed','false');
  }catch(error){if(generation!==epoch)return;if(issued)await api('end',{callId:issued.callId}).catch(()=>{});conversation=null;callId=null;idle();status(error.name==='NotAllowedError'?'请允许浏览器使用麦克风。':error.message||'暂时没有接通，请再试一次。');}
  finally{if(generation===epoch){connecting=false;$('connect').disabled=false;}}
}
$('connect').onclick=start;$('hangup').onclick=()=>void end();
$('microphone').onclick=()=>{if(!conversation)return;micMuted=!micMuted;conversation.setMicMuted(micMuted);$('microphone').setAttribute('aria-pressed',String(micMuted));$('microphone').setAttribute('aria-label',micMuted?'打开麦克风':'暂停麦克风');document.body.classList.remove('recording');status(micMuted?'麦克风已暂停':'');};
$('speaker').onclick=()=>{if(!conversation)return;soundMuted=!soundMuted;conversation.setVolume({volume:soundMuted?0:1});$('speaker').setAttribute('aria-pressed',String(soundMuted));$('speaker').setAttribute('aria-label',soundMuted?'打开声音':'关闭声音');};
$('history').onclick=async()=>{
  $('records').showModal();$('record-detail').replaceChildren();$('record-list').textContent='正在读取…';
  try{const s=await api('state');$('record-list').replaceChildren();for(const c of s.calls){const b=document.createElement('button');b.textContent=new Date(c.started).toLocaleString()+' · '+c.count+' 句';b.onclick=async()=>{try{const detail=await api('calls/'+c.id);$('record-detail').replaceChildren();for(const m of detail.messages){for(const[who,text]of[['你',m.text],['他',(m.segments||[]).map(s=>s.en+'\n'+s.zh).join('\n\n')||m.reply||m.error||'正在回复…']]){const p=document.createElement('p');p.textContent=who+'：'+text;p.className=who==='你'?'record-user':'';$('record-detail').append(p);}}}catch(e){status(e.message);}};$('record-list').append(b);}if(!s.calls.length)$('record-list').textContent='还没有通话记录。';}catch(e){$('record-list').textContent=e.message;}
};
$('close-records').onclick=()=>$('records').close();
setInterval(()=>{if(conversation||demoAudio){const n=Math.floor((Date.now()-started)/1000);$('timer').textContent=String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');}showWait();},1000);
function animate(){const now=performance.now();let raw=0;if((conversation||demoAudio)&&!soundMuted){try{const value=conversation?.getOutputVolume();if(Number.isFinite(value))raw=value;}catch{}if(now-outputAt<150)raw=Math.max(raw,outputLevel);}
  const level=motion.sample(raw,now);document.documentElement.style.setProperty('--level',String(level));document.body.classList.toggle('voicing',level>.025);
  if(playback){const cue=playback.cue(now);if(cue&&cue!==shown){shown=cue;caption(cue.en,cue.zh);}}requestAnimationFrame(animate);}requestAnimationFrame(animate);
document.addEventListener('visibilitychange',()=>{if(document.hidden&&(conversation||connecting||demoAudio))void end('页面切到后台，通话已挂断。','page-hidden');});
window.addEventListener('pagehide',()=>{conversation?.endSession();demoAudio?.close();if(callId)fetch('/call/api/end',{method:'POST',credentials:'same-origin',keepalive:true,headers:{'Content-Type':'application/json','x-call-csrf':csrf},body:JSON.stringify({callId,reason:'page-unloaded'})}).catch(()=>{});});
async function previewMotion(){
  if(demoAudio)return;const ctx=new AudioContext();demoAudio=ctx;$('connect').disabled=true;
  try{
    await ctx.resume();const worklet=await loadRawAudioProcessor(ctx,'/call/raw-audio-processor.js');if(demoAudio!==ctx)return;
    const source=ctx.createOscillator(),gain=ctx.createGain(),silent=ctx.createGain();silent.gain.value=0;source.frequency.value=220;
    worklet.port.onmessage=event=>{if(demoAudio===ctx&&Array.isArray(event.data)){outputLevel=Number(event.data[1])||0;outputAt=performance.now();}};
    worklet.port.postMessage({type:'setFormat',format:'pcm',sampleRate:ctx.sampleRate});
    // A silent local tone exercises the actual pinned processor and animation.
    // It never requests a microphone, provider token or resident model reply.
    source.connect(gain);gain.connect(worklet);worklet.connect(silent);silent.connect(ctx.destination);
    for(let i=0;i<120;i++){const at=ctx.currentTime+i*2;gain.gain.setValueAtTime(.015,at);gain.gain.linearRampToValueAtTime(.2,at+.7);gain.gain.linearRampToValueAtTime(.015,at+1.7);}
    source.start();started=Date.now();$('connect').hidden=true;$('hangup').hidden=false;status('本地动效预览 · 无声音、不会呼叫张辰');
  }catch{if(demoAudio===ctx){demoAudio=null;await ctx.close();status('此浏览器暂未加载声音分析组件。');}}
  finally{$('connect').disabled=false;}
}
if(preview){caption("But An'an, I'm being serious.",'但是安安，我说真的。');$('timer').textContent='01:07';status('界面预览 · 轻点中间按钮登录');$('connect').onclick=()=>location.assign('/call');$('history').disabled=true;}
else api('state').then(s=>{csrf=s.csrf;$('name').textContent=s.name;document.title=s.name+' · 通话';if(s.busy)status('已有通话正在进行，请先挂断。');}).catch(e=>status(e.message));
if(preview&&new URLSearchParams(location.search).has('motion')){$('connect').onclick=previewMotion;$('connect').setAttribute('aria-label','开始动效预览');status('本地动效预览 · 轻点中间按钮开始（无声音）');}
