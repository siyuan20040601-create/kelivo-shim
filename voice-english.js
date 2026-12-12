// Presentation-only English rendering. Never call the resident conversation
// with translation, subtitle or output-format instructions.
export function englishSegments(value) {
  const input=Array.isArray(value)?value:value?.segments;
  if(!Array.isArray(input)||!input.length||input.length>48)throw new Error('Invalid English presentation');
  return input.map(item=>{
    const en=typeof item.en==='string'?item.en.trim():'',zh=typeof item.zh==='string'?item.zh.trim():'';
    if(!en||!zh||en.length>220||zh.length>100||/\p{Script=Han}/u.test(en)||!/[A-Za-z]/.test(en)||/<\/?(?:say|sub)>/.test(en+zh))throw new Error('Invalid bilingual caption');
    return {en,zh};
  });
}

export async function renderEnglish({text,url,key,signal,fetcher=fetch}) {
  const r=await fetcher(new URL('/render',url),{method:'POST',headers:{'Content-Type':'application/json','x-render-key':key},
    body:JSON.stringify({text}),signal:AbortSignal.any([...(signal?[signal]:[]),AbortSignal.timeout(90000)])});
  if(!r.ok)throw new Error('英文语音暂未生成，原回复已保留在记录中。');
  return englishSegments(await r.json());
}
