import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {CaptionPlayback} from '../web/voice-captions.js';

// Exercise the real page callbacks with reordered SDK/HTTP events. No provider,
// resident model, microphone or private history is used by this fixture.
async function page(){
  let clock=0,frame,callbacks,stream,sequence=1;const elements=new Map();
  const element=id=>{if(!elements.has(id))elements.set(id,{textContent:'',hidden:false,disabled:false,setAttribute(){},classList:{remove(){},toggle(){}},style:{setProperty(){}}});return elements.get(id);};
  const conversation={endSession:async()=>{},getOutputVolume:()=>0,setVolume(){},setMicMuted(){}};
  const context={CaptionPlayback,console,Response,URL,Map,Promise,EventSource:class{constructor(){stream=this;this.readyState=1;}close(){this.readyState=2;}},
    Conversation:{startSession:async options=>{callbacks=options;options.onConnect();return conversation;}},
    document:{getElementById:element,body:element('body'),documentElement:element('root'),addEventListener(){}},
    location:{pathname:'/call',reload(){}},window:{addEventListener(){}},performance:{now:()=>clock},
    navigator:{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}]})}},
    requestAnimationFrame:callback=>{frame=callback;},setInterval:()=>1,setTimeout:()=>1,clearTimeout(){},
    fetch:async url=>Response.json(url.endsWith('/state')?{csrf:'test-csrf',name:'张辰',calls:[]}:url.endsWith('/connect')?{token:'test-token',callId:'00000000-0000-0000-0000-000000000000'}:{revision:'empty',sequence:1,message:null}),
  };
  const source=fs.readFileSync(new URL('../web/voice-app.js',import.meta.url),'utf8').replace(/^import .*;\n/gm,'');
  vm.runInNewContext(source,context);await element('connect').onclick();await Promise.resolve();
  return {callbacks,text:id=>element(id).textContent,tick:at=>{clock=at;frame();},
    push:(message,order=++sequence)=>stream.onmessage({data:JSON.stringify({sequence:order,revision:`${message.id}:${message.renderState}`,speed:1,message})})};
}
const segments=[{en:'Yes.',zh:'嗯。'},{en:'I am here.',zh:'我在这里。'}];

test('page shows captions immediately, holds them through listening/chunk changes and late ASR',async()=>{
  const p=await page();p.push({id:'reply-1',text:'你在吗',state:'pending',renderState:'waiting',segments:[]});
  p.callbacks.onModeChange({mode:'speaking'});p.tick(400);p.callbacks.onModeChange({mode:'listening'});
  p.tick(500);p.push({id:'reply-1',text:'你在吗',state:'complete',renderState:'ready',segments});
  assert.equal(p.text('spoken'),'Yes.');assert.equal(p.text('subtitle'),'嗯。');
  p.callbacks.onMessage({role:'user',message:'你在吗'});assert.equal(p.text('spoken'),'Yes.');
  p.tick(2899);assert.equal(p.text('spoken'),'Yes.');p.tick(2900);assert.equal(p.text('spoken'),'I am here.');
  p.callbacks.onModeChange({mode:'speaking'});p.callbacks.onModeChange({mode:'listening'});
  p.tick(20000);assert.equal(p.text('spoken'),'I am here.');
  p.push({id:'reply-2',text:'再说一句',state:'pending',renderState:'waiting',segments:[]});
  p.tick(25000);assert.equal(p.text('spoken'),'I am here.');
  // An older polling response must not replace the streamed response.
  p.push({id:'stale',text:'old',state:'complete',renderState:'ready',segments:[{en:'Old.',zh:'旧。'}]},1);
  assert.equal(p.text('spoken'),'I am here.');
  p.push({id:'reply-2',text:'再说一句',state:'complete',renderState:'ready',segments:[{en:'Still here.',zh:'还在。'}]});
  assert.equal(p.text('spoken'),'Still here.');
});

test('metadata arriving after a short reply still displays every cue without a flash',async()=>{
  const p=await page();p.callbacks.onModeChange({mode:'speaking'});p.tick(200);p.callbacks.onModeChange({mode:'listening'});
  p.tick(6000);p.push({id:'late',text:'在吗',state:'complete',renderState:'ready',segments});
  assert.equal(p.text('spoken'),'Yes.');p.tick(8399);assert.equal(p.text('spoken'),'Yes.');
  p.tick(8400);assert.equal(p.text('spoken'),'I am here.');p.tick(20000);assert.equal(p.text('subtitle'),'我在这里。');
});
