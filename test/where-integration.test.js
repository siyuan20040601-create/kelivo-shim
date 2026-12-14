// Real TG polling/message/callback routes + the very same fake resident process.
// Neither Telegram nor a live Claude account is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
const root = path.resolve(import.meta.dirname, '..');
const pause = () => new Promise(r => setTimeout(r, 20));
async function until(fn) { for (let i=0;i<150;i++) { const v=await fn(); if(v) return v; await pause(); } throw new Error('timed out'); }
test('original bot writes only on confirmation; same resident reads saved card through configured MCP; ordinary chat and other tools remain intact', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'where-wire-'));
  const eventsFile = path.join(dir, 'updates.json'), callsFile = path.join(dir, 'calls.jsonl'), inputsFile = path.join(dir, 'inputs.jsonl');
  fs.writeFileSync(eventsFile, '[]');
  fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { memory: { type: 'http', url: 'http://memory.test/mcp' } } }));
  const preload = path.join(dir, 'mock-tg.mjs');
  fs.writeFileSync(preload, `import fs from 'node:fs';
    const original=globalThis.fetch; let mid=100;
    globalThis.fetch=async(url,opts={})=>{
      const u=new URL(String(url)); if(u.hostname!=='api.telegram.org')return original(url,opts);
      const method=u.pathname.split('/').at(-1);
      if(method==='getUpdates'){await new Promise(r=>setTimeout(r,20));const all=JSON.parse(fs.readFileSync(process.env.TEST_EVENTS));return Response.json({ok:true,result:all.filter(e=>e.update_id>=Number(u.searchParams.get('offset')||0))});}
      const payload=typeof opts.body==='string'?JSON.parse(opts.body):{};
      fs.appendFileSync(process.env.TEST_CALLS,JSON.stringify({method,payload,mid:++mid})+'\\n');
      return Response.json({ok:true,result:{message_id:mid}});
    };`);
  const cli = path.join(dir, 'fake-where-claude.mjs');
  fs.writeFileSync(cli, `#!/usr/bin/env node
    import fs from 'node:fs';import readline from 'node:readline';
    const out=x=>console.log(JSON.stringify(x));
    for await(const line of readline.createInterface({input:process.stdin})){
      const input=JSON.parse(line).message.content;fs.appendFileSync(process.env.TEST_INPUTS,JSON.stringify({input,pid:process.pid})+'\\n');
      const text=typeof input==='string'?input:input.map(b=>b.text||'').join('');let say='普通聊天收到';
      if(text.includes('WHERE_READ')){
        const args=process.argv;const cfg=JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config')+1]));
        if(!cfg.mcpServers.memory||!args[args.indexOf('--allowedTools')+1].includes('mcp__where__where_is_anan'))throw new Error('original config/permission lost');
        const m=cfg.mcpServers.where;const r=await fetch(m.url,{method:'POST',headers:{...m.headers,'content-type':'application/json'},body:JSON.stringify({id:1,method:'tools/call',params:{name:'where_is_anan',arguments:{}}})});
        say=(await r.json()).result.content[0].text;
      }
      out({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:say}}});
      out({type:'result',subtype:'success',usage:{output_tokens:4}});
    }`, { mode: 0o700 });
  const probe = net.createServer(); await new Promise(r => probe.listen(0,'127.0.0.1',r)); const port = probe.address().port; await new Promise(r => probe.close(r));
  const base='http://127.0.0.1:'+port;
  const p=spawn(process.execPath,[path.join(root,'server.js')],{cwd:dir,env:{...process.env,PORT:String(port),SHIM_KEY:'test-key',
    CLAUDE_BIN:cli,TG_BOT_TOKEN:'123:test-only-token',TG_CHAT_ID:'123',OWNER_TELEGRAM_USER_ID:'123',BATTERY_WRITE_TOKEN:'battery-test-write-token-12345678901234567890',BATTERY_FILE:path.join(dir,'battery.json'),WHERE_ENABLED:'1',WHERE_FILE:path.join(dir,'where.json'),WHERE_TIMEZONE:'Asia/Ho_Chi_Minh',
    STICKER_APP_URL:'',NOTE_APP_URL:'',WHERE_APP_URL:'https://example.test/where-app',MCP_CONFIG:'.mcp.json',SHIM_SESSION_DIR:'',STICKER_TOOLS:'0',
    STICKER_REGISTRY:path.join(dir,'stickers.json'),STICKER_DIR:path.join(dir,'stickers'),COMPACT_HOOK:'0',TIME_STAMP:'0',BARK_KEY:'',STATUS_WRITE_TOKEN:'',
    TEST_EVENTS:eventsFile,TEST_CALLS:callsFile,TEST_INPUTS:inputsFile,NODE_OPTIONS:'--import='+preload},stdio:['ignore','pipe','pipe']});
  let logs='';p.stdout.on('data',b=>logs+=b);p.stderr.on('data',b=>logs+=b);
  t.after(async()=>{if(p.exitCode===null){const done=new Promise(r=>p.once('exit',r));p.kill();await done;}fs.rmSync(dir,{recursive:true,force:true});});
  await until(async()=>{try{return (await fetch(base+'/health')).ok;}catch{if(p.exitCode!==null)throw new Error(logs);return false;}});
  let update=0;const events=[];
  const push = message => {events.push({update_id:++update,...message});fs.writeFileSync(eventsFile,JSON.stringify(events));};
  const msg = (text,extra={})=>({message:{message_id:update+1,from:{id:123},chat:{id:123,type:'private'},text,...extra}});
  const calls=()=>fs.existsSync(callsFile)?fs.readFileSync(callsFile,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
  const payload = value => typeof value==='string'?JSON.parse(value):value;
  push(msg('/where'));const preview=await until(()=>calls().find(c=>c.method==='sendMessage'&&payload(c.payload.reply_markup)?.inline_keyboard));
  const kb=payload(preview.payload.reply_markup).inline_keyboard.flat();
  const cb=(action,from=123)=>({callback_query:{id:'q'+update,from:{id:from},data:kb.find(b=>b.callback_data?.endsWith(':'+action)).callback_data,message:{message_id:preview.mid,chat:{id:123,type:'private'}}}});
  assert.equal(fs.existsSync(inputsFile),false);assert.equal(fs.existsSync(path.join(dir,'where.json')),false);
  push(cb('nickname'));const prompt=await until(()=>calls().find(c=>c.method==='sendMessage'&&payload(c.payload.reply_markup)?.force_reply));
  push(msg('假数据：窗边',{reply_to_message:{message_id:prompt.mid}}));
  await until(()=>calls().some(c=>c.method==='editMessageText'&&c.payload.text.includes('假数据：窗边')));
  push(cb('send'));await until(()=>fs.existsSync(path.join(dir,'where.json')));
  assert.equal(fs.existsSync(inputsFile),false,'report does not invoke or alter model conversation');
  const beforeCards=fs.readFileSync(path.join(dir,'where.json'),'utf8');
  const battery=await fetch(base+'/phone-battery',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer battery-test-write-token-12345678901234567890'},body:JSON.stringify({battery_percent:75})});
  assert.equal(battery.status,200);assert.equal(fs.existsSync(inputsFile),false,'battery sync never invokes model');assert.equal(fs.readFileSync(path.join(dir,'where.json'),'utf8'),beforeCards);

  push(msg('普通聊天'));await until(()=>calls().some(c=>c.payload.text==='普通聊天收到'));
  push(msg('WHERE_READ'));await until(()=>calls().some(c=>c.payload.text?.includes('reported_at')&&c.payload.text?.includes('假数据：窗边')));
  assert.ok(calls().some(c=>c.payload.text?.includes('phone_battery')&&c.payload.text?.includes('75')), 'same resident reads latest battery');
  const inputs=fs.readFileSync(inputsFile,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(inputs.length,2);assert.equal(inputs[0].pid,inputs[1].pid,'same resident process');
  const before=calls().length;push(msg('/where_recent',{from:{id:999},chat:{id:999,type:'private'}}));
  await pause();await pause();assert.equal(calls().length,before,'other account gets no card');
  const debug=await(await fetch(base+'/debug')).json();assert.deepEqual(debug.where,{on:true});assert.ok(!JSON.stringify(debug).includes('窗边'));
  assert.ok(!logs.includes('假数据：窗边'));assert.ok(!logs.includes('123:test-only-token'));
});
