import fs from 'node:fs';
import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { createVoiceService } from '../../voice-service.js';
import { createResidentVoiceAdapter, engineSettings } from '../../voice-bridge.js';
import { currentVoice } from '../../call-service.js';
import { renderEnglish } from '../../voice-english.js';
import {telegramCallNotifier} from '../../call-control.js';

const config=JSON.parse(fs.readFileSync(process.env.CALL_CONFIG||'/run/call-config.json','utf8'));
if(!config.engineId||!config.residentStateFile||!config.wsUrl||!config.translationUrl||!config.translationKey)throw new Error('Speech engine English renderer not configured');
const client=new ElevenLabsClient({apiKey:config.elevenlabsKey});
const engine=await client.speechEngine.get(config.engineId);
const residentReply=createResidentVoiceAdapter({upstream:config.upstream,key:config.shimKey,stateFile:config.residentStateFile});
const {server,callbacks}=createVoiceService({key:config.shimKey,name:config.name,captionNames:config.captionNames||[],file:process.env.CALL_HISTORY_FILE||'/data/voice-calls.json',residentReply,
  controlKey:config.callControlKey,publicUrl:config.callPublicUrl,notifyInvite:telegramCallNotifier(config.telegram),
  renderReply:args=>renderEnglish({...args,url:config.translationUrl,key:config.translationKey}),
  async createToken({firstMessage=false}={}){
    const voice=await currentVoice({upstream:config.upstream,key:config.shimKey});
    const settings=engineSettings({wsUrl:config.wsUrl,voice});
    await client.speechEngine.update(config.engineId,{tts:settings.tts,turn:settings.turn,cascadeTimeoutSeconds:settings.cascadeTimeoutSeconds,overrides:{...settings.overrides,firstMessage}});
    const token=await client.conversationalAi.conversations.getWebrtcToken({agentId:config.engineId});
    return {...token,speed:voice.speed||1};
  },
});
const attachment=engine.attach(server,'/call/speech/ws',callbacks);
server.listen(Number(process.env.PORT||3460),'0.0.0.0',()=>console.log('Speech engine voice service ready'));
process.on('SIGTERM',async()=>{await attachment.close();server.close(()=>process.exit(0));});

