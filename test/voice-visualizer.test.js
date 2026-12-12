import test from 'node:test';
import assert from 'node:assert/strict';
import {VoiceMotion,pcm16Level} from '../web/voice-visualizer.js';

test('output PCM volume responds to real samples and rejects malformed buffers',()=>{
  const samples=Buffer.alloc(2400);for(let i=0;i<1200;i++)samples.writeInt16LE(Math.round(Math.sin(i*.1)*12000),i*2);
  const loud=pcm16Level(samples.toString('base64'));assert.ok(loud>.2&&loud<.3);
  assert.equal(pcm16Level(Buffer.alloc(2400).toString('base64')),0);assert.equal(pcm16Level('%%%'),0);assert.equal(pcm16Level(null),0);
});
test('orb grows with louder audio, settles on silence and resets on hangup',()=>{
  const m=new VoiceMotion();assert.equal(m.sample(0,0),0);
  for(let i=1;i<30;i++)m.sample(.04,i*16);const quiet=m.level;
  for(let i=30;i<60;i++)m.sample(.15,i*16);const loud=m.level;assert.ok(loud>quiet+.2);
  for(let i=60;i<200;i++)m.sample(0,i*16);assert.ok(m.level<.005);
  m.sample(1,4000);m.reset();assert.equal(m.level,0);assert.equal(m.sample(NaN,5000),0);
});
