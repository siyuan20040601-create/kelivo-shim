import {randomUUID} from 'node:crypto';
import {englishSegments} from './voice-english.js';

const uuid=value=>typeof value==='string'&&/^[a-f0-9-]{36}$/i.test(value);
const fail=message=>{throw new Error(message);};
const view=i=>({id:i.id,state:i.state,note:i.note,created:i.created,expires:i.expires});
const defaultOpening={en:'Hey, I’m glad you picked up.',zh:'嘿，很高兴你接了电话。'};

function validateOpening(opening,names){
  if(!opening||typeof opening!=='object'||Array.isArray(opening)
    ||Object.keys(opening).some(key=>key!=='en'&&key!=='zh'))fail('请给一句英文开场白和它的中文字幕。');
  const {en,zh}=opening;
  if(typeof en!=='string'||typeof zh!=='string'||en.length>160||zh.length>100||/[<>\r\n]/.test(en+zh)){
    fail('开场白请保持简短，只填一句纯文字。');
  }
  try{return englishSegments([opening],{names})[0];}
  catch{fail('请给一句英文开场白和它的中文字幕。');}
}

// No user transcript, farewell keyword or model prose can trigger an action.
// Only authenticated MCP calls create invitations or arm a particular reply.
export function createCallControls({store,save,active,notifyInvite,publicUrl,name,captionNames=[],now=Date.now}){
  store.invitations??=[];
  if(!Array.isArray(store.invitations))throw new Error('Invalid call invitations');
  let inviting=false;
  const expire=()=>{
    let changed=false;
    for(const i of store.invitations)if(['ringing','sending'].includes(i.state)&&Date.parse(i.expires)<=now()){
      i.state='expired';changed=true;
    }
    if(changed)save();
  };
  const lookup=id=>{expire();return store.invitations.find(i=>i.id===id);};
  const pending=()=>{expire();return store.invitations.find(i=>['sending','ringing'].includes(i.state));};
  const status=()=>{
    const c=active(),m=c?.messages.at(-1),i=pending();
    return {active:c?{callId:c.id,turnId:m?.id||null,stage:m?.stage||null,
      canEnd:!!m&&m.state!=='uncertain',endPending:!!c.agentEnd&&!c.agentEnd.cancelledAt}:null,
      invitation:i?view(i):null};
  };
  return {
    status,
    invitation(id){if(!uuid(id))return null;const i=lookup(id);return i?view(i):null;},
    async invite({note,opening}={}){
      if(note!==undefined&&(typeof note!=='string'||[...note].length>160))fail('来电留言请保持在160字以内。');
      const line=opening===undefined?null:validateOpening(opening,captionNames);
      if(active())fail('已经在通话中，请继续当前通话。');
      const existing=pending();if(existing)return {sent:existing.state==='ringing',reused:true,...view(existing)};
      if(inviting)fail('正在发送邀请，请勿重复调用。');
      if(!notifyInvite||!publicUrl)fail('来电邀请尚未配置好。');
      const history=store.invitations;
      if(history.some(i=>now()-Date.parse(i.created)<60000))fail('刚刚已经邀请过，请等她选择，不要连续呼叫。');
      if(history.filter(i=>now()-Date.parse(i.created)<86400000).length>=10)fail('今天的来电邀请已达上限，请直接聊天。');
      const base=new URL('/call',publicUrl);if(base.protocol!=='https:')fail('来电页面需要HTTPS。');
      const i={id:randomUUID(),state:'sending',note:(note||'').trim(),opening:line,created:new Date(now()).toISOString(),expires:new Date(now()+5*60000).toISOString()};
      history.push(i);save();inviting=true;
      try{
        base.searchParams.set('invite',i.id);
        const result=await notifyInvite({id:i.id,name,note:i.note,url:base.href});
        if(!result?.ok)throw new Error('not-confirmed');
        i.state='ringing';i.notificationId=result.messageId||null;save();
        return {sent:true,...view(i)};
      }catch{
        // A network timeout may have delivered the card. Never retry blindly.
        i.state='delivery-uncertain';save();fail('Telegram未确认邀请送达，请勿重复发送或声称已经接通。');
      }finally{inviting=false;}
    },
    accept(id,callId){
      const i=lookup(id);if(i?.state!=='ringing')fail('这条来电邀请已失效，你可以直接拨回。');
      i.state='accepted';i.callId=callId;i.accepted=new Date(now()).toISOString();save();
    },
    canAccept(id){return lookup(id)?.state==='ringing';},
    openingFor(id){const i=lookup(id);return i?.state==='ringing'?(i.opening||defaultOpening):null;},
    decline(id){const i=lookup(id);if(!i)fail('找不到这条来电邀请。');
      if(i.state==='ringing'){i.state='declined';i.declined=new Date(now()).toISOString();save();}
      return view(i);
    },
    requestEnd({callId,turnId}={}){
      const c=active(),m=c?.messages.at(-1);
      if(!uuid(callId)||!c||c.id!==callId)fail('当前通话不匹配，请先查看call_status。');
      if(!turnId||!m||m.id!==turnId||m.state==='uncertain')fail('回复轮次已经变化，请先查看call_status。');
      if(c.agentEnd&&!c.agentEnd.cancelledAt&&c.agentEnd.turnId===turnId)return {armed:true,requestId:c.agentEnd.id};
      c.agentEnd={id:randomUUID(),turnId,requestedAt:new Date(now()).toISOString()};save();
      return {armed:true,requestId:c.agentEnd.id,message:'已安排在本轮最后一句语音播完后挂断。请正常说完告别，不要输出控制标记；如果她继续说话，挂断会取消。'};
    },
    cancelEnd(c,why){if(c?.agentEnd&&!c.agentEnd.cancelledAt){c.agentEnd.cancelledAt=new Date(now()).toISOString();c.agentEnd.cancelReason=why;save();}},
    acknowledge(c,{requestId,turnId,interrupted}={}){
      const e=c?.agentEnd,m=c?.messages.at(-1);
      if(!e||c.ended||e.cancelledAt||e.id!==requestId||e.turnId!==turnId||m?.id!==turnId)fail('挂断请求已失效。');
      if(interrupted===true){this.cancelEnd(c,'user-interrupted');return false;}
      if(m.state!=='complete'||m.renderState!=='ready'||!m.responseSentAt)fail('最后一句语音尚未发送。');
      e.playbackCompletedAt=new Date(now()).toISOString();save();return true;
    },
  };
}

const tools=[
  {name:'call_status',description:'查看现在是否正在和她通话、当前callId和turnId，以及待接来电。只在需要发起来电或主动挂断时查一次；不返回聊天内容，不要轮询。',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'invite_call',description:'你想和她说话时，可以自主发一张Telegram来电邀请。她接听后，你会先用原音色说你写的opening.en，网页同时显示opening.zh。请自己写一句贴合当下的英文开场白和中文翻译。note是可选的Telegram留言。邀请5分钟有效，发出并不代表接通。没人接就继续正常聊天，不要反复邀请。',
    inputSchema:{type:'object',properties:{
      note:{type:'string',maxLength:160},
      opening:{type:'object',description:'她接听后你说的第一句。',properties:{en:{type:'string',maxLength:160},zh:{type:'string',maxLength:100}},required:['en','zh'],additionalProperties:false},
    },additionalProperties:false}},
  {name:'end_call',description:'你明确决定结束本次通话时使用。先call_status取得准确callId和turnId，再调用；随后正常说完本轮告别。页面会等最后一句语音播完再挂断。她继续开口会取消挂断。不得仅凭转写里的晚安/再见或推测她睡着就调用；尤其她已指出转写有误时不要当作告别。',inputSchema:{type:'object',properties:{callId:{type:'string'},turnId:{type:'string'}},required:['callId','turnId'],additionalProperties:false}},
];

export async function callControlRpc(msg,control){
  if(!msg||typeof msg!=='object'||msg.id===undefined||msg.id===null)return null;
  const reply=result=>({jsonrpc:'2.0',id:msg.id,result});
  if(msg.method==='initialize')return reply({protocolVersion:msg.params?.protocolVersion||'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'calls',version:'1.0.0'}});
  if(msg.method==='ping')return reply({});
  if(msg.method==='tools/list')return reply({tools});
  if(msg.method!=='tools/call')return {jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'method not found'}};
  const tool=tools.find(t=>t.name===msg.params?.name);
  if(!tool)return {jsonrpc:'2.0',id:msg.id,error:{code:-32602,message:'unknown tool'}};
  try{
    const args=msg.params.arguments??{};
    if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(tool.inputSchema.properties,k)))fail('包含未知参数。');
    const result=tool.name==='call_status'?control.status():tool.name==='invite_call'?await control.invite(args):control.requestEnd(args);
    return reply({content:[{type:'text',text:JSON.stringify(result)}],isError:false});
  }catch(e){return reply({content:[{type:'text',text:e.message}],isError:true});}
}

export function telegramCallNotifier({botToken,chatId,fetcher=fetch}={}){
  if(!botToken||!chatId)return undefined;
  return async({name,note,url})=>{
    const response=await fetcher(`https://api.telegram.org/bot${botToken}/sendMessage`,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({chat_id:chatId,text:`☎️ ${name}来电${note?'\n'+note:''}\n\n5分钟内有效，点开后选择接听或暂不接听。`,link_preview_options:{is_disabled:true},
        reply_markup:{inline_keyboard:[[{text:'接听／查看来电',url}]]}}),signal:AbortSignal.timeout(15000)});
    const result=await response.json();return {ok:response.ok&&result.ok===true,messageId:result.result?.message_id};
  };
}
