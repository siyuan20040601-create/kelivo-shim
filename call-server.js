import fs from 'node:fs';
import { createCallServer } from './call-service.js';
// The deployment supplies the existing secrets in a root-owned, read-only file.
// None of these values is returned to the web page or written to a URL.
let config = {};
if (process.env.CALL_CONFIG) config = JSON.parse(fs.readFileSync(process.env.CALL_CONFIG,'utf8'));
const server = createCallServer({key:config.shimKey || process.env.SHIM_KEY,
  upstream:config.upstream || process.env.CALL_UPSTREAM || 'http://chat:8080',
  apiKey:config.elevenlabsKey || process.env.ELEVENLABS_API_KEY,
  sttModel:config.sttModel || process.env.CALL_STT_MODEL || 'scribe_v2',
  name:config.name || process.env.AI_NAME || '对话',
  file:process.env.CALL_HISTORY_FILE || '/data/calls.json'});
server.listen(Number(process.env.PORT || 3460),'0.0.0.0',()=>console.log('Voice call service ready'));
