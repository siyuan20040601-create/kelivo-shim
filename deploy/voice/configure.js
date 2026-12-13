// Run once with the private config mounted read-write; never log its contents.
import fs from 'node:fs';
import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { engineSettings } from '../../voice-bridge.js';
import { currentVoice } from '../../call-service.js';
const file=process.env.CALL_CONFIG||'/run/call-config.json',config=JSON.parse(fs.readFileSync(file,'utf8'));
const client=new ElevenLabsClient({apiKey:config.elevenlabsKey});
const voice=await currentVoice({upstream:config.upstream,key:config.shimKey});
const settings=engineSettings({wsUrl:config.wsUrl,voice});
const resource=config.engineId?await client.speechEngine.update(config.engineId,settings):await client.speechEngine.create(settings);
config.engineId=resource.engineId;
fs.writeFileSync(file,JSON.stringify(config,null,2),{mode:0o600});
console.log('Private speech engine configured; original voice selected; no model request made');
