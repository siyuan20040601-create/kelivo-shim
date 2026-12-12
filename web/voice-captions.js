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
  at(elapsed){let index=0;for(let i=1;i<this.segments.length;i++){if((this.aligned.get(i)??this.fallback[i])>elapsed)break;index=i;}return this.segments[index]||null;}
}
