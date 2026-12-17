// Combine tiny translated fragments instead of imposing a long pause on each.
// The joined English is unchanged, so provider character offsets still match.
const wordCount=text=>(text.match(/[\w’'-]+/g)||[]).length;
export function groupCaptionSegments(segments){
  const cues=[];
  for(const segment of segments){const last=cues.at(-1);
    if(last&&wordCount(last.en)<5&&last.en.length+segment.en.length+1<=96&&last.zh.length+segment.zh.length<=40){last.en+=' '+segment.en;last.zh+=segment.zh;}
    else cues.push({...segment});
  }
  return cues;
}

// Short bilingual cues, using provider character timings when available.
export class CaptionTimeline {
  constructor(segments,speed=1){
    this.segments=segments;this.starts=[];this.fallback=[];this.aligned=new Map();this.offset=0;this.cursor=0;this.text='';
    let time=0;
    for(const s of segments){this.starts.push(this.text.length);this.fallback.push(time);this.text+=s.en+' ';time+=Math.max(900,wordCount(s.en)/(3*speed)*1000+Math.min(240,(s.en.match(/[,.!?;:]/g)||[]).length*60));}
  }
  addAlignment(a){
    if(!Array.isArray(a?.chars)||!a.chars.length||!Array.isArray(a.char_start_times_ms))return;
    const chunk=a.chars.join('');
    let start=this.cursor;
    // Alignment packets sometimes omit whitespace between chunks. Do not
    // apply timings from a mismatched chunk to an unrelated sentence.
    if(!this.text.startsWith(chunk,start)){
      while(this.text[start]===' ')start++;
      if(!this.text.startsWith(chunk,start))return;
    }
    for(let index=0;index<this.starts.length;index++){
      const at=this.starts[index]-start;if(at>=0&&at<a.chars.length&&!this.aligned.has(index))this.aligned.set(index,this.offset+Number(a.char_start_times_ms[at]||0));
    }
    const n=a.chars.length-1;this.offset+=Number(a.char_start_times_ms[n]||0)+Number(a.char_durations_ms?.[n]||0);this.cursor=start+a.chars.length;
  }
  indexAt(elapsed){
    let index=0,correction=0;
    for(let i=1;i<this.segments.length;i++){
      const aligned=this.aligned.get(i);
      if((aligned??this.fallback[i]+correction)>elapsed)break;
      if(aligned!==undefined)correction=aligned-this.fallback[i];
      index=i;
    }
    return index;
  }
  at(elapsed){return this.segments[this.indexAt(elapsed)]||null;}
}

// Count samples from the received WebRTC track. A wall clock or a provider
// message can advance while the iPhone has no audio to play.
export class CaptionAudioClock {
  constructor(){this.started=false;this.position=0;this.quiet=0;}

  sample(duration,audible){
    if(!Number.isFinite(duration)||duration<=0||(!this.started&&!audible))return;
    this.started=true;
    if(audible){
      // Include short speech pauses, but do not count a long silent stall as
      // progress through the words when the remote track resumes.
      this.position+=duration+Math.min(this.quiet,300);
      this.quiet=0;
    }else{
      this.quiet+=duration;
    }
  }
}

// Keep the last visible cue through pauses. When metadata arrives late, select
// the cue at the current audio position without replaying the old ones.
export class CaptionPlayback {
  constructor(segments,speed=1,clock=new CaptionAudioClock()){
    this.timeline=new CaptionTimeline(groupCaptionSegments(segments),speed);
    this.clock=clock;
    this.index=0;
    this.shown=null;
    this.stopped=false;
  }
  interrupt(){this.stopped=true;}
  addAlignment(value){this.timeline.addAlignment(value);}
  cue(){
    if(this.stopped||!this.clock.started)return this.shown;
    if(this.shown&&this.clock.quiet>0)return this.shown;
    const target=this.timeline.indexAt(this.clock.position);
    this.index=Math.max(this.index,target);
    this.shown=this.timeline.segments[this.index]||null;
    return this.shown;
  }
}

