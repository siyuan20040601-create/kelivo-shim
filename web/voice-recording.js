import {drawCallFrame} from './voice-recording-view.js';

export const recordingTypes={audio:['audio/mp4;codecs=mp4a.40.2','audio/mp4','audio/webm;codecs=opus','audio/webm'],video:['video/mp4;codecs=avc1.42E01E,mp4a.40.2','video/mp4','video/webm;codecs=vp8,opus','video/webm']};
export function recordingExtension(type){return type.includes('mp4')?'mp4':type.includes('webm')?'webm':null;}

// Record ONLY the remote original track. Local microphone tracks are rejected
// even if accidentally passed here. A continuous audio clock preserves waiting
// time and interruptions without changing the voice or stopping SDK tracks.
export class CallRecording{
  constructor({snapshot=()=>({}),onState=()=>{},env=globalThis,maxVideoBytes=150*1024*1024,maxAudioBytes=48*1024*1024}={}){
    this.env=env;this.snapshot=snapshot;this.onState=onState;this.limits={video:maxVideoBytes,audio:maxAudioBytes};this.parts={};this.sources=new Map();this.warnings=[];this.active=false;this.finished=false;
    if(!env.MediaRecorder||!(env.AudioContext||env.webkitAudioContext))throw new Error('这个浏览器暂不支持内置录制，请用 Safari 打开。');
    this.ctx=new (env.AudioContext||env.webkitAudioContext)();
    this.destination=this.ctx.createMediaStreamDestination();
    // Resume within the connect gesture, before network/token awaits consume it.
    this.resuming=this.ctx.resume();this.resuming.catch(()=>{});
    this.ctx.onstatechange=()=>{if(this.active&&this.ctx.state!=='running')this.warn('音频录制被浏览器暂停，本次文件可能有空缺。');};
  }
  warn(text){if(!this.warnings.includes(text)){this.warnings.push(text);this.onState({phase:this.active?'recording':'ready',warning:text});}}
  addTrack(who,track){
    if(this.finished||who!=='remote'||!track||track.kind!=='audio')return;
    const old=this.sources.get(who);if(old?.track===track)return;old?.source.disconnect();
    const source=this.ctx.createMediaStreamSource(new this.env.MediaStream([track]));source.connect(this.destination);this.sources.set(who,{source,track});
  }
  createPart(kind,stream){
    let recorder,last;for(const mimeType of recordingTypes[kind]){
      if(this.env.MediaRecorder.isTypeSupported&&!this.env.MediaRecorder.isTypeSupported(mimeType))continue;
      try{recorder=new this.env.MediaRecorder(stream,{mimeType,audioBitsPerSecond:128000,...(kind==='video'?{videoBitsPerSecond:4000000}:{})});break;}catch(error){last=error;}
    }
    if(!recorder)throw last||new Error('此浏览器没有可用的录制格式。');
    const part={recorder,chunks:[],bytes:0,partial:false,done:null,type:recorder.mimeType};
    part.done=new Promise(resolve=>{
      recorder.ondataavailable=event=>{if(!event.data?.size)return;part.chunks.push(event.data);part.bytes+=event.data.size;
        if(part.bytes>=this.limits[kind]&&recorder.state!=='inactive'){part.partial=true;this.warn(kind==='video'?'视频达到本机录制大小上限，已保留前半段，音频仍会继续录制。':'音频达到本机录制大小上限，已保留录到的部分。');recorder.stop();}};
      recorder.onerror=()=>{part.partial=true;this.warn(kind==='video'?'视频录制中断，已保留录到的部分。':'音频录制中断，已保留录到的部分。');if(recorder.state!=='inactive'){try{recorder.stop();}catch{resolve();}}};
      recorder.onstop=()=>{if(kind==='video')this.env.clearInterval(this.frames);resolve();};
    });
    recorder.start(2000);this.parts[kind]=part;
    return part;
  }
  start(){
    if(this.active||this.finished)return;
    if(this.ctx.state!=='running')this.ctx.resume().catch(()=>this.warn('音频录制未能启动，请检查浏览器声音权限。'));
    this.startAt=this.env.performance.now();this.created=new Date().toISOString();
    this.createPart('audio',new this.env.MediaStream(this.destination.stream.getAudioTracks()));
    this.active=true;
    try{
      this.canvas=this.env.document.createElement('canvas');this.canvas.width=1080;this.canvas.height=1920;
      if(!this.canvas.captureStream)throw new Error('canvas capture unsupported');
      this.draw();this.canvasStream=this.canvas.captureStream(30);
      this.createPart('video',new this.env.MediaStream([...this.canvasStream.getVideoTracks(),...this.destination.stream.getAudioTracks()]));
      this.frames=this.env.setInterval(()=>this.draw(),1000/30);
    }catch{this.canvasStream?.getTracks().forEach(track=>track.stop());this.canvasStream=null;this.warn('这个浏览器暂时只能保存音频。');}
    this.onState({phase:'recording',video:!!this.parts.video});
  }
  draw(){try{drawCallFrame(this.canvas,this.snapshot(),Math.max(0,this.env.performance.now()-this.startAt));}catch{if(this.active)this.warn('通话画面录制失败，请保存音频。');}}
  finish(){
    if(this.finishing)return this.finishing;
    this.finished=true;this.active=false;this.env.clearInterval(this.frames);
    if(this.canvas&&this.startAt!==undefined)this.draw();
    const duration=this.startAt===undefined?0:Math.max(0,this.env.performance.now()-this.startAt);
    for(const part of Object.values(this.parts)){if(part.recorder.state!=='inactive')try{part.recorder.stop();}catch{part.partial=true;}}
    this.onState({phase:'finishing'});
    this.finishing=(async()=>{
      // Final dataavailable comes BEFORE stop. Never resolve after stop() alone.
      let timeout;const complete=Promise.all(Object.values(this.parts).map(part=>part.done)).then(()=>true);
      const clean=await Promise.race([complete,new Promise(resolve=>{timeout=this.env.setTimeout(()=>resolve(false),8000);})]);this.env.clearTimeout(timeout);
      const result={scope:'remote-only',created:this.created,duration,warnings:[...this.warnings]};
      for(const [kind,part]of Object.entries(this.parts)){
        const type=part.recorder.mimeType||part.type,extension=recordingExtension(type);
        if(part.chunks.length&&extension)result[kind]={blob:new this.env.Blob(part.chunks,{type}),extension,type,partial:part.partial||!clean};
        part.chunks=[];
      }
      if(!this.sources.has('remote')&&this.startAt!==undefined)result.warnings.push('没有接到张辰的音轨，录音可能缺少他的声音。');
      if(!clean)result.warnings.push('浏览器没有完成文件封装，已保留可恢复的部分。');
      for(const {source}of this.sources.values())source.disconnect();this.sources.clear();
      this.canvasStream?.getTracks().forEach(track=>track.stop());this.destination.stream.getTracks().forEach(track=>track.stop());
      await this.ctx.close().catch(()=>{});this.onState({phase:'ready',result});return result;
    })();return this.finishing;
  }
}

// Completed files stay on this device. Failure/quota/private browsing never
// removes the in-memory download; nothing is sent to a server or provider.
export async function localRecording(value){
  if(!globalThis.indexedDB)return null;
  return new Promise(resolve=>{
    let settled=false;const finish=value=>{if(settled)return;settled=true;clearTimeout(timeout);resolve(value);};const timeout=setTimeout(()=>finish(null),3000);
    let request;try{request=indexedDB.open('call-keepsake',1);}catch{finish(null);return;}
    request.onupgradeneeded=()=>request.result.createObjectStore('last');
    request.onerror=()=>finish(null);
    request.onsuccess=()=>{const db=request.result;if(settled){db.close();return;}try{const tx=db.transaction('last',value?'readwrite':'readonly'),store=tx.objectStore('last');const operation=value?store.put(value,'recording'):store.get('recording');let result;
      operation.onsuccess=()=>{result=operation.result;};tx.oncomplete=()=>{db.close();finish(value||result||null);};tx.onerror=tx.onabort=()=>{db.close();finish(null);};
    }catch{db.close();finish(null);}};
  });
}
