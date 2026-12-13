import test from 'node:test';
import assert from 'node:assert/strict';
import {CallRecording,recordingExtension} from '../web/voice-recording.js';
import {wrapText} from '../web/voice-recording-view.js';

function rig({video=true,mp4=true,limits={}}={}){
  let now=0;const recorders=[],tracks=[],nodes=[],states=[],intervals=new Set();
  const track=(kind='audio')=>{const t={kind,stops:0,stop(){this.stops++;}};tracks.push(t);return t;};
  class Stream{constructor(items=[]){this.items=items;}getTracks(){return this.items;}getAudioTracks(){return this.items.filter(t=>t.kind==='audio');}getVideoTracks(){return this.items.filter(t=>t.kind==='video');}}
  const node=()=>{const n={gain:{value:1},connections:[],disconnects:0,connect(to){this.connections.push(to);},disconnect(){this.disconnects++;}};nodes.push(n);return n;};
  class Context{
    constructor(){this.state='suspended';this.closes=0;}
    createMediaStreamDestination(){return {...node(),stream:new Stream([track()])};}
    createDynamicsCompressor(){return {...node(),threshold:{},knee:{},ratio:{}};}
    createGain(){return node();}
    createMediaStreamSource(stream){return {...node(),stream};}
    async resume(){this.state='running';}
    async close(){this.state='closed';this.closes++;}
  }
  class Recorder{
    static isTypeSupported(type){return mp4?type.includes('mp4'):type.includes('webm');}
    constructor(stream,{mimeType}){this.stream=stream;this.mimeType=mimeType;this.state='inactive';recorders.push(this);}
    start(){this.state='recording';}
    emit(text){this.ondataavailable({data:new Blob([text],{type:this.mimeType})});}
    stop(){this.state='inactive';queueMicrotask(()=>{this.emit('final');this.onstop();});}
  }
  const context=new Proxy({}, {get(_,key){if(key==='measureText')return text=>({width:[...text].length*8});if(key==='createRadialGradient')return()=>({addColorStop(){}});return()=>{};},set(){return true;}});
  const env={AudioContext:Context,MediaStream:Stream,MediaRecorder:Recorder,Blob,performance:{now:()=>now},document:{createElement:()=>({getContext:()=>context,...(video?{captureStream:()=>new Stream([track('video')])}:{})})},setInterval:fn=>{intervals.add(fn);return fn;},clearInterval:id=>intervals.delete(id),setTimeout,clearTimeout};
  const capture=new CallRecording({env,onState:state=>states.push(state),...limits});
  return {capture,recorders,tracks,nodes,states,intervals,track,tick:ms=>{now=ms;for(const fn of intervals)fn();}};
}

test('only the remote original track enters either encoder; mic tracks are rejected',async()=>{
  const r=rig(),mic=r.track(),remote=r.track();r.capture.addTrack('mic',mic);r.capture.addTrack('remote',remote);
  assert.equal(r.capture.sources.has('mic'),false);assert.equal(r.capture.sources.size,1);
  assert.equal(r.capture.sources.get('remote').source.connections[0],r.capture.destination);
  r.capture.start();r.tick(6000);
  const result=await r.capture.finish();assert.equal(result.duration,6000);assert.ok(result.audio.blob.size);assert.ok(result.video.blob.size);
  assert.equal(result.scope,'remote-only');assert.equal(mic.stops,0);assert.equal(remote.stops,0);assert.equal(r.capture.ctx.closes,1);assert.equal(r.intervals.size,0);
});
test('hangup awaits the final chunk of BOTH encoders and repeated finish is idempotent',async()=>{
  const r=rig();r.capture.start();r.recorders[0].emit('before-');r.recorders[1].emit('video-');
  const p=r.capture.finish();assert.equal(r.capture.finish(),p);const result=await p;
  assert.equal(await result.audio.blob.text(),'before-final');assert.equal(await result.video.blob.text(),'video-final');assert.equal(result.audio.extension,'mp4');
});
test('replacing remote tracks disconnects the old branch and cannot duplicate audio',async()=>{
  const r=rig(),first=r.track(),second=r.track();r.capture.addTrack('remote',first);const old=r.capture.sources.get('remote').source;r.capture.addTrack('remote',first);assert.equal(old.disconnects,0);
  r.capture.addTrack('remote',second);assert.equal(old.disconnects,1);assert.equal(r.capture.sources.get('remote').track,second);await r.capture.finish();assert.equal(second.stops,0);
});
test('missing video support retains usable audio with the actual WebM extension',async()=>{
  const r=rig({video:false,mp4:false});r.capture.start();const result=await r.capture.finish();assert.ok(result.audio.blob.size);assert.equal(result.video,undefined);assert.equal(result.audio.extension,'webm');assert.match(result.warnings.join(' '),/只能保存音频/);
  assert.equal(recordingExtension('audio/aac'),null);
});
test('video size limit stops only video and labels a partial export while audio continues',async()=>{
  const r=rig({limits:{maxVideoBytes:8}});r.capture.start();r.recorders[1].emit('a-large-video-chunk');await Promise.resolve();assert.equal(r.recorders[1].state,'inactive');assert.equal(r.recorders[0].state,'recording');
  r.tick(9000);const result=await r.capture.finish();assert.equal(result.video.partial,true);assert.equal(result.audio.partial,false);assert.match(result.warnings.join(' '),/音频仍会继续/);
});
test('error followed by final data and stop still preserves the encoder tail',async()=>{
  const r=rig();r.capture.start();r.recorders[0].onerror();const result=await r.capture.finish();assert.equal(await result.audio.blob.text(),'final');assert.equal(result.audio.partial,true);
});
test('canvas captions wrap long English and Chinese without dropping words or emoji',()=>{
  const c={measureText:text=>({width:[...text].length})};
  const text='Mwah. Sleep well, 安安。😊';const lines=wrapText(c,text,8);assert.ok(lines.every(line=>[...line].length<=8));assert.equal(lines.join('').replace(/\s/g,''),text.replace(/\s/g,''));
});
