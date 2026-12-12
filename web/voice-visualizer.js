// Output audio only. No microphone samples, recordings or network requests.
export function pcm16Level(base64){
  if(typeof base64!=='string'||base64.length>65536)return 0;
  try{const bytes=atob(base64);let total=0,count=0;
    for(let i=0;i+1<bytes.length;i+=4){let sample=bytes.charCodeAt(i)|(bytes.charCodeAt(i+1)<<8);if(sample&0x8000)sample-=65536;total+=(sample/32768)**2;count++;}
    return count?Math.sqrt(total/count):0;
  }catch{return 0;}
}
export class VoiceMotion{
  constructor(){this.reset();}
  reset(){this.level=0;this.at=null;}
  sample(raw,at){
    const value=Number.isFinite(raw)?Math.max(0,Math.min(1,raw)):0;
    const target=Math.min(1,Math.max(0,(value-.003)*7))**.65;
    const dt=this.at===null?16:Math.min(100,Math.max(0,at-this.at));this.at=at;
    this.level+=(target-this.level)*(1-Math.exp(-dt/(target>this.level?65:240)));
    if(this.level<.001)this.level=0;return this.level;
  }
}
