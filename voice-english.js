// Presentation-only English rendering. Never call the resident conversation
// with translation, subtitle or output-format instructions.
export function subtitleNames(text,names=[]) {
  let result=text;
  const defaults=[{zh:'张辰',aliases:['张晨']},{zh:'张思源',aliases:['张思远','张思原']}];
  for(const name of [...(Array.isArray(names)?names:[]).slice(0,20),...defaults]){
    if(typeof name?.zh!=='string'||!name.zh||name.zh.length>40)continue;
    const aliases=[name.en,...(Array.isArray(name.aliases)?name.aliases:[])].filter(s=>typeof s==='string'&&s&&s.length<=60);
    if(!aliases.length)continue;
    const pattern=aliases.map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|');
    result=result.replace(new RegExp(`(?<![A-Za-z])(?:${pattern})(?![A-Za-z])`,'giu'),()=>name.zh);
  }
  return result;
}
export function englishSegments(value,{names=[]}={}) {
  const input=Array.isArray(value)?value:value?.segments;
  if(!Array.isArray(input)||!input.length||input.length>48)throw new Error('Invalid English presentation');
  return input.map(item=>{
    const en=typeof item.en==='string'?item.en.trim():'',zh=typeof item.zh==='string'?item.zh.trim():'';
    if(!en||!zh||en.length>220||zh.length>100||/\p{Script=Han}/u.test(en)||!/[A-Za-z]/.test(en)||/<\/?(?:say|sub)>/.test(en+zh))throw new Error('Invalid bilingual caption');
    const subtitle=subtitleNames(zh,names);if(subtitle.length>100)throw new Error('Invalid bilingual caption');
    return {en,zh:subtitle};
  });
}

export async function renderEnglish({text,url,key,signal,fetcher=fetch}) {
  const r=await fetcher(new URL('/render',url),{method:'POST',headers:{'Content-Type':'application/json','x-render-key':key},
    body:JSON.stringify({text}),signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(90000)])});
  if(!r.ok)throw new Error('英文语音暂未生成，原回复已保留在记录中。');
  return englishSegments(await r.json());
}
