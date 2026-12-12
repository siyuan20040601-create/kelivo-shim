# Voice calls

## Speech Engine implementation

The current implementation uses the official ElevenLabs Speech Engine and
browser SDK, with WebRTC microphone input, automatic turn detection, visible
speech transcripts, the existing voice ID, and spoken responses. The primary
interface is speaking, with microphone pause, speaker mute and hangup. The
public `/call/preview` page renders the interface without microphone access,
provider tokens or model requests. `/call` requires the existing chat key.

Build `deploy/voice/Dockerfile`, which pins SDK dependencies in the separate
`deploy/voice/package-lock.json`; the resident Claude CLI dependencies are not
changed. The config includes the existing `shimKey`, `elevenlabsKey`, `upstream`,
`name`, plus `wsUrl` (the public authenticated `/call/speech/ws` URL), `engineId`,
and `residentStateFile` (the existing state.json mounted **read-only**). Mount
the containing session directory read-only, because atomic state updates replace
the file inode. Never copy private state into an image or the public repository.
Private call records use a separate `/data/voice-calls.json` file.

Run `node deploy/voice/configure.js` once with the private config writable to
create/update a private Speech Engine. Then mount the config read-only and run
`node deploy/voice/server.js`. Proxy `/call` and `/call/*` without stripping the
prefix. ElevenLabs authenticates its upstream WebSocket using the official
SDK's JWT verification; never disable authentication. Browser conversation tokens
require owner login, same-origin POST and CSRF, and are rate limited. An upstream
conversation ID must also match a token issued by this service before it can
reach the resident model. API keys never reach the browser.

Keep `Referrer-Policy: same-origin` on the native login form. `no-referrer`
makes navigate-mode POST requests send `Origin: null`, which correctly fails
the same-origin guard and prevents legitimate browser login. Do not fix that
by allowing null or missing origins. Same-origin retains local form origins
while withholding referrers from other sites.

`voice-bridge.js` submits only the user's latest actual speech transcript. It
copies the current resident `context.system` verbatim and never adds formatting,
language, personality, test or memory instructions. The provider's full history
is not replayed into the persistent model. No model is contacted on page load,
login, token creation or connection alone. The existing resident process is
neither replaced nor cancelled by interruption or hangup. Completed replies are
retained even when playback is interrupted; uncertain turns never auto-resubmit.

Speech uses the natural reply, preferring existing `[语音]` blocks when present,
then renders English dialogue and matching short Chinese captions through a
separate private translation worker. The resident conversation receives no
translation instructions and retains its original reply and language. Only
validated English reaches Speech Engine TTS. A rendering failure retains the
original reply and shows a status message; it never falls back to Chinese audio.
The original voice configuration is read before each call; provider-supported
voice ID, model, speed, stability and similarity fields follow it. The original
chat voice configuration itself is never updated.

Set the same private `captionNames` glossary in the voice config and the
translation worker config: an array of `{en, zh, aliases?}` entries. The worker
uses the English/Chinese mapping as translation guidance, and the voice service
deterministically restores configured romanized aliases in Chinese subtitles.
Only the subtitle is normalized; English speech and the resident's original
reply are preserved. Unknown names are not guessed or globally rewritten.
The same glossary can preserve preferred expressions: for example,
`{en:"Mwah",zh:"mua",aliases:["啵","mua"]}` keeps `mua` in Chinese
subtitles rather than translating it to a different written interjection.

Provider retries can abort an older playback signal while the resident turn
continues. Recovery jobs are serialized: a repeated transcript reuses the
completed resident reply and only re-renders its presentation if needed. It
never re-submits the user's utterance to the resident. Uncertain native turns
still cannot automatically retry. Private call records retain phase timestamps,
response submission time, classified end reasons and delivery errors; raw
provider errors are never logged. The page distinguishes model waiting from
English preparation and shows elapsed waiting time.

Silence-based automatic hangup is disabled so the existing three-minute silence
timer cannot terminate a slow reply; the original 30-minute call cap, owner
authentication and concurrency limits remain. Provider cascade timeouts are
separate and still require live termination metadata to diagnose an individual
disconnect. Page hiding/unloading continues to end a call and is now recorded
as a distinct client reason.

Microphone audio is handled by ElevenLabs. Provider audio recording is disabled,
with call transcript retention set to one day; the original resident history and
local call text are governed separately. Calls end when the page is hidden.
This is browser voice chat, not a native Telegram call. Test on the actual phone;
desktop component tests do not establish microphone permission or audio quality.

## Isolated English presentation

Run `deploy/voice/translation.mjs` in a separate container using the already
pinned Claude CLI image, with no persona, original HOME or session-history
mounts. Override the image's entrypoint to run this script directly. A private
read-only `/run/translation-config.json` supplies `key`, `oauthToken`, `cli`
and optional `model` (default `haiku`). Expose its port 3461 only on the private
container network. Set `PORT=3461` explicitly when reusing a core image whose
default environment may set another port. The main voice config adds `translationUrl` and
`translationKey`; these never reach the browser.

The worker has a fresh temporary working directory and HOME, no tools, an
empty strict MCP config, no settings sources, and `--no-session-persistence`.
It sees only the current spoken reply as translation data. Its translation
instructions never enter the resident session, which is not resumed, forked
or reset. This adds a separate translation request using the existing account.
Interrupting speech can cancel this worker while preserving the completed
resident reply. The worker must fail closed on invalid bilingual output.

The interface follows the supplied call reference: generous space, a soft
amber orb, small English/Chinese sentence cues, timer and three icon controls.
Live speech transcription is in the records panel rather than a card over the
call screen. Authenticated `/call/api/live/:id/events` pushes prepared captions
before submitting text for audio; `/call/api/live/:id` is the polling fallback.
Sequence numbers reject stale polling responses. The first cue is shown as soon
as it arrives, including after a short audio reply has already ended. Tiny
fragments are joined into bounded bilingual sense groups without changing the
English sent for speech. Output audio anchors the clock, provider alignment is
preferred, and a small caption lead replaces the accumulating 2.4-second hold.
A brief anti-flash guard remains; the last cue stays until the next prepared
reply or hangup. Audio chunk/listening transitions never rewind the clock.
WebRTC has no exact chunk-playback callback, so alignment plus output capture
improves synchronization but the reading-clock fallback is still estimated.

The centre orb follows smoothed output volume, including a PCM fallback; it
does not depend on the SDK's occasionally lagging speaking/listening flag.
The pinned SDK worklet is served at `/call/raw-audio-processor.js` and passed
via `workletPaths`, so the analyser loads under `script-src 'self'` without
allowing blob/data scripts. Captured output samples are analysed only in memory,
never recorded, stored or sent anywhere. Muting/hangup settles the orb and
reduced-motion preferences are respected. The original colour palette is kept.

`node --test test/voice-engine.test.js` checks owner token gating, preserving the
current system exactly, no added instructions/history replay, idempotency, token
conversation binding, interruption/hangup behavior, and uncertain recovery.

## Retired typed-call prototype

**Status: paused after a shared-conversation regression.** The previous adapter
prepended English dialogue and subtitle-tag instructions to real user turns.
Those instructions continued to influence ordinary Telegram replies despite
being described as turn-local. The adapter and authenticated turn endpoint now
refuse production inference without writing a message or calling the model.
Keep the deployed sidecar stopped and its reverse-proxy route in maintenance.
Existing chat/session/history files must not be cleared or edited to remove
the incident. Any corrective message to the live conversation requires the
owner's explicit approval. A future speech renderer must keep presentation
formatting and translation outside the resident conversation; it must also
preserve the current system context. Unit tests with mocked replies below
validate components, not cross-channel behavior in a persistent model session.

The following describes the paused prototype, not a currently available service.

`/call` is an optional, separate web service. The user types, the existing
resident Claude conversation answers, and the existing ElevenLabs voice reads
the English dialogue. Each `<say>English</say><sub>中文</sub>` pair is displayed
with the corresponding audio. A separate microphone button can record a short
utterance (at most 60 seconds / 5 MiB), transcribe through ElevenLabs Scribe,
and place the result in the editable composer. The user checks and sends it;
transcription alone never submits a model turn. Audio begins after
the model's text turn finishes; sentences are then generated and played in order.

The UI includes a soft amber audio-reactive orb, a timer, microphone, keyboard, hangup,
mute, interrupt, replay, and authenticated call history. Browser autoplay
restrictions are handled by activating AudioContext on the connect tap and
showing an explicit resume button if required.

## Deployment

Build with `docker build -f deploy/call/Dockerfile -t voice-call .`. Mount a
private data directory at `/data` and a read-only root-owned config file at
`/run/call-config.json`; set `CALL_CONFIG=/run/call-config.json`. The config is:

```json
{"upstream":"http://existing-chat:8080","shimKey":"EXISTING_SHIM_KEY","elevenlabsKey":"EXISTING_ELEVENLABS_KEY","name":"Display name"}
```

These are deployment secrets, never repository files. Do not put them in image
layers, browser assets, query parameters, shell history, or logs. Join the same
private container network as the chat service. Expose port 3460 only to the
existing reverse proxy and route `/call` and `/call/*` to it **without stripping
the prefix**. Preserve Host and Origin; TLS is required for the secure cookie.
The login uses the existing shim key, with same-origin POST checks, rate limiting,
HttpOnly Secure SameSite=Strict cookies, and a per-session CSRF token.

Microphone access is requested only when the user taps it. Choose a recording
format supported by the current browser (including MP4 for Safari). Stop tracks
on hangup, cancel, page hide, recording errors, or the duration/size limit.
Raw audio is transient and is sent only to the existing speech provider for
transcription. A rate-limited, authenticated same-origin endpoint performs it;
provider keys stay on the server. A recording never becomes a chat message
without the user's Send action. This version is tap-to-record, not continuous
hands-free listening. `CALL_STT_MODEL` optionally overrides `scribe_v2`.

The service fetches `/voice` privately at the start of each spoken reply, so
runtime voice ID, model, speed, and voice settings follow the existing bot.
It sends user turns to `/v1/messages`, with idempotency and no model/system
override. Text remains in the resident conversation and in `/data/calls.json`.
The shared conversation keeps its existing tools and memory. No bot/model
restart, new conversation, or persona update is needed to deploy this service.

Opening the page, connecting, and viewing history make no model requests.
Only sending text submits a real turn. Hanging up/interrupting cancels additional
TTS, never the resident model process. A reply already in progress is still
recorded. An interrupted service restart marks unfinished entries uncertain
and never automatically resubmits them. Voice generation failures retain the
reply text and show a visible error. Audio stays in bounded temporary memory,
is not written to the transcript file, and is not regenerated by viewing history.

This is a web call interface, not a PSTN or Telegram voice call. Keep the page
in the foreground for the first version; lock-screen/background playback varies
by mobile browser. TTS uses the user's existing provider quota.

## Validation

`node --test test/call-service.test.js` covers authentication/CSRF, transcript
privacy and persistence, request idempotency, hangup during inference, text
fallback on TTS failure, protocol filtering, and exact reuse of the voice recipe.
After deploy check authenticated connection/audio, mobile keyboard and playback,
interrupt/hangup/replay, and the private call history. A page screenshot alone
does not verify production inference or audio.
