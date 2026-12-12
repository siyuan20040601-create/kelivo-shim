import test from 'node:test';
import assert from 'node:assert/strict';
import {englishSegments,renderEnglish} from '../voice-english.js';
import {CaptionTimeline,CaptionPlayback} from '../web/voice-captions.js';

test('English-only spoken text is validated independently of Chinese subtitles',()=>{
  assert.deepEqual(englishSegments({segments:[{en:' I am here. ',zh:' 我在。 '}]}),[{en:'I am here.',zh:'我在。'}]);
  for(const segments of [[{en:'我在。',zh:'我在。'}],[{en:'',zh:'我在。'}],[],[{en:'Hello.',zh:''}]])assert.throws(()=>englishSegments(segments));
});
test('presentation renderer sends only dialogue to the private worker, not a resident prompt',async()=>{
  let request;
  const value=await renderEnglish({text:'我在听。',url:'http://isolated-renderer:3461',key:'private-render-key',fetcher:async(url,options)=>{request={url:String(url),options};return Response.json({segments:[{en:'I am listening.',zh:'我在听。'}]});}});
  assert.equal(request.url,'http://isolated-renderer:3461/render');assert.deepEqual(JSON.parse(request.options.body),{text:'我在听。'});assert.equal(value[0].en,'I am listening.');
  await assert.rejects(renderEnglish({text:'我在。',url:'http://isolated-renderer',fetcher:async()=>Response.json({segments:[{en:'我在。',zh:'我在。'}]})}),/Invalid bilingual/);
});
test('short caption cues use per-chunk character timings and fall back to a reading clock',()=>{
  const segments=[{en:'Hello.',zh:'你好。'},{en:'I am here.',zh:'我在。'}],t=new CaptionTimeline(segments);
  assert.equal(t.at(0),segments[0]);assert.equal(t.at(5000),segments[1]);
  const a={chars:[...'Hello. '],char_start_times_ms:[0,100,200,300,400,500,600],char_durations_ms:Array(7).fill(100)};
  const b={chars:[...'I am here.'],char_start_times_ms:[0,100,200,300,400,500,600,700,800,900],char_durations_ms:Array(10).fill(100)};
  t.addAlignment(a);t.addAlignment(b);assert.equal(t.at(650),segments[0]);assert.equal(t.at(750),segments[1]);
  const next=new CaptionTimeline([{en:'Next.',zh:'下一句。'}]);assert.equal(next.at(0).en,'Next.');
});

test('late captions begin at the first cue and every cue has time to be read',()=>{
  const segments=[{en:'Wait.',zh:'等等。'},{en:'I mean it.',zh:'我是认真的。'},{en:'Stay here.',zh:'留在这里。'}];
  const p=new CaptionPlayback(segments,1,10000);
  // The short audio has already returned to listening: no start callback.
  assert.equal(p.cue(10000),segments[0]);assert.equal(p.cue(12399),segments[0]);
  assert.equal(p.cue(12400),segments[1]);assert.equal(p.cue(14799),segments[1]);
  assert.equal(p.cue(14800),segments[2]);assert.equal(p.cue(100000),segments[2]);
});

test('chunk transitions and late alignment cannot rewind captions or flash through skipped cues',()=>{
  const segments=[{en:'One.',zh:'一。'},{en:'Two.',zh:'二。'},{en:'Three.',zh:'三。'}];
  const p=new CaptionPlayback(segments,1,0);p.start(0);
  assert.equal(p.cue(2400),segments[1]);p.start(2500);p.start(2600);
  assert.equal(p.cue(4799),segments[1]);assert.equal(p.cue(4800),segments[2]);
  const delayed=new CaptionPlayback(segments,1,0);delayed.start(0);
  assert.equal(delayed.cue(20000),segments[1]);assert.equal(delayed.cue(20001),segments[1]);
  assert.equal(delayed.cue(22400),segments[2]);
  p.interrupt();assert.equal(p.cue(30000),segments[2]);
});
