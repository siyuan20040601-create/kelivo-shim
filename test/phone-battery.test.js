import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHmac,randomUUID} from 'node:crypto';
import express from 'express';
import {PhoneBatteryStore,mountPhoneBattery} from '../phone-battery.js';
import {WhereStore} from '../where-store.js';
import {whereRpc} from '../where-mcp.js';
import {createWhereTelegram} from '../where-telegram.js';
function temp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'battery-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;}
test('battery keeps only the latest sample, uses server time, preserves 0 and marks stale samples',t=>{
 const dir=temp(t);let now=Date.parse('2026-12-14T01:40:00Z');const store=new PhoneBatteryStore({file:path.join(dir,'battery/latest.json'),now:()=>now});
 assert.equal(store.read(),null);store.write({battery_percent:75});now+=60000;store.write({battery_percent:0});
 assert.equal(store.read().battery_percent,0);assert.equal(store.read().age_minutes,0);assert.equal(fs.statSync(store.file).mode&0o777,0o600);
 now+=31*60e3;assert.equal(store.read().is_stale,true);assert.equal(store.read().age_minutes,31);
 for(const battery_percent of [-1,101,NaN,'75',null])assert.throws(()=>store.write({battery_percent}));
 assert.throws(()=>store.write({battery_percent:75,latitude:0}));fs.writeFileSync(store.file,'broken');assert.throws(()=>store.read());
});
test('battery reports never evict location cards; model gets the latest percentage/time and no upload credential',t=>{
 const dir=temp(t),places=new WhereStore({file:path.join(dir,'places.json')}),battery=new PhoneBatteryStore({file:path.join(dir,'battery.json')});
 places.save(randomUUID(),{nickname:'one'});places.save(randomUUID(),{nickname:'two'});const original=fs.readFileSync(places.file,'utf8');
 for(let n=1;n<5;n++)battery.write({battery_percent:n*10});assert.equal(fs.readFileSync(places.file,'utf8'),original);
 const request={id:1,method:'tools/call',params:{name:'where_is_anan',arguments:{}}};
 const result=JSON.parse(whereRpc(request,{store:places,readBattery:()=>battery.read()}).result.content[0].text);
 assert.equal(result.phone_battery.battery_percent,40);assert.ok(result.phone_battery.reported_at);assert.equal(result.records.length,2);
 const bad=JSON.parse(whereRpc(request,{store:places,readBattery:()=>{throw new Error('private')}}).result.content[0].text);assert.ok(bad.battery_error);assert.equal(bad.records.length,2);assert.ok(!JSON.stringify(bad).includes('private'));
});
test('upload is write-only, private setup requires current signed owner identity, and public page contains no secret',async t=>{
 const dir=temp(t),key='only-write-'+randomUUID(),bot='123:test-bot';let clock=Date.now();const store=new PhoneBatteryStore({file:path.join(dir,'battery.json'),now:()=>clock});
 const app=express();app.use(express.json());const logs=[];mountPhoneBattery(app,{store,token:key,botToken:bot,ownerId:123,publicUrl:'https://private.example/where-app',now:()=>clock,log:(...x)=>logs.push(x)});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>new Promise(r=>server.close(r)));const base='http://127.0.0.1:'+server.address().port;
 const upload=(body,token=key)=>fetch(base+'/phone-battery',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body)});
 assert.equal((await upload({battery_percent:75},'wrong')).status,401);assert.equal((await upload({battery_percent:'75'})).status,400);
 assert.equal((await upload({battery_percent:75})).status,200);assert.equal(store.read().battery_percent,75);assert.equal((await fetch(base+'/phone-battery',{headers:{authorization:'Bearer '+key}})).status,405);
 const sign=(id,date=Math.floor(clock/1000))=>{const p=new URLSearchParams({user:JSON.stringify({id}),auth_date:String(date)});p.set('hash',createHmac('sha256',createHmac('sha256','WebAppData').update(bot).digest()).update([...p.entries()].map(([k,v])=>k+'='+v).sort().join('\n')).digest('hex'));return p.toString()};
 const config=initData=>fetch(base+'/battery-setup/api/config',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({initData})});
 assert.equal((await config('forged')).status,401);assert.equal((await config(sign(999))).status,403);assert.equal((await config(sign(123,1))).status,401);
 const owned=await(await config(sign(123))).json();assert.equal(owned.write_token,key);assert.equal(owned.write_url,'https://private.example/phone-battery');
 const html=await(await fetch(base+'/battery-setup')).text();assert.ok(!html.includes(key));assert.ok(!JSON.stringify(logs).includes(key));assert.ok(!JSON.stringify(logs).includes('75'));
 for(let i=0;i<29;i++)assert.equal((await upload({battery_percent:70})).status,200);assert.equal((await upload({battery_percent:70})).status,429);
 clock+=61000;assert.equal((await upload({battery_percent:80})).status,200);
});
test('TG /battery is owner-only and never submits a model turn',async t=>{
 const dir=temp(t),calls=[],store=new PhoneBatteryStore({file:path.join(dir,'battery.json')});store.write({battery_percent:75});
 const bot=createWhereTelegram({ownerId:123,store:new WhereStore({file:path.join(dir,'places.json')}),readBattery:()=>store.read(),batterySetupUrl:'https://private.example/battery-setup',api:async(method,payload)=>{calls.push({method,payload});return{ok:true,result:{message_id:calls.length}}}});
 assert.equal(await bot.message({from:{id:999},chat:{id:999,type:'private'},text:'/battery'}),true);assert.equal(calls.length,0);
 await bot.message({from:{id:123},chat:{id:123,type:'private'},text:'/battery'});assert.match(calls[0].payload.text,/75%/);assert.match(calls[0].payload.text,/同步时间/);assert.ok(calls[0].payload.reply_markup.inline_keyboard[0][0].web_app);
});
