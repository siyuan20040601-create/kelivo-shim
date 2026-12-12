import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { guardSpeech } from './speech-guard.js';

// Speech is a transport. No formatting/language/persona instructions are added
// to the resident conversation. Read the current system context verbatim so a
// missing `system` field cannot silently replace an existing worldbook with ''.
export function createResidentVoiceAdapter({ upstream, key, stateFile, fetcher = fetch }) {
  return async ({ text, id }) => {
    if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw new Error('这句话没有听清，请再说一次。');
    const until = Date.now() + 120000;
    for (;;) {
      const r = await fetcher(new URL('/health', upstream), {signal:AbortSignal.timeout(10000)});
      if (!r.ok) throw new Error('暂时联系不上原来的聊天服务。');
      const h = await r.json();
      if (!h.ok || h.session?.phase === 'failed') throw new Error('原会话暂未就绪，请回到聊天窗口检查。');
      if (!h.busy && !h.queued) break;
      if (Date.now() >= until) throw new Error('上一条聊天还在处理，请稍后再说。');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (!state.sessionId || typeof state.context?.system !== 'string') throw new Error('无法确认当前会话，已停止提交。');
    const r = await fetcher(new URL('/v1/messages', upstream), {
      method:'POST',headers:{'Content-Type':'application/json','x-api-key':key,'idempotency-key':id},
      body:JSON.stringify({stream:false,system:state.context.system,messages:[{role:'user',content:text}]}),
      // An interruption stops playback, not the shared native model turn.
      signal:AbortSignal.timeout(600000),
    });
    if (!r.ok) throw new Error(r.status===409?'这句话已提交，请查看通话记录。':'回复暂未接通；这句话不会自动重发。');
    const j = await r.json();
    const raw = (j.content||[]).filter(b=>b.type==='text').map(b=>b.text||'').join('');
    if (!raw.trim()) throw new Error('这次没有收到文字回复，这句话不会自动重发。');
    return raw.slice(0,24000);
  };
}

export function spokenText(raw) {
  const clean = guardSpeech(raw).text.replace(/‖/g,'\n');
  const voice = [...clean.matchAll(/[\[【]语音[\]】]([\s\S]*?)[\[【][/／]语音[\]】]/g)].map(m=>m[1].trim()).filter(Boolean);
  const text = voice.length ? voice.join('\n') : clean;
  return text.replace(/[\[【](?:贴纸|表情包|回应)[:：][^\]】]*[\]】]/g,'')
    .replace(/[\[【]查岗[\]】]/g,'').replace(/<\/?(?:say|sub)>/gi,'')
    .replace(/\*\*([^*]+)\*\*/g,'$1').trim().slice(0,6000);
}

// The provider sends its full call history each time. Only the latest actual
// user utterance goes to the already persistent resident session.
export function speechTurn(transcript, conversationId) {
  if (!Array.isArray(transcript) || transcript.length > 1000) return null;
  const last = transcript.at(-1);
  if (last?.role !== 'user' || typeof last.content !== 'string' || !last.content.trim()) return null;
  const text = last.content.trim();
  if (text.length > 4000) throw new Error('这段话太长，请分成两段说。');
  const count = transcript.filter(m=>m.role==='user').length;
  const hash = createHash('sha256').update(text).digest('hex').slice(0,16);
  return {text,id:`speech-engine:${conversationId}:${count}:${hash}`};
}

export function engineSettings({ wsUrl, voice }) {
  if (!voice?.voiceId || !voice.modelId) throw new Error('原音色尚未配置好。');
  return {
    name:'Resident voice conversation',speechEngine:{wsUrl},language:'zh',
    asr:{provider:'scribe_realtime',userInputAudioFormat:'pcm_16000'},
    tts:{voiceId:voice.voiceId,modelId:voice.modelId,
      ...Object.fromEntries(['stability','speed'].filter(k=>voice[k]!==undefined).map(k=>[k,voice[k]])),
      ...(voice.similarity_boost!==undefined?{similarityBoost:voice.similarity_boost}:{}),
      textNormalisationType:'elevenlabs'},
    // Waiting for a slow resident/translation response is not user inactivity.
    // Keep the existing 30-minute call cap instead of ending after 3 minutes.
    turn:{turnEagerness:'patient',speculativeTurn:false,turnTimeout:120,silenceEndCallTimeout:-1},
    conversation:{maxDurationSeconds:1800,maxDurationWarningSeconds:null,
      clientEvents:['audio','interruption','user_transcript','tentative_user_transcript','agent_response','vad_score']},
    auth:{enableAuth:true},privacy:{recordVoice:false,retentionDays:1},
    callLimits:{agentConcurrencyLimit:1,dailyLimit:30,burstingEnabled:false},
    overrides:{firstMessage:false},cascadeTimeoutSeconds:15,
  };
}
