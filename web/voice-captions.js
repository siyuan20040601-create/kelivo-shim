// Short bilingual cues, using provider character timings when available.
// WebRTC does not expose an exact audio-chunk playback callback; the fallback
// reading clock is an estimate, anchored to the SDK's speaking transition.
export class CaptionTimeline {
  constructor(segments,speed=1){
    this.segments=segments;this.starts=[];this.fallback=[];this.aligned=new Map();this.offset=0;this.cursor=0;this.text='';
    let time=0;
    for(const s of segments){this.starts.push(this.text.length);this.fallback.push(time);this.text+=s.en+' ';time+=Math.max(1000,(s.en.match(/[\w’'-]+/g)||[]).length/(2.5*speed)*1000+200);}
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
    this.timeline=new CaptionTimeline(segments,speed);this.index=0;
    this.shownAt=receivedAt;this.startedAt=null;this.fallbackAt=receivedAt+1000;this.stopped=false;
  }
  start(at){if(this.startedAt===null&&!this.stopped)this.startedAt=Math.max(at,this.shownAt);}
  interrupt(){this.stopped=true;}
  addAlignment(value){this.timeline.addAlignment(value);}
  cue(at){
    const current=this.timeline.segments[this.index];
    const words=(current.en.match(/[\w’'-]+/g)||[]).length;
    const han=(current.zh.match(/\p{Script=Han}/gu)||[]).length;
    const dwell=Math.max(2400,words*230,han*90+500);
    if(!this.stopped&&at-this.shownAt>=dwell&&
      this.timeline.indexAt(at-(this.startedAt??this.fallbackAt))>this.index){
      this.index++;this.shownAt=at;
    }
    return this.timeline.segments[this.index]||null;
  }
}
