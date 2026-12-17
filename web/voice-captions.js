// Combine tiny translated fragments instead of imposing a long pause on each.
// The joined English is unchanged, so provider character offsets still match.
const wordCount=text=>(text.match(/[\w’'-]+/g)||[]).length;
export const captionWords=text=>text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const minCaptionMs=450;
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
    this.segments=segments;this.starts=[];this.fallback=[];this.aligned=new Map();this.offset=0;this.cursor=0;this.text='';this.words='';
    let time=0;
    for(const s of segments){this.starts.push(this.words.length);this.fallback.push(time);this.text+=s.en+' ';this.words+=captionWords(s.en);time+=Math.max(900,wordCount(s.en)/(3*speed)*1000+Math.min(240,(s.en.match(/[,.!?;:]/g)||[]).length*60));}
  }
  addAlignment(a){
    const chars=a?.chars,times=a?.char_start_times_ms;
    if(!Array.isArray(chars)||!chars.length||!Array.isArray(times)||times.length!==chars.length)return;
    if(chars.some(c=>typeof c!=='string')||times.some((t,i)=>!Number.isFinite(t)||t<0||(i>0&&t<times[i-1])))return;
    const chunk=chars.map(captionWords).join('');
    // Providers can normalize punctuation and whitespace in speech. Match the
    // letters/digits but keep the original timestamp of each matched character.
    if(!this.words.startsWith(chunk,this.cursor))return;
    const marks=chars.flatMap((char,i)=>Array(captionWords(char).length).fill(times[i]));
    const gap=times[0];
    const base=this.offset>0&&gap>=this.offset?0:this.offset;
    for(let index=0;index<this.starts.length;index++){
      const at=this.starts[index]-this.cursor;
      if(at>=0&&at<marks.length&&!this.aligned.has(index))this.aligned.set(index,base+marks[at]);
    }
    const last=chars.length-1,duration=a.char_durations_ms?.[last];
    this.offset=base+times[last]+(Number.isFinite(duration)&&duration>0?duration:0);
    this.cursor+=chunk.length;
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

// In sync, switching follows the audio. After a late packet or skipped browser
// frame, walk through the due pairs briefly so an entire translation is not lost.
export class CaptionPlayback {
  constructor(segments,speed=1,clock=new CaptionAudioClock()){
    this.timeline=new CaptionTimeline(groupCaptionSegments(segments),speed);
    this.clock=clock;
    this.index=0;
    this.shown=null;
    this.shownAt=0;
    this.stopped=false;
  }
  interrupt(){this.stopped=true;}
  addAlignment(value){this.timeline.addAlignment(value);}
  cue(now=this.clock.position){
    if(this.stopped||!this.clock.started)return this.shown;
    const target=this.timeline.indexAt(this.clock.position);
    if(!this.shown){
      this.shown=this.timeline.segments[0]||null;
      this.shownAt=now;
    }else if(target>this.index&&now-this.shownAt>=minCaptionMs){
      this.index++;
      this.shown=this.timeline.segments[this.index];
      this.shownAt=now;
    }
    return this.shown;
  }
}

