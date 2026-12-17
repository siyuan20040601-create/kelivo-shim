import test from 'node:test';
import assert from 'node:assert/strict';
import {englishSegments,renderEnglish,subtitleNames} from '../voice-english.js';
import {CaptionTimeline,CaptionAudioClock,CaptionPlayback,groupCaptionSegments} from '../web/voice-captions.js';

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
function alignment(text,duration) {
  const chars=[...text];
  const step=duration/chars.length;
  return {chars,char_start_times_ms:chars.map((_,i)=>i*step),char_durations_ms:chars.map(()=>step)};
}

test('prepared subtitles wait for audible remote audio, regardless of silence or elapsed wall time',()=>{
  const clock=new CaptionAudioClock();
  const playback=new CaptionPlayback(readable,1,clock);
  playback.addAlignment(alignment(readable[0].en+' ',1500));
  playback.addAlignment(alignment(readable[1].en+' ',1500));
  clock.sample(8000,false);
  assert.equal(playback.cue(),null);
  clock.sample(50,true);
  assert.equal(playback.cue().en,readable[0].en);
  assert.equal(playback.cue().en,readable[0].en);
});

test('the next cue stays hidden while the remote track is silent, even when its timing arrived early',()=>{
  const clock=new CaptionAudioClock();
  const playback=new CaptionPlayback(readable,1,clock);
  playback.addAlignment(alignment(readable[0].en+' ',1500));
  playback.addAlignment(alignment(readable[1].en+' ',1500));
  clock.sample(950,true);
  assert.equal(playback.cue().en,readable[0].en);
  clock.sample(1700,false);
  assert.equal(playback.cue().en,readable[0].en);
  clock.sample(30,true);
  assert.equal(playback.cue().en,readable[0].en);
  clock.sample(230,true);
  assert.equal(playback.cue().en,readable[1].en);
  playback.interrupt();
  clock.sample(9000,true);
  assert.equal(playback.cue().en,readable[1].en);
});

test('without provider timing, long silences do not advance the estimated reading position',()=>{
  const clock=new CaptionAudioClock();
  const playback=new CaptionPlayback(readable,1,clock);
  clock.sample(800,true);
  assert.equal(playback.cue().en,readable[0].en);
  clock.sample(5000,false);
  assert.equal(playback.cue().en,readable[0].en);
  clock.sample(200,true);
  assert.equal(playback.cue().en,readable[0].en);
  clock.sample(600,true);
  assert.equal(playback.cue().en,readable[1].en);
});

test('late subtitle data briefly shows every bilingual cue in order instead of skipping lines',()=>{
  const clock=new CaptionAudioClock();
  clock.sample(2500,true);
  const playback=new CaptionPlayback(readable,1,clock);
  for(const line of readable)playback.addAlignment(alignment(line.en+' ',1200));
  assert.deepEqual(playback.cue(3000),readable[0]);
  assert.deepEqual(playback.cue(3300),readable[0]);
  assert.deepEqual(playback.cue(3450),readable[1]);
  assert.deepEqual(playback.cue(3900),readable[2]);
});

test('unrelated alignment does not assign a timestamp to the next sentence',()=>{
  const timeline=new CaptionTimeline(readable);
  timeline.addAlignment(alignment(readable[0].en+' ',1000));
  timeline.addAlignment(alignment('Different response.',100));
  assert.equal(timeline.aligned.has(1),false);
  assert.equal(timeline.at(1300),readable[0]);
});
test('partial alignment keeps the next estimated cue relative to the last timed cue',()=>{
  const timeline=new CaptionTimeline(readable);
  timeline.addAlignment(alignment(readable[0].en+' ',3500));
  timeline.addAlignment(alignment('Then ',330));
  assert.equal(timeline.at(3700),readable[1]);
  assert.equal(timeline.at(4900),readable[1]);
  assert.equal(timeline.at(5800),readable[2]);
});
test('punctuation changes and cumulative timing do not shift the boundary of a later subtitle',()=>{
  const lines=[{en:'Take your time.',zh:'慢慢来。'},{en:'I’m still right here.',zh:'我还在这里。'}];
  const timeline=new CaptionTimeline(lines);
  timeline.addAlignment(alignment('Take your time. ',1200));
  const next=alignment("I'm still right here.",1500);
  next.char_start_times_ms=next.char_start_times_ms.map(time=>time+1400);
  timeline.addAlignment(next);
  assert.equal(timeline.at(1399),lines[0]);
  assert.equal(timeline.at(1400),lines[1]);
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

