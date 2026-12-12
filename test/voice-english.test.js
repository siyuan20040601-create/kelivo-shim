import test from 'node:test';
import assert from 'node:assert/strict';
import {englishSegments,renderEnglish} from '../voice-english.js';
import {CaptionTimeline} from '../web/voice-captions.js';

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
