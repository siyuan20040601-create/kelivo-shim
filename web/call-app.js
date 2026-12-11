const $ = id => document.getElementById(id);
let csrf = '', callId = null, started = 0, connected = false, sending = false, generation = 0;
let ctx, gain, analyser, source, events, jobId, muted = false, playing = false, networkDone = false, turnIssue = false;
let queue = [], lastReply = [], lines = [], audioEpoch = 0, current = null, silenced = false;
const status = s => { $('status').textContent = s; };
async function api(route, body) {
  const r = await fetch('/call/api/' + route, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', headers: { 'Content-Type':'application/json','x-call-csrf':csrf }, ...(body === undefined ? {} : {body:JSON.stringify(body)}) });
  const j = await r.json(); if (!r.ok) { if(r.status===401)location.reload(); throw new Error(j.error || '连接暂时断开了。'); } return j;
}
function unlock() {
  ctx ||= new (window.AudioContext || window.webkitAudioContext)();
  if (!gain) { gain=ctx.createGain();analyser=ctx.createAnalyser();analyser.fftSize=256;gain.connect(analyser);analyser.connect(ctx.destination); }
  gain.gain.value=muted?0:1;
  const p=ctx.resume();p.catch(()=>{$('resume').hidden=false;});return p;
}
function stopAudio() {
  audioEpoch++;queue=[];playing=false;current=null;
  if(source){source.onended=null;try{source.stop();}catch{}source.disconnect();source=null;}
  document.body.classList.remove('speaking');document.documentElement.style.setProperty('--level','0');
}
async function pump() {
  if(playing || !connected || !queue.length)return;
  if(ctx.state!=='running'){$('resume').hidden=false;status('点一下继续播放声音。');return;}
  const item=queue.shift(),epoch=audioEpoch;
  playing=true;current=item;
  try{
    const binary=Uint8Array.from(atob(item.audio),c=>c.charCodeAt(0));
    const buffer=await ctx.decodeAudioData(binary.buffer);
    if(epoch!==audioEpoch || !connected)return;
    $('spoken').textContent=item.line.spoken;$('subtitle').textContent=item.line.subtitle || '';
    source=ctx.createBufferSource();source.buffer=buffer;source.connect(gain);
    source.onended=()=>{if(epoch!==audioEpoch)return;source.disconnect();source=null;playing=false;current=null;document.body.classList.remove('speaking');if(queue.length)void pump();else if(networkDone)status('你可以继续说。');};
    document.body.classList.add('speaking');status(muted?'声音已关闭。':'他正在说…');source.start();
  }catch{if(epoch===audioEpoch){playing=false;status('这句声音没能播放，文字已保留。');void pump();}}
}
function animate(){if(analyser&&playing&&!muted){const data=new Uint8Array(analyser.frequencyBinCount);analyser.getByteFrequencyData(data);document.documentElement.style.setProperty('--level',String(data.reduce((a,b)=>a+b,0)/data.length/128));}else document.documentElement.style.setProperty('--level','0');requestAnimationFrame(animate);}
requestAnimationFrame(animate);
function keyboard(open){$('composer').hidden=!open;document.body.classList.toggle('typing',open);$('keyboard').setAttribute('aria-expanded',String(open));if(open)$('message').focus();else $('message').blur();}
function watch(id, turnGeneration) {
  events?.close();jobId=id;networkDone=false;silenced=false;turnIssue=false;
  events=new EventSource('/call/api/turn/'+encodeURIComponent(id)+'/events');
  const on=(type,fn)=>events.addEventListener(type,e=>{if(turnGeneration!==generation)return;try{fn(JSON.parse(e.data));}catch{status('这段回复接收不完整，请查看通话记录。');}});
  on('status',j=>{if(!playing)status(j.text);});
  on('reply',j=>{lines=j.lines || [];lastReply=[];$('replay').disabled=true;if(lines.length){$('spoken').textContent=lines[0].spoken;$('subtitle').textContent=lines[0].subtitle || '';}else{$('spoken').textContent=j.text || '';$('subtitle').textContent='';}});
  on('audio',j=>{const item={audio:j.audio,line:lines[j.index]};if(!item.line)return;lastReply.push(item);$('replay').disabled=false;if(!silenced){queue.push(item);void pump();}});
  on('warning',j=>{turnIssue=true;status(j.text);});on('failure',j=>{turnIssue=true;status(j.text);});
  on('done',()=>{networkDone=true;sending=false;$('send').disabled=false;events.close();events=null;jobId=null;if(!playing&&!queue.length&&!turnIssue)status('你可以继续说。');});
  events.onerror=()=>{if(!networkDone)status('连接正在恢复，文字记录会保留。');};
}
async function start(){
  unlock(); // Initiate audio from the tap, before any network await.
  $('connect').disabled=true;
  try{
    const state=await api('state');csrf=state.csrf;
    if(state.busy){status('上一句还在处理，请稍后接通。');return;}
    const c=await api('calls',{});callId=c.id;started=Date.now();connected=true;generation++;
    $('connect').hidden=true;$('controls').hidden=false;$('secondary').hidden=false;$('connection').textContent='已接通 · 你打字，他开口';
    $('spoken').textContent='Connected.';$('subtitle').textContent='接通了。写下你想对他说的话。';status('');keyboard(true);
  }catch(e){status(e.message);}finally{$('connect').disabled=false;}
}
$('connect').onclick=start;
$('keyboard').onclick=()=>keyboard($('composer').hidden);
$('composer').onsubmit=async e=>{
  e.preventDefault();const text=$('message').value.trim();if(!text||sending||!connected)return;
  unlock();stopAudio();sending=true;$('send').disabled=true;const turnGeneration=++generation;
  status('消息正在送过去…');
  try{const j=await api('turn',{callId,id:crypto.randomUUID(),text});$('message').value='';keyboard(false);watch(j.id,turnGeneration);}
  catch(error){sending=false;$('send').disabled=false;status(error.message);}
};
$('message').addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey))$('composer').requestSubmit();});
$('interrupt').onclick=()=>{silenced=true;stopAudio();if(jobId)api('interrupt',{id:jobId}).catch(e=>status(e.message));status(sending?'已停止声音，正在完成的回复会保留。':'声音已停止，你可以继续打字。');};
$('speaker').onclick=()=>{muted=!muted;if(gain)gain.gain.value=muted?0:1;$('speaker').setAttribute('aria-pressed',String(muted));$('speaker').setAttribute('aria-label',muted?'打开声音':'关闭声音');$('speaker').querySelector('span').textContent=muted?'静音':'声音';};
$('replay').onclick=()=>{unlock();stopAudio();queue=lastReply.slice();networkDone=true;void pump();};
$('resume').onclick=async()=>{try{await unlock();$('resume').hidden=true;void pump();}catch{status('请再点一次播放。');}};
$('hangup').onclick=async()=>{
  stopAudio();events?.close();events=null;generation++;connected=false;sending=false;keyboard(false);
  $('controls').hidden=true;$('secondary').hidden=true;$('connect').hidden=false;$('connect').textContent='再接通';$('send').disabled=false;$('resume').hidden=true;
  $('connection').textContent='这段声音，留在我们的通话里。';$('spoken').textContent='Call ended.';$('subtitle').textContent='通话已结束，文字记录已保留。';
  status('');try{await api('end',{callId});}catch(e){status(e.message);}
};
$('history').onclick=async()=>{
  $('record-detail').replaceChildren();$('record-list').replaceChildren();$('records').showModal();
  try{const s=await api('state');for(const c of s.calls){const b=document.createElement('button');b.textContent=new Date(c.started).toLocaleString()+' · '+c.count+' 条';b.onclick=async()=>{try{const j=await api('calls/'+c.id);$('record-detail').replaceChildren();for(const m of j.messages){const u=document.createElement('p');u.className='record-user';u.textContent='你：'+m.user;$('record-detail').append(u);const a=document.createElement('p');a.textContent=(m.lines||[]).map(l=>l.spoken+'\n'+l.subtitle).join('\n\n')||m.reply||({pending:'他还在回复…',uncertain:'上次连接中断，这条消息未自动重发。',error:m.error}[m.state])||'尚未收到回复';$('record-detail').append(a);}}catch(e){status(e.message);}};$('record-list').append(b);}if(!s.calls.length)$('record-list').textContent='第一段通话，等你接通。';}catch(e){$('record-list').textContent=e.message;}
};
$('close-records').onclick=()=>$('records').close();
setInterval(()=>{if(connected){const n=Math.floor((Date.now()-started)/1000);$('timer').textContent=String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');}},1000);
api('state').then(s=>{csrf=s.csrf;$('name').textContent=s.name;document.title=s.name+' · 通话';if(s.busy)status('上一句仍在处理，完成后可以接通。');}).catch(e=>status(e.message));
