// A local, portrait rendering of the call. No screen-sharing permission,
// external images, transcript upload or re-generated speech is involved.
export function wrapText(ctx,text,width){
  const lines=[];let line='';
  for(const paragraph of String(text||'').split('\n')){
    for(const word of paragraph.match(/\S+\s*|\s+/gu)||[]){
      if(ctx.measureText(line+word).width<=width){line+=word;continue;}
      if(line.trim()){lines.push(line.trim());line='';}
      for(const char of word){if(line&&ctx.measureText(line+char).width>width){lines.push(line.trim());line='';}line+=char;}
    }
    lines.push(line.trim());line='';
  }
  return lines;
}
export function drawCallFrame(canvas,state={},elapsed=0){
  const c=canvas.getContext('2d'),w=canvas.width,h=canvas.height,s=w/390;
  if(!c)return;
  c.save();c.scale(s,s);const height=h/s;
  c.fillStyle='#faf8f6';c.fillRect(0,0,390,height);
  for(const [y,r,alpha] of [[-85,140,.12],[height+70,170,.12]]){
    const g=c.createRadialGradient(195,y,10,195,y,r);g.addColorStop(0,`rgba(120,117,108,${alpha})`);g.addColorStop(1,'rgba(120,117,108,0)');c.fillStyle=g;c.fillRect(0,0,390,height);
  }
  c.strokeStyle='#a29d96';c.lineWidth=1.4;c.lineCap='round';c.lineJoin='round';
  c.beginPath();c.moveTo(27,28);c.lineTo(20,36);c.lineTo(27,44);c.stroke();
  c.beginPath();c.arc(359,34,6,0,Math.PI*2);c.moveTo(364,39);c.lineTo(370,45);c.stroke();
  c.textAlign='center';c.fillStyle='#94908b';c.font='500 18px Georgia, "Songti SC", serif';c.fillText(state.name||'张辰',195,97);
  const level=Math.min(1,Math.max(0,Number(state.level)||0)),t=elapsed/1000;
  const cx=195,cy=height*.385,r=113*(1+level*.23);
  for(const [dx,dy,rr,color]of [[-10,2,1,'255,207,151'],[13,10,.85,'255,211,161'],[-3,-13,.8,'255,220,179']]){
    const x=cx+dx+Math.sin(t*.6+dx)*5,y=cy+dy+Math.cos(t*.45+dy)*5;
    const g=c.createRadialGradient(x,y,0,x,y,r*rr);g.addColorStop(0,`rgba(${color},.27)`);g.addColorStop(.5,`rgba(${color},.23)`);g.addColorStop(1,`rgba(${color},0)`);c.fillStyle=g;c.fillRect(x-r,y-r,r*2,r*2);
  }
  const bottom=height-75,seconds=Math.floor(elapsed/1000);
  const enFont='300 16px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif';
  const zhFont='300 14px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  c.font=enFont;const en=wrapText(c,state.en,344);
  c.font=zhFont;const zh=wrapText(c,state.zh,340);
  // Move tall caption pairs up so the last Chinese line clears the timer.
  let y=Math.min(height*.625+16,bottom-69-en.length*24.8-3-Math.max(0,zh.length-1)*23.1);
  c.fillStyle='#4b4945';c.font=enFont;
  for(const line of en){c.fillText(line,195,y);y+=24.8;}
  y+=3;c.fillStyle='#77716a';c.font=zhFont;
  for(const line of zh){c.fillText(line,195,y);y+=23.1;}
  c.fillStyle='#a19b94';c.font='300 11px -apple-system, sans-serif';c.fillText(`${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}`,195,bottom-54);
  c.strokeStyle='#8f8980';c.lineWidth=1.4;
  c.fillStyle=state.micMuted?'#dfd5c8':'#eae7e12d';c.beginPath();c.arc(109,bottom,20,0,Math.PI*2);c.fill();
  c.beginPath();c.roundRect(106,bottom-11,6,13,3);c.stroke();c.beginPath();c.arc(109,bottom-2,6,0,Math.PI);c.moveTo(109,bottom+4);c.lineTo(109,bottom+10);c.moveTo(105,bottom+10);c.lineTo(113,bottom+10);if(state.micMuted){c.moveTo(101,bottom-10);c.lineTo(117,bottom+10);}c.stroke();
  c.fillStyle='#b0806c';c.beginPath();c.arc(195,bottom,24,0,Math.PI*2);c.fill();c.strokeStyle='#fff6ec';
  c.beginPath();c.moveTo(185,bottom);c.quadraticCurveTo(195,bottom-9,205,bottom);c.lineTo(203,bottom+4);c.lineTo(199,bottom+2);c.lineTo(199,bottom-1);c.lineTo(191,bottom-1);c.lineTo(191,bottom+2);c.lineTo(187,bottom+4);c.closePath();c.stroke();
  c.strokeStyle='#8f8980';c.beginPath();c.moveTo(273,bottom-3);c.lineTo(277,bottom-3);c.lineTo(283,bottom-8);c.lineTo(283,bottom+8);c.lineTo(277,bottom+3);c.lineTo(273,bottom+3);c.closePath();c.stroke();
  c.beginPath();if(state.soundMuted){c.moveTo(287,bottom-4);c.lineTo(294,bottom+4);c.moveTo(294,bottom-4);c.lineTo(287,bottom+4);}else{c.arc(282,bottom,8,-.8,.8);c.moveTo(292,bottom-7);c.quadraticCurveTo(299,bottom,292,bottom+7);}c.stroke();
  c.fillStyle='#a79d91';c.font='300 10px -apple-system, sans-serif';c.fillText(String(state.status||'').slice(0,70),195,bottom+48);
  c.restore();
}

