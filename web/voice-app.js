import {Conversation} from '../deploy/voice/node_modules/@elevenlabs/client/dist/platform/web/index.js';
import {EndAfterPlayback} from './voice-call-control.js';
import {captionWords,CaptionAudioClock,CaptionPlayback} from './voice-captions.js';
import {subtitleNames} from '../voice-english.js';
import {VoiceMotion,pcm16Level} from './voice-visualizer.js';
import {loadRawAudioProcessor} from '../deploy/voice/node_modules/@elevenlabs/client/dist/platform/web/rawAudioProcessor.generated.js';
import {WebAudioAdapter} from '../deploy/voice/node_modules/@elevenlabs/client/dist/platform/web/webAudioAdapter.js';
import {setWebRTCAudioAdapterFactory} from '../deploy/voice/node_modules/@elevenlabs/client/dist/WebRTCAudioAdapter.js';
import {CallRecording,localRecording} from './voice-recording.js';
const $=id=>document.getElementById(id),preview=location.pathname.endsWith('/preview');
let csrf='',conversation=null,callId=null,started=0,epoch=0,connecting=false,micMuted=false,soundMuted=false,mode='listening';
let liveTimer=null,liveStream=null,liveRevision='',liveSequence=-1,liveId=null,renderedId=null,playback=null,shown=null,agentText='',providerEvent=null,appliedAlignment=0,alignments=new Map();
const motion=new VoiceMotion();let outputAt=-Infinity,outputLevel=0,demoAudio=null;
let captionAudio=new CaptionAudioClock(),captionTurn=null;
let waiting=null;
const endPlayback=new EndAfterPlayback();
let invitationId=new URLSearchParams(location.search).get('invite'),endAcknowledging=false;
let recording=null,savedRecording=null,finishingRecording=false,saveUrls=[];
// Tap only the remote track. The SDK microphone stays exclusively in the
// conversation and never connects to either recording encoder.
class RecordingAudioAdapter extends WebAudioAdapter{
  constructor(){super();this.recording=recording;this.epoch=epoch;}
  async attachRemoteTrack(track,device){await super.attachRemoteTrack(track,device);try{this.recording?.addTrack('remote',track.mediaStreamTrack);}catch{this.recording?.warn('张辰的声音录制未接上，请保留页面。');}}
  setupOutputAnalysis(track,format,onAudioData,workletPaths){
    return super.setupOutputAnalysis(track,format,(data,peak)=>{
      if(this.epoch===epoch&&format.format==='pcm'&&format.sampleRate>0){
        const samples=new Int16Array(data);
        let square=0;
        for(let i=0;i<samples.length;i+=4)square+=(samples[i]/32768)**2;
        const audible=square>Math.ceil(samples.length/4)*.003**2;
        captionAudio.sample(samples.length*1000/format.sampleRate,audible);
      }
      onAudioData(data,peak);
    },workletPaths);
  }
}
setWebRTCAudioAdapterFactory(()=>new RecordingAudioAdapter());
function recordingSnapshot(){return {name:$('name').textContent,en:$('spoken').textContent,zh:$('subtitle').textContent,level:motion.level,micMuted,soundMuted,status:$('status').textContent};}
function recordingState(value){if(value.warning)$('record-state').textContent=value.warning;else if(value.phase==='recording')$('record-state').textContent=value.video?'正在本机录制音频和视频':'正在本机录制音频';else if(value.phase==='finishing')$('record-state').textContent='正在整理通话文件…';}
async function finishRecording(current,open=true){
  if(!current)return;finishingRecording=true;$('connect').disabled=true;
  try{const result=await current.finish();if(result.audio||result.video){savedRecording=result;$('save-call').hidden=false;$('record-state').textContent=result.warnings.length?result.warnings.join(' '):'本次通话已录好，可以保存。';
    if(!preview)void localRecording(result).then(saved=>{if(!saved&&savedRecording===result){result.warnings.push('浏览器未能保留副本，请在离开页面前下载。');$('save-note').textContent=result.warnings.join(' ');}});
    if(open&&!document.hidden)showRecording();
  }else $('record-state').textContent='本次没有录到可保存的文件。';}
  finally{finishingRecording=false;$('connect').disabled=false;}
}
function showRecording(){
  if(!savedRecording)return;const result=savedRecording;for(const url of saveUrls)URL.revokeObjectURL(url);saveUrls=[];$('saved-media').replaceChildren();
  $('save-note').textContent=(result.warnings||[]).join(' ')||'只保存张辰的原声，不包含你的声音。文件仅保存在这台设备，建议下载留存。';
  for(const kind of ['video','audio']){const part=result[kind];if(!part)continue;const section=document.createElement('section'),media=document.createElement(kind),label=kind==='video'?'通话视频':'通话音频',url=URL.createObjectURL(part.blob);saveUrls.push(url);media.controls=true;media.preload='metadata';media.src=url;if(kind==='video')media.playsInline=true;
    const title=document.createElement('h3');title.textContent=label+(part.partial?'（已录部分）':'');const save=document.createElement('button');save.className='primary';save.textContent='保存／分享'+(kind==='video'?'视频':'音频');
    save.onclick=async()=>{const stamp=(result.created||new Date().toISOString()).slice(0,19).replace(/[:T]/g,'-'),filename='ZhangChen-call-'+stamp+'-'+kind+'.'+part.extension;
      const file=new File([part.blob],filename,{type:part.type});
      if(navigator.canShare?.({files:[file]})&&navigator.share){try{await navigator.share({files:[file],title:label});return;}catch(error){if(error.name==='AbortError')return;}}
      const a=document.createElement('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();
    };section.append(title,media,save);$('saved-media').append(section);
  }
  if(!$('save-recording').open)$('save-recording').showModal();
}
const status=text=>{$('status').textContent=text;};
const caption=(en,zh)=>{
  $('spoken').textContent=en;
  $('subtitle').textContent=subtitleNames(zh);
  const area=$('subtitle').parentElement;
  // Keep the translation visible when an unusually long pair needs scrolling.
  area.scrollTop=area.scrollHeight;
};
async function api(route,body){const r=await fetch('/call/api/'+route,{method:body===undefined?'GET':'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-call-csrf':csrf},...(body===undefined?{}:{body:JSON.stringify(body)})});const j=await r.json();if(!r.ok){if(r.status===401)location.reload();throw new Error(j.error||'通话暂未接通，请稍后再试。');}return j;}
function resetCues(){playback=null;shown=null;renderedId=null;agentText='';providerEvent=null;appliedAlignment=0;alignments.clear();captionAudio=new CaptionAudioClock();captionTurn=null;outputAt=-Infinity;outputLevel=0;motion.reset();}
function idle(){endPlayback.reset();endAcknowledging=false;document.body.classList.remove('speaking','recording','voicing');document.documentElement.style.setProperty('--level','0');$('hangup').hidden=true;$('connect').hidden=false;$('connect').disabled=false;$('connect').setAttribute('aria-label','重新接通');$('microphone').disabled=true;$('speaker').disabled=true;$('connection').textContent='通话已结束';connecting=false;waiting=null;clearTimeout(liveTimer);liveTimer=null;liveStream?.close();liveStream=null;resetCues();}
async function end(reason='通话已结束。',code='manual'){if(!callId&&!conversation&&!connecting&&!demoAudio)return;epoch++;const c=conversation,id=callId,demo=demoAudio,current=recording;conversation=null;callId=null;demoAudio=null;recording=null;const saving=finishRecording(current,code!=='page-unloaded');idle();$('record-option').hidden=false;$('connect').disabled=finishingRecording;caption(code==='manual'?'Talk soon.':'Connection ended.',reason);status('');await Promise.allSettled([saving,c?.endSession(),demo?.close(),id?api('end',{callId:id,reason:code}):Promise.resolve()]);}
function showWait(){if(!waiting)return;const seconds=Math.max(0,Math.floor((Date.now()-waiting.at)/1000));const label=waiting.stage==='english'?'正在准备英文语音':waiting.stage==='queued'?'上一句还在处理':'正在等张辰回复';status(label+(seconds>=8?' · '+seconds+' 秒':'…'));}
const normalizedLine=text=>text.replace(/\s+/g,' ').trim();
function startCaptionTurn(text,liveMessageId=null){
  const input=captionWords(text)||normalizedLine(text);
  // The transcript and subtitle stream can reach the browser in either order.
  if(captionTurn?.input===input&&((liveMessageId&&!captionTurn.id)||(!liveMessageId&&!captionTurn.fromProvider))){
    if(liveMessageId)captionTurn.id=liveMessageId;
    else captionTurn.fromProvider=true;
    return;
  }
  playback?.interrupt();
  captionAudio=new CaptionAudioClock();
  captionTurn={input,id:liveMessageId,fromProvider:!liveMessageId};
}
function applyAlignment(){
  if(!playback||captionWords(agentText)!==playback.timeline.words)return;
  const chunks=alignments.get(providerEvent)||[];
  while(appliedAlignment<chunks.length)playback.addAlignment(chunks[appliedAlignment++]);
}
function receiveLive(value){
  if(value.unchanged||value.sequence<liveSequence)return;
  liveSequence=value.sequence;liveRevision=value.revision;
  if(value.ended){void end(value.endReason==='agent-ended'?'张辰已结束通话。':'通话已结束。',value.endReason==='agent-ended'?'agent-ended':'provider-ended');return;}
  const m=value.message;if(!m)return;endPlayback.update(value.agentEnd,m);
  $('transcript').textContent=subtitleNames(m.text);
  if(m.id!==liveId){liveId=m.id;playback?.interrupt();
    startCaptionTurn(m.text,m.id);
    const sameAudio=m.renderState==='ready'&&captionWords(agentText)===captionWords(m.segments.map(s=>s.en).join(' '));
    if(!sameAudio){agentText='';providerEvent=null;appliedAlignment=0;alignments.clear();}
  }
  if(m.renderState==='ready'&&m.segments.length&&renderedId!==m.id){
    renderedId=m.id;playback=new CaptionPlayback(m.segments,value.speed,captionAudio);
    waiting=null;appliedAlignment=0;applyAlignment();
    if(captionAudio.started)status('');
  }else if(m.error){waiting=null;playback?.interrupt();caption('','');status(m.error);}else if(m.state==='pending'||m.renderState==='preparing'){const at=Date.parse(m.at);waiting={stage:m.stage,at:Number.isFinite(at)?at:Date.now()};showWait();}else waiting=null;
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
  if(connecting||conversation||finishingRecording)return;if(!navigator.mediaDevices?.getUserMedia){status('请在 Safari 或 Chrome 中打开，并允许麦克风。');return;}
  connecting=true;const generation=++epoch;$('connect').disabled=true;status('正在打开麦克风…');let issued;
  try{
    micMuted=false;soundMuted=false;$('record-state').textContent=$('keep-call').checked?'准备本机录制…':'本次不录制。';
    if($('keep-call').checked){try{recording=new CallRecording({snapshot:recordingSnapshot,onState:recordingState});}catch(error){$('record-state').textContent=error.message;}}
    const permission=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false});permission.getTracks().forEach(t=>t.stop());if(generation!==epoch)return;
    const state=await api('state');csrf=state.csrf;if(generation!==epoch)return;status('正在接通…');issued=await api('connect',invitationId?{invitationId}:{});invitationId=null;endPlayback.reset();endAcknowledging=false;callId=issued.callId;liveRevision='';liveSequence=-1;liveId=null;mode='listening';resetCues();
    if(generation!==epoch){await api('end',{callId:issued.callId});return;}
    // Prepare the subtitle before starting WebRTC: the provider can begin
    // the greeting immediately, even before the normal transcript stream.
    const opening=issued.opening;
    if(opening){caption('','');playback=new CaptionPlayback([opening],issued.speed,captionAudio);}
    const c=await Conversation.startSession({conversationToken:issued.token,connectionType:'webrtc',workletPaths:{rawAudioProcessor:'/call/raw-audio-processor.js'},
      ...(opening?{overrides:{agent:{firstMessage:opening.en}}}:{}),
      onConnect(){if(generation!==epoch)return;started=Date.now();$('timer').textContent='00:00';$('connect').hidden=true;$('hangup').hidden=false;$('microphone').disabled=false;$('speaker').disabled=false;$('record-option').hidden=true;$('connection').textContent='已接通。英文语音，中文字幕。';if(!opening)caption("I'm listening.",'你说，我在听。');status('');try{recording?.start();}catch{const failed=recording;recording=null;void failed?.finish();$('record-state').textContent='内置录制没有启动，通话可以继续。';}watchLive(generation);},
      onDisconnect(details){if(generation===epoch)void end(details.reason==='error'?'声音连接中断，你的发言已保留在通话记录里。':waiting?'等待回复时连接结束，你的发言已保留。':'通话已结束。',details.reason==='error'?'provider-error':'provider-ended');},
      onError(){if(generation===epoch)status('声音连接中断，请重新接通。');},
      onMessage({role,message,event_id}){if(generation!==epoch)return;if(role==='user'){startCaptionTurn(message);$('transcript').textContent=subtitleNames(message);status('正在回应…');}else{endPlayback.response(message);agentText=message;if(providerEvent!==event_id)appliedAlignment=0;providerEvent=event_id;applyAlignment();if(/\p{Script=Han}/u.test(message.replace(/张思源/g,'')))status('英文语音暂未准备好。');}},
      onAudio(data){if(generation!==epoch)return;outputLevel=pcm16Level(data);outputAt=performance.now();endPlayback.sample(outputAt,outputLevel>.003);},
      onModeChange({mode:next}){if(generation!==epoch)return;endPlayback.mode(next,performance.now());mode=next;document.body.classList.toggle('speaking',next==='speaking');status(next==='listening'&&micMuted?'麦克风已暂停':'');},
      onVadScore({vadScore}){if(generation===epoch&&!micMuted)document.body.classList.toggle('recording',vadScore>.4&&mode!=='speaking');},
      onInterruption(){if(generation===epoch){endPlayback.interrupted();const target=endPlayback.target;if(target)void api('playback-complete',{callId,requestId:target.id,turnId:target.turnId,interrupted:true}).catch(()=>{});playback?.interrupt();status('');}},
      onIncomingEvent(event){if(generation!==epoch)return;if(event.type==='tentative_user_transcript'){const t=event.tentative_user_transcription_event?.user_transcript;if(t)$('transcript').textContent=subtitleNames(t);}
        if(event.type==='audio'&&event.audio_event?.alignment){const id=event.audio_event.event_id,a=event.audio_event.alignment;if(!alignments.has(id)){if(alignments.size>=4)alignments.delete(alignments.keys().next().value);alignments.set(id,[]);}const chunks=alignments.get(id);if(chunks.length<300)chunks.push(a);if(id===providerEvent)applyAlignment();}},
    });
    if(generation!==epoch){await c.endSession();return;}conversation=c;micMuted=false;soundMuted=false;connecting=false;$('microphone').setAttribute('aria-pressed','false');$('speaker').setAttribute('aria-pressed','false');
  }catch(error){if(generation!==epoch)return;if(issued)await api('end',{callId:issued.callId}).catch(()=>{});const failed=recording;recording=null;await finishRecording(failed,false);conversation=null;callId=null;idle();$('record-option').hidden=false;status(error.name==='NotAllowedError'?'请允许浏览器使用麦克风。':error.message||'暂时没有接通，请再试一次。');}
  finally{if(generation===epoch){connecting=false;$('connect').disabled=false;}}
}
async function showInvitation(){
  if(!invitationId)return;
  try{
    const i=await api('invitations/'+encodeURIComponent(invitationId));
    if(i.state!=='ringing'){invitationId=null;status(i.state==='accepted'?'这条来电已接听过，你可以直接拨回。':i.state==='declined'?'已选择暂不接听，你可以随时拨回。':'这条来电邀请已过期，你可以直接拨回。');return;}
    $('incoming-call').querySelector('h2').textContent=$('name').textContent+'来电';$('incoming-note').textContent=i.note;$('incoming-note').hidden=!i.note;$('incoming-call').showModal();
  }catch(e){invitationId=null;status(e.message);}
}
$('accept-call').onclick=()=>{$('incoming-call').close();void start();};
$('decline-call').onclick=async()=>{try{await api('decline',{invitationId});invitationId=null;$('incoming-call').close();status('已选择暂不接听，你可以随时拨回。');}catch(e){$('incoming-status').textContent=e.message;}};
$('incoming-call').addEventListener('cancel',event=>{event.preventDefault();$('decline-call').click();});
$('connect').onclick=start;$('hangup').onclick=()=>void end();
$('microphone').onclick=()=>{if(!conversation)return;micMuted=!micMuted;conversation.setMicMuted(micMuted);$('microphone').setAttribute('aria-pressed',String(micMuted));$('microphone').setAttribute('aria-label',micMuted?'打开麦克风':'暂停麦克风');document.body.classList.remove('recording');status(micMuted?'麦克风已暂停':'');};
$('speaker').onclick=()=>{if(!conversation)return;soundMuted=!soundMuted;conversation.setVolume({volume:soundMuted?0:1});$('speaker').setAttribute('aria-pressed',String(soundMuted));$('speaker').setAttribute('aria-label',soundMuted?'打开声音':'关闭声音');};
$('history').onclick=async()=>{
  $('records').showModal();$('record-detail').replaceChildren();$('record-list').textContent='正在读取…';
  try{const s=await api('state');$('record-list').replaceChildren();for(const c of s.calls){const b=document.createElement('button');b.textContent=new Date(c.started).toLocaleString()+' · '+c.count+' 句';b.onclick=async()=>{try{const detail=await api('calls/'+c.id);$('record-detail').replaceChildren();for(const m of detail.messages){for(const[who,text]of[['你',m.text],['他',(m.segments||[]).map(s=>s.en+'\n'+s.zh).join('\n\n')||m.reply||m.error||'正在回复…']]){const p=document.createElement('p');p.textContent=who+'：'+text;p.className=who==='你'?'record-user':'';$('record-detail').append(p);}}}catch(e){status(e.message);}};$('record-list').append(b);}if(!s.calls.length)$('record-list').textContent='还没有通话记录。';}catch(e){$('record-list').textContent=e.message;}
};
$('close-records').onclick=()=>$('records').close();
$('save-call').onclick=showRecording;
$('close-save').onclick=()=>{$('save-recording').querySelectorAll('audio,video').forEach(media=>media.pause());$('save-recording').close();};
if(!preview)void localRecording().then(result=>{if(result?.scope==='remote-only'&&!savedRecording){savedRecording=result;$('save-call').hidden=false;}});
setInterval(()=>{if(conversation||demoAudio){const n=Math.floor((Date.now()-started)/1000);$('timer').textContent=String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');}showWait();},1000);
async function acknowledgePlayback(proof){
  if(!callId||endAcknowledging)return;const id=callId,generation=epoch;endAcknowledging=true;
  try{const result=await api('playback-complete',{callId:id,...proof});if(generation===epoch&&result.ended)await end('张辰已结束通话。','agent-ended');}
  catch{if(generation===epoch){endAcknowledging=false;status('挂断未确认，通话继续。');}}
}
function animate(){const now=performance.now();let raw=0;if((conversation||demoAudio)&&!soundMuted){try{const value=conversation?.getOutputVolume();if(Number.isFinite(value))raw=value;}catch{}if(now-outputAt<150)raw=Math.max(raw,outputLevel);}
  const level=motion.sample(raw,now);document.documentElement.style.setProperty('--level',String(level));document.body.classList.toggle('voicing',level>.025);
  const endProof=endPlayback.ready(now,alignments.get(providerEvent));if(endProof)void acknowledgePlayback(endProof);
  if(playback){const cue=playback.cue(now);if(cue&&cue!==shown){shown=cue;caption(cue.en,cue.zh);}}requestAnimationFrame(animate);}requestAnimationFrame(animate);
document.addEventListener('visibilitychange',()=>{if(document.hidden&&(conversation||connecting||demoAudio))void end('页面切到后台，通话已挂断。','page-hidden');});
window.addEventListener('pagehide',()=>{void recording?.finish();conversation?.endSession();demoAudio?.close();if(callId)fetch('/call/api/end',{method:'POST',credentials:'same-origin',keepalive:true,headers:{'Content-Type':'application/json','x-call-csrf':csrf},body:JSON.stringify({callId,reason:'page-unloaded'})}).catch(()=>{});});
window.addEventListener('beforeunload',event=>{if(recording||finishingRecording){event.preventDefault();event.returnValue='';}});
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
async function previewRecording(){
  if(demoAudio||finishingRecording)return;
  const ctx=new AudioContext();demoAudio=ctx;await ctx.resume();
  try{
    recording=new CallRecording({snapshot:recordingSnapshot,onState:recordingState});
    for(const [who,hz]of [['mic',440],['remote',880]]){
      const source=ctx.createOscillator(),gain=ctx.createGain(),destination=ctx.createMediaStreamDestination();source.frequency.value=hz;gain.gain.value=0;
      source.connect(gain);gain.connect(destination);recording.addTrack(who,destination.stream.getAudioTracks()[0]);
      const at=ctx.currentTime;for(const [delay,volume]of (who==='mic'?[[0,.15],[2,0],[4,.15],[6,0]]:[[0,0],[2,.15],[4,.15],[8,0]]))gain.gain.setValueAtTime(volume,at+delay);source.start();
    }
    started=Date.now();recording.start();$('connect').hidden=true;$('hangup').hidden=false;$('record-option').hidden=true;
    for(const [ms,en,zh,level]of [[0,'Your voice is excluded','测试：你的音轨不进入录制',0],[2000,'His original voice','测试：只保存他的音轨',.15],[4000,'Only his voice, even during overlap','测试：同时有声音时，仍只保存他的音轨',.15],[6000,'Still only his voice','测试：始终只保存他的音轨',.15]])setTimeout(()=>{if(demoAudio!==ctx)return;caption(en,zh);outputLevel=level;outputAt=performance.now();},ms);
    status('本地录制测试 · 8 秒，不使用麦克风或真实通话');setTimeout(()=>{if(demoAudio===ctx)void end('测试录制已完成。');},8100);
  }catch(error){const current=recording;recording=null;demoAudio=null;await Promise.allSettled([ctx.close(),current?.finish()]);status(error.message||'录制测试没有启动。');}
}
if(preview){caption("But An'an, I'm being serious.",'但是安安，我说真的。');$('timer').textContent='01:07';status('界面预览 · 轻点中间按钮登录');$('connect').onclick=()=>location.assign('/call');$('history').disabled=true;}
else api('state').then(s=>{csrf=s.csrf;$('name').textContent=s.name;document.title=s.name+' · 通话';if(s.busy)status('已有通话正在进行，请先挂断。');else void showInvitation();}).catch(e=>status(e.message));
if(preview&&new URLSearchParams(location.search).has('motion')){$('connect').onclick=previewMotion;$('connect').setAttribute('aria-label','开始动效预览');status('本地动效预览 · 轻点中间按钮开始（无声音）');}
if(preview&&new URLSearchParams(location.search).has('recording')){$('connect').onclick=previewRecording;$('connect').setAttribute('aria-label','测试本机录制');status('录制测试 · 只保存模拟的张辰音轨，不会呼叫他');}

