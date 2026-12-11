import fs from 'node:fs';
import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { createVoiceService } from '../../voice-service.js';
import { createResidentVoiceAdapter, engineSettings } from '../../voice-bridge.js';
import { currentVoice } from '../../call-service.js';

const config=JSON.parse(fs.readFileSync(process.env.CALL_CONFIG||'/run/call-config.json','utf8'));
if(!config.engineId||!config.residentStateFile||!config.wsUrl)throw new Error('Speech engine not configured');
const client=new ElevenLabsClient({apiKey:config.elevenlabsKey});
const engine=await client.speechEngine.get(config.engineId);
const residentReply=createResidentVoiceAdapter({upstream:config.upstream,key:config.shimKey,stateFile:config.residentStateFile});
const {server,callbacks}=createVoiceService({key:config.shimKey,name:config.name,file:process.env.CALL_HISTORY_FILE||'/data/voice-calls.json',residentReply,
  async createToken(){
    const voice=await currentVoice({upstream:config.upstream,key:config.shimKey});
    await client.speechEngine.update(config.engineId,{tts:engineSettings({wsUrl:config.wsUrl,voice}).tts});
    return client.conversationalAi.conversations.getWebrtcToken({agentId:config.engineId});
  },
});
const attachment=engine.attach(server,'/call/speech/ws',callbacks);
server.listen(Number(process.env.PORT||3460),'0.0.0.0',()=>console.log('Speech engine voice service ready'));
process.on('SIGTERM',async()=>{await attachment.close();server.close(()=>process.exit(0));});
