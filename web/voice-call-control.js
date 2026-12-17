const words = text => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export class EndAfterPlayback {
  constructor() { this.reset(); }

  reset() {
    this.target = null;
    this.message = null;
    this.expected = '';
    this.responseText = '';
    this.listeningAt = null;
    this.audioStartedAt = null;
    this.lastAudio = null;
    this.missingAudioMs = 0;
    this.cancelled = false;
    this.acknowledged = false;
  }

  update(target, message) {
    if (message?.id !== this.message?.id) this.reset();
    this.message = message;
    this.expected = words(message?.segments.map(part => part.en).join(' ') || '');
    this.target = target && !target.cancelledAt ? target : null;
  }

  response(text) { this.responseText = words(text); }

  mode(mode, at) { this.listeningAt = mode === 'listening' ? at : null; }

  sample(at, audible) {
    if (!audible) return;
    this.audioStartedAt ??= at;
    // Exclude unusually long holes in the remote track from playback time.
    if (this.lastAudio !== null) this.missingAudioMs += Math.max(0, at - this.lastAudio - 500);
    this.lastAudio = at;
  }

  interrupted() { this.cancelled = true; }

  ready(at, alignment = []) {
    const target = this.target;
    const message = this.message;
    if (!target || this.acknowledged || this.cancelled || target.turnId !== message?.id
      || message.renderState !== 'ready' || !message.responseSentAt || !this.expected
      || this.responseText !== this.expected || this.listeningAt === null || this.lastAudio === null
      || at - this.listeningAt < 900 || at - this.lastAudio < 900) return null;

    // WebRTC listening mode can occur inside a pause in a single reply. Only
    // acknowledge a reply if its alignment includes the last spoken words.
    // Missing or mismatched timing leaves the call open for manual hangup.
    let alignedText = '';
    let duration = 0;
    for (const chunk of alignment) {
      const count = chunk.chars?.length;
      if (!count || chunk.char_start_times_ms?.length !== count || chunk.char_durations_ms?.length !== count) return null;
      const last = count - 1;
      const end = Number(chunk.char_start_times_ms[last]) + Number(chunk.char_durations_ms[last]);
      if (!Number.isFinite(end) || end <= 0) return null;
      alignedText += chunk.chars.join('');
      duration += end;
    }
    const audioMs = this.lastAudio - this.audioStartedAt - this.missingAudioMs;
    if (words(alignedText) !== this.expected || audioMs + 350 < duration) return null;
    this.acknowledged = true;
    return {requestId: target.id, turnId: target.turnId};
  }
}
