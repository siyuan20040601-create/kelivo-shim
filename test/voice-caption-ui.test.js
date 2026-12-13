import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {CaptionPlayback} from '../web/voice-captions.js';
import {VoiceMotion,pcm16Level} from '../web/voice-visualizer.js';

// Exercise the real page callbacks with reordered SDK/HTTP events. No provider,
// resident model, microphone or private history is used by this fixture.
async function page(){
  let clock=0,frame,interval,callbacks,stream,sequence=1,volume=0;const elements=new Map(),styles=new Map();
  const element=id=>{if(!elements.has(id))elements.set(id,{textContent:'',hidden:false,disabled:false,setAttribute(){},classList:{remove(){},toggle(){}},style:{setProperty(name,value){styles.set(name,value);}}});return elements.get(id);};
  const conversation={endSession:async()=>{},getOutputVolume:()=>volume,setVolume(){},setMicMuted(){}};
  const context={CaptionPlayback,VoiceMotion,pcm16Level,WebAudioAdapter:class{},setWebRTCAudioAdapterFactory(){},localRecording:async()=>null,console,Response,URL,Map,Promise,Date:class extends Date{static now(){return clock;}},EventSource:class{constructor(){stream=this;this.readyState=1;}close(){this.readyState=2;}},
    Conversation:{startSession:async options=>{callbacks=options;options.onConnect();return conversation;}},
    document:{getElementById:element,body:element('body'),documentElement:element('root'),addEventListener(){}},
    location:{pathname:'/call',reload(){}},window:{addEventListener(){}},performance:{now:()=>clock},
    navigator:{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}]})}},
    requestAnimationFrame:callback=>{frame=callback;},setInterval:callback=>{interval=callback;return 1;},setTimeout:()=>1,clearTimeout(){},
    fetch:async url=>Response.json(url.endsWith('/state')?{csrf:'test-csrf',name:'张辰',calls:[]}:url.endsWith('/connect')?{token:'test-token',callId:'00000000-0000-0000-0000-000000000000'}:{revision:'empty',sequence:1,message:null}),
  };
  const source=fs.readFileSync(new URL('../web/voice-app.js',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
  vm.runInNewContext(source,context);await element('connect').onclick();await Promise.resolve();
  assert.equal(callbacks.workletPaths.rawAudioProcessor,'/call/raw-audio-processor.js');
  return {callbacks,text:id=>element(id).textContent,tick:at=>{clock=at;frame();},second:()=>interval(),setOutput:value=>{volume=value;},level:()=>Number(styles.get('--level')),mute:()=>element('speaker').onclick(),
    push:(message,order=++sequence)=>stream.onmessage({data:JSON.stringify({sequence:order,revision:`${message.id}:${message.renderState}`,speed:1,message})})};
}
const segments=[{en:'The first line stays readable.',zh:'第一句看得清楚。'},{en:'Then this line follows naturally.',zh:'然后自然到下一句。'}];

test('page shows captions immediately, holds them through listening/chunk changes and late ASR',async()=>{
  const p=await page();p.push({id:'reply-1',text:'你在吗',state:'pending',renderState:'waiting',segments:[]});
  p.callbacks.onModeChange({mode:'speaking'});p.tick(400);p.callbacks.onModeChange({mode:'listening'});
  p.tick(500);p.push({id:'reply-1',text:'你在吗',state:'complete',renderState:'ready',segments});
  assert.equal(p.text('spoken'),segments[0].en);assert.equal(p.text('subtitle'),segments[0].zh);
  p.callbacks.onMessage({role:'user',message:'你在吗'});assert.equal(p.text('spoken'),segments[0].en);
  p.tick(2400);assert.equal(p.text('spoken'),segments[0].en);p.tick(2500);assert.equal(p.text('spoken'),segments[1].en);
  p.callbacks.onModeChange({mode:'speaking'});p.callbacks.onModeChange({mode:'listening'});
  p.tick(20000);assert.equal(p.text('spoken'),segments[1].en);
  p.push({id:'reply-2',text:'再说一句',state:'pending',renderState:'waiting',segments:[]});
  p.tick(25000);assert.equal(p.text('spoken'),segments[1].en);
  // An older polling response must not replace the streamed response.
  p.push({id:'stale',text:'old',state:'complete',renderState:'ready',segments:[{en:'Old.',zh:'旧。'}]},1);
  assert.equal(p.text('spoken'),segments[1].en);
  p.push({id:'reply-2',text:'再说一句',state:'complete',renderState:'ready',segments:[{en:'Still here.',zh:'还在。'}]});
  assert.equal(p.text('spoken'),'Still here.');
});

test('metadata arriving after a short reply still displays every cue without a flash',async()=>{
  const p=await page();p.callbacks.onModeChange({mode:'speaking'});p.tick(200);p.callbacks.onModeChange({mode:'listening'});
  p.tick(6000);p.push({id:'late',text:'在吗',state:'complete',renderState:'ready',segments});
  assert.equal(p.text('spoken'),segments[0].en);p.tick(7900);assert.equal(p.text('spoken'),segments[0].en);
  p.tick(8000);assert.equal(p.text('spoken'),segments[1].en);p.tick(20000);assert.equal(p.text('subtitle'),segments[1].zh);
});

test('orb follows output audio without a speaking-mode gate and settles when muted',async()=>{
  const p=await page();p.setOutput(.04);for(let i=1;i<25;i++)p.tick(i*16);const quiet=p.level();assert.ok(quiet>.1);
  p.setOutput(.16);for(let i=25;i<50;i++)p.tick(i*16);assert.ok(p.level()>quiet+.2);
  p.mute();for(let i=50;i<200;i++)p.tick(i*16);assert.ok(p.level()<.005);
});

test('captured output audio anchors a reply even when captions arrive after SDK text',async()=>{
  const p=await page();p.tick(1000);p.callbacks.onMessage({role:'agent',event_id:7,message:segments.map(s=>s.en).join(' ')});
  const pcm=Buffer.alloc(2400);for(let i=0;i<1200;i++)pcm.writeInt16LE(4000,i*2);
  p.callbacks.onAudio(pcm.toString('base64'));p.tick(1200);p.push({id:'audio-first',text:'在吗',state:'complete',renderState:'ready',segments});
  p.tick(2500);assert.equal(p.text('spoken'),segments[0].en);p.tick(2700);assert.equal(p.text('spoken'),segments[1].en);
  p.setOutput(0);p.tick(3010);p.callbacks.onAudio(pcm.toString('base64'));p.tick(3026);assert.ok(p.level()>.02);
});

test('waiting state identifies the slow phase and disconnect explains that the utterance was retained',async()=>{
  const p=await page();p.push({id:'waiting',text:'在吗',at:new Date(0).toISOString(),stage:'resident',state:'pending',renderState:'waiting',segments:[]});
  p.tick(30000);p.second();assert.match(p.text('status'),/正在等张辰回复.*30 秒/);
  p.push({id:'waiting',text:'在吗',at:new Date(0).toISOString(),stage:'english',state:'complete',renderState:'preparing',segments:[]});assert.match(p.text('status'),/准备英文语音/);
  p.callbacks.onDisconnect({reason:'error'});assert.equal(p.text('spoken'),'Connection ended.');assert.match(p.text('subtitle'),/发言已保留/);
});
