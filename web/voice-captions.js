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
// WebRTC does not expose an exact audio-chunk playback callback; the fallback
// reading clock is an estimate, anchored to the SDK's speaking transition.
export class CaptionTimeline {
  constructor(segments,speed=1){
    this.segments=segments;this.starts=[];this.fallback=[];this.aligned=new Map();this.offset=0;this.cursor=0;this.text='';
    let time=0;
    for(const s of segments){this.starts.push(this.text.length);this.fallback.push(time);this.text+=s.en+' ';time+=Math.max(900,wordCount(s.en)/(3*speed)*1000+Math.min(240,(s.en.match(/[,.!?;:]/g)||[]).length*60));}
  }
  addAlignment(a){
    if(!Array.isArray(a?.chars)||!a.chars.length||!Array.isArray(a.char_start_times_ms))return;
    const chunk=a.chars.join(''),found=this.text.indexOf(chunk,this.cursor),start=found<0?this.cursor:found;
    for(let index=0;index<this.starts.length;index++){
      const at=this.starts[index]-start;if(at>=0&&at<a.chars.length&&!this.aligned.has(index))this.aligned.set(index,this.offset+Number(a.char_start_times_ms[at]||0));
    }
    const n=a.chars.length-1;this.offset+=Number(a.char_start_times_ms[n]||0)+Number(a.char_durations_ms?.[n]||0);this.cursor=start+a.chars.length;
  }
  indexAt(elapsed){let index=0;for(let i=1;i<this.segments.length;i++){if((this.aligned.get(i)??this.fallback[i])>elapsed)break;index=i;}return index;}
  at(elapsed){return this.segments[this.indexAt(elapsed)]||null;}
}

// Caption delivery and audio mode changes may arrive in either order. Never
// skip the first cue when metadata is late, rewind on an audio chunk, or clear
// a cue just because the SDK has returned to listening between chunks.
export class CaptionPlayback {
  constructor(segments,speed=1,receivedAt=0){
    this.timeline=new CaptionTimeline(groupCaptionSegments(segments),speed);this.index=0;
    this.shownAt=receivedAt;this.startedAt=null;this.fallbackAt=receivedAt+350;this.stopped=false;this.hasAudioStart=false;this.silenceAt=null;this.pausedMs=0;
  }
  start(at){if(this.startedAt===null&&!this.stopped)this.startedAt=Math.max(at,this.shownAt);}
  audioStart(at){if(!this.hasAudioStart&&!this.stopped){this.startedAt=at;this.hasAudioStart=true;}}
  audioSample(at,active){
    if(this.stopped)return;
    if(active){
      this.audioStart(at);
      if(this.silenceAt!==null){this.pausedMs+=Math.max(0,at-this.silenceAt-300);this.silenceAt=null;}
    }else if(this.hasAudioStart&&this.silenceAt===null)this.silenceAt=at;
  }
  interrupt(){this.stopped=true;}
  addAlignment(value){this.timeline.addAlignment(value);}
  cue(at){
    const current=this.timeline.segments[this.index];
    if(!current)return null;
    // No predictive lead. In fallback mode, long output silences stop the
    // estimated clock instead of displaying words that have not been heard.
    // Provider timings already include pauses, so do not adjust those twice.
    const pause=this.timeline.aligned.size>1?0:this.pausedMs+(this.silenceAt===null?0:Math.max(0,at-this.silenceAt-300));
    const target=this.timeline.indexAt(at-(this.startedAt??this.fallbackAt)-pause);
    // Audio timing takes precedence over the estimated reading-time guard.
    // Replaying overdue cues one by one adds another delay after every cue,
    // especially when alignment or a browser animation frame arrives late.
    if(!this.stopped&&target>this.index&&this.timeline.aligned.has(target)){
      this.index=target;this.shownAt=at;
      return this.timeline.segments[this.index];
    }
    const words=wordCount(current.en);
    const han=(current.zh.match(/\p{Script=Han}/gu)||[]).length;
    // A brief anti-flash guard, not an extra per-cue reading delay. Meaningful
    // grouped captions follow audio boundaries without accumulating lag.
    const dwell=this.hasAudioStart?120:Math.min(1600,Math.max(900,words*130,han*60));
    if(!this.stopped&&at-this.shownAt>=dwell&&
      target>this.index){
      this.index=this.hasAudioStart?target:this.index+1;this.shownAt=at;
    }
    return this.timeline.segments[this.index]||null;
  }
}
