import { Conversation } from '../deploy/voice/node_modules/@elevenlabs/client/dist/platform/web/index.js';

const $=id=>document.getElementById(id);
let csrf='',conversation=null,callId=null,started=0,epoch=0,connecting=false,micMuted=false,soundMuted=false,mode='listening';
const status=text=>{$('status').textContent=text;};
async function api(route,body){const r=await fetch('/call/api/'+route,{method:body===undefined?'GET':'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-call-csrf':csrf},...(body===undefined?{}:{body:JSON.stringify(body)})});const j=await r.json();if(!r.ok){if(r.status===401)location.reload();throw new Error(j.error||'通话暂未接通，请稍后再试。');}return j;}
function idle(){document.body.classList.remove('speaking','recording');document.documentElement.style.setProperty('--level','0');$('controls').hidden=true;$('connect').hidden=false;$('connect').disabled=false;$('connect').textContent='再接通';$('connection').textContent='通话已结束';connecting=false;}
async function end(reason='通话已结束，文字记录已保留。'){
  epoch++;const c=conversation,id=callId;conversation=null;callId=null;connecting=false;idle();
  $('spoken').textContent='Call ended.';$('subtitle').textContent=reason;status('');
  // Close WebRTC immediately, then close the provider's upstream socket too.
  await Promise.allSettled([c?.endSession(),id?api('end',{callId:id}):Promise.resolve()]);
}
async function start(){
  if(connecting||conversation)return;
  if(!navigator.mediaDevices?.getUserMedia){status('请在 Safari 或 Chrome 中打开，并允许使用麦克风。');return;}
  connecting=true;const generation=++epoch;$('connect').disabled=true;status('正在打开麦克风…');
  let issued;
  try{
    const permission=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:false});
    permission.getTracks().forEach(t=>t.stop());if(generation!==epoch)return;
    const state=await api('state');csrf=state.csrf;if(generation!==epoch)return;
    status('正在接通…');issued=await api('connect',{});callId=issued.callId;
    if(generation!==epoch){await api('end',{callId:issued.callId});return;}
    const c=await Conversation.startSession({conversationToken:issued.token,connectionType:'webrtc',
      onConnect(){if(generation!==epoch)return;started=Date.now();$('connect').hidden=true;$('controls').hidden=false;$('connection').textContent='已接通 · 说话就好';$('spoken').textContent='我在听。';$('subtitle').textContent='说完稍停，他就会回答。';status('麦克风已打开');},
      onDisconnect(details){if(generation!==epoch)return;void end(details.reason==='error'?'连接断开了，已经停止收音。':'通话已结束，文字记录已保留。');},
      onError(){if(generation===epoch)status('声音连接出了点问题，请挂断后再试。');},
      onMessage({role,message}){if(generation!==epoch)return;if(role==='user'){$('transcript').textContent=message;status('他正在听你说的话…');}else{$('spoken').textContent=message;$('subtitle').textContent='';}},
      onModeChange({mode:next}){if(generation!==epoch)return;mode=next;document.body.classList.toggle('speaking',next==='speaking');status(next==='speaking'?'他正在说…':micMuted?'麦克风已暂停':'轮到你说了');},
      onVadScore({vadScore}){if(generation!==epoch||micMuted)return;document.body.classList.toggle('recording',vadScore>.4&&mode!=='speaking');},
      onInterruption(){if(generation===epoch)status('他在听，你继续说。');},
      onIncomingEvent(event){if(generation!==epoch)return;if(event.type==='tentative_user_transcript'){const t=event.tentative_user_transcription_event?.user_transcript;if(t)$('transcript').textContent=t;}},
    });
    if(generation!==epoch){await c.endSession();return;}
    conversation=c;micMuted=false;soundMuted=false;connecting=false;
    $('microphone').setAttribute('aria-pressed','false');$('speaker').setAttribute('aria-pressed','false');
  }catch(error){
    if(generation!==epoch)return;
    if(issued)await api('end',{callId:issued.callId}).catch(()=>{});
    conversation=null;callId=null;idle();
    status(error.name==='NotAllowedError'?'麦克风没有获得许可，请在浏览器设置中允许。':error.message||'这次没有接通，可以再试一次。');
  }finally{if(generation===epoch){connecting=false;$('connect').disabled=false;}}
}
$('connect').onclick=start;
$('hangup').onclick=()=>void end();
$('microphone').onclick=()=>{if(!conversation)return;micMuted=!micMuted;conversation.setMicMuted(micMuted);$('microphone').setAttribute('aria-pressed',String(micMuted));$('microphone').setAttribute('aria-label',micMuted?'打开麦克风':'暂停麦克风');$('microphone').querySelector('span').textContent=micMuted?'已暂停':'麦克风';document.body.classList.remove('recording');status(micMuted?'麦克风已暂停，点击可以继续说。':'麦克风已打开');};
$('speaker').onclick=()=>{if(!conversation)return;soundMuted=!soundMuted;conversation.setVolume({volume:soundMuted?0:1});$('speaker').setAttribute('aria-pressed',String(soundMuted));$('speaker').setAttribute('aria-label',soundMuted?'打开声音':'关闭声音');$('speaker').querySelector('span').textContent=soundMuted?'静音':'声音';};
$('history').onclick=async()=>{$('records').showModal();$('record-detail').replaceChildren();$('record-list').textContent='正在读取…';try{const s=await api('state');$('record-list').replaceChildren();for(const c of s.calls){const b=document.createElement('button');b.textContent=new Date(c.started).toLocaleString()+' · '+c.count+' 句';b.onclick=async()=>{try{const detail=await api('calls/'+c.id);$('record-detail').replaceChildren();for(const m of detail.messages){for(const [who,text]of [['你',m.text],['他',m.reply||m.error||'正在回复…']]){const p=document.createElement('p');p.textContent=who+'：'+text;p.className=who==='你'?'record-user':'';$('record-detail').append(p);}}}catch(e){status(e.message);}};$('record-list').append(b);}if(!s.calls.length)$('record-list').textContent='第一段通话，等你接通。';}catch(e){$('record-list').textContent=e.message;}};
$('close-records').onclick=()=>$('records').close();
setInterval(()=>{if(!conversation)return;const n=Math.floor((Date.now()-started)/1000);$('timer').textContent=String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');},1000);
function animate(){let level=0;if(conversation&&!soundMuted&&mode==='speaking'){try{level=conversation.getOutputVolume();}catch{}}document.documentElement.style.setProperty('--level',String(Math.min(level,1)));requestAnimationFrame(animate);}requestAnimationFrame(animate);
document.addEventListener('visibilitychange',()=>{if(document.hidden&&(conversation||connecting))void end('页面切到后台，通话已挂断。');});
window.addEventListener('pagehide',()=>{conversation?.endSession();if(callId)fetch('/call/api/end',{method:'POST',credentials:'same-origin',keepalive:true,headers:{'Content-Type':'application/json','x-call-csrf':csrf},body:JSON.stringify({callId})}).catch(()=>{});});
if(location.pathname.endsWith('/preview')){
  $('connect').textContent='登录并开始通话';$('connect').onclick=()=>location.assign('/call');$('history').disabled=true;
  status('界面预览 · 登录后可以开始语音通话');
}else api('state').then(s=>{csrf=s.csrf;$('name').textContent=s.name;document.title=s.name+' · 语音通话';if(s.busy)status('已有通话正在进行，请先挂断。');}).catch(e=>status(e.message));
