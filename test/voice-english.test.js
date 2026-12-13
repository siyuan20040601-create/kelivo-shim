import test from 'node:test';
import assert from 'node:assert/strict';
import {englishSegments,renderEnglish,subtitleNames} from '../voice-english.js';
import {CaptionTimeline,CaptionPlayback,groupCaptionSegments} from '../web/voice-captions.js';

test('English-only spoken text is validated independently of Chinese subtitles',()=>{
  assert.deepEqual(englishSegments({segments:[{en:' I am here. ',zh:' 我在。 '}]}),[{en:'I am here.',zh:'我在。'}]);
  for(const segments of [[{en:'我在。',zh:'我在。'}],[{en:'',zh:'我在。'}],[],[{en:'Hello.',zh:''}]])assert.throws(()=>englishSegments(segments));
});
test('configured proper names are Chinese in subtitles while spoken English stays unchanged',()=>{
  const names=[{zh:'安安',en:"An'an",aliases:['An’an','An An','AnAn','An-an']},{en:'Mwah',zh:'mua',aliases:['啵','mua']}];
  for(const alias of ["An'an",'An’an','An An','AnAn','an-an']){
    const input={en:"Mwah. Sleep well, An'an.",zh:'啵。睡吧，'+alias+'。'};
    assert.deepEqual(englishSegments([input],{names}),[{en:input.en,zh:'mua。睡吧，安安。'}]);
    assert.equal(input.zh,'啵。睡吧，'+alias+'。');
  }
  assert.equal(subtitleNames('Banana 和 AnAn 都在。',names),'Banana 和 安安 都在。');
  assert.equal(subtitleNames('A+B', [{zh:'甲乙',en:'A+B'}]),'甲乙');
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

test('tiny fragments are grouped without changing the spoken English or original segment data',()=>{
  const raw=[{en:"But An'an,",zh:'但是安安，'},{en:"I'm being serious.",zh:'我是认真的。'},{en:'Stay with me for a moment.',zh:'陪我待一会。'}];
  const saved=JSON.stringify(raw),cues=groupCaptionSegments(raw);
  assert.equal(cues[0].en,"But An'an, I'm being serious.");assert.equal(cues[0].zh,'但是安安，我是认真的。');
  assert.equal(cues.map(s=>s.en).join(' '),raw.map(s=>s.en).join(' '));assert.equal(JSON.stringify(raw),saved);assert.equal(cues.length,2);
});

const readable=[{en:'The first line stays readable.',zh:'第一句看得清楚。'},{en:'Then this line follows naturally.',zh:'然后自然到下一句。'},{en:'I am still right here.',zh:'我还在这里。'}];
test('late captions begin at the first grouped cue and keep the final cue',()=>{
  const segments=readable;
  const p=new CaptionPlayback(segments,1,10000);
  // The short audio has already returned to listening: no start callback.
  assert.deepEqual(p.cue(10000),segments[0]);assert.deepEqual(p.cue(11950),segments[0]);
  assert.deepEqual(p.cue(12300),segments[1]);assert.deepEqual(p.cue(13000),segments[1]);
  assert.deepEqual(p.cue(14100),segments[2]);assert.deepEqual(p.cue(100000),segments[2]);
});

test('chunk transitions and late alignment cannot rewind captions or flash through skipped cues',()=>{
  const segments=readable;
  const p=new CaptionPlayback(segments,1,0);p.start(0);
  assert.deepEqual(p.cue(2000),segments[1]);p.start(2100);p.start(2200);
  assert.deepEqual(p.cue(3000),segments[1]);assert.deepEqual(p.cue(4000),segments[2]);
  const delayed=new CaptionPlayback(segments,1,0);delayed.start(0);
  assert.deepEqual(delayed.cue(20000),segments[1]);assert.deepEqual(delayed.cue(20001),segments[1]);
  assert.deepEqual(delayed.cue(21000),segments[2]);
  p.interrupt();assert.deepEqual(p.cue(30000),segments[2]);
});

test('real audio boundaries advance cues without a cumulative 2.4 second delay',()=>{
  const p=new CaptionPlayback(readable,1,0);p.start(0);p.audioStart(200);
  const first=[...readable[0].en+' '],span=1700/first.length;
  p.addAlignment({chars:first,char_start_times_ms:first.map((_,i)=>i*span),char_durations_ms:first.map(()=>span)});
  p.addAlignment({chars:[...readable[1].en],char_start_times_ms:[...readable[1].en].map((_,i)=>i*40)});
  assert.deepEqual(p.cue(1700),readable[0]);assert.deepEqual(p.cue(1899),readable[0]);assert.deepEqual(p.cue(1901),readable[1]);
  p.audioStart(2000);assert.equal(p.startedAt,200);
});

test('provider timing wins over reading dwell for closely spaced spoken cues',()=>{
  const p=new CaptionPlayback(readable,1,0);p.audioStart(0);
  for(const s of readable){const chars=[...s.en+' '],step=500/chars.length;p.addAlignment({chars,char_start_times_ms:chars.map((_,i)=>i*step),char_durations_ms:chars.map(()=>step)});}
  assert.equal(p.cue(501).en,readable[1].en);
  assert.equal(p.cue(1001).en,readable[2].en);
});
test('late timing catches up to current audio without replaying overdue cues',()=>{
  const p=new CaptionPlayback(readable,1,0);p.audioStart(0);
  const chars=[...readable.map(s=>s.en).join(' ')];p.addAlignment({chars,char_start_times_ms:chars.map((_,i)=>i*10),char_durations_ms:chars.map(()=>10)});
  assert.equal(p.cue(4000).en,readable[2].en);
  p.audioStart(5000);assert.equal(p.startedAt,0);
});
test('a delayed animation frame follows the audio clock without a caption backlog',()=>{
  const p=new CaptionPlayback(readable,1,0);p.audioStart(0);
  assert.equal(p.cue(20000).en,readable[2].en);
  assert.equal(p.cue(20016).en,readable[2].en);
});
test('a long output silence freezes estimated captions until audio resumes',()=>{
  const p=new CaptionPlayback(readable,1,0);p.audioSample(0,true);p.audioSample(1000,false);
  assert.equal(p.cue(4000).en,readable[0].en);
  p.audioSample(5000,true);assert.equal(p.cue(5000).en,readable[0].en);
  assert.equal(p.cue(6000).en,readable[1].en);
});
test('Chinese name correction is limited to confirmed full-name variants',()=>{
  const result=englishSegments([{en:'Names.',zh:'张晨和张思远，早晨去远方。'}]);
  assert.equal(result[0].zh,'张辰和张思源，早晨去远方。');
});
test('English conversion retries one transient failure using the same reply and deadline',async()=>{
  const requests=[];
  const result=await renderEnglish({text:'原回复。',url:'http://renderer',fetcher:async(_url,options)=>{
    requests.push(options);return requests.length===1?Response.json({error:'english_unavailable'},{status:502}):Response.json({segments:[{en:'Original reply.',zh:'原回复。'}]});
  }});
  assert.equal(result[0].en,'Original reply.');assert.equal(requests.length,2);
  assert.equal(requests[0].body,requests[1].body);assert.equal(requests[0].signal,requests[1].signal);
});
test('invalid English output gets one repair attempt, but authentication failures do not retry',async()=>{
  let count=0;
  const result=await renderEnglish({text:'在。',url:'http://renderer',fetcher:async()=>Response.json({segments:[{en:++count===1?'中文':'Here.',zh:'在。'}]})});
  assert.equal(count,2);assert.equal(result[0].en,'Here.');
  count=0;await assert.rejects(renderEnglish({text:'在。',url:'http://renderer',fetcher:async()=>{count++;return new Response('',{status:401});}}));assert.equal(count,1);
});
test('cancelled conversion never starts another request',async()=>{
  const abort=new AbortController();let count=0;
  await assert.rejects(renderEnglish({text:'在。',url:'http://renderer',signal:abort.signal,fetcher:async()=>{count++;abort.abort();return new Response('',{status:502});}}));
  assert.equal(count,1);
});
