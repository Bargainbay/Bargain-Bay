// The pure parts of live two-way voice. NO imports: the browser (components/
// live-call.js) and the server (lib/assistant/http.js) both use this, and the
// tests drive it without a microphone.
//
//  - createVad      decides when somebody starts and stops talking, and when
//                   they are talking OVER the assistant (barge-in)
//  - downsample / encodeWav   what the phone sends: 16 kHz mono PCM in a WAV,
//                   which Scribe reads and which needs no MediaRecorder (iOS
//                   Safari's mime types differ from Chrome's)
//  - createChunker  cuts a streamed reply into speakable sentences, so the
//                   first one is on its way to the speaker while the model is
//                   still writing the second

// ---------------------------------------------------------------- VAD

const DEFAULT_VAD = {
  // Louder than this is "maybe speech". Raised automatically in a noisy van
  // (floor * 3) and while the assistant's own voice is coming out of the speaker.
  baseThreshold: 0.02,
  floorMin: 0.004,
  // Speech must hold this long before it counts, so a door slam or a cough
  // does not open a turn...
  startMs: 120,
  // ...and much longer when the assistant is talking, because that is where
  // echo and a passing sneeze would otherwise cut it off mid-sentence.
  bargeSustainMs: 320,
  // Quiet this long after speech = they have finished.
  endSilenceMs: 700,
  // Shorter than this is a click, not a turn.
  minSpeechMs: 220,
  maxUtteranceMs: 45000,
  // How much of the speaker's own output level we assume leaks back into the mic.
  echoFactor: 0.8
};

// push(rms, nowMs, { busy, ref }) -> null | { type: 'start', barge, backMs } | { type: 'end', speechMs, tooShort }
//   busy: the assistant is thinking or speaking (talking now is an interruption)
//   ref:  RMS of what the speaker is playing right now (0 when silent)
export function createVad(options = {}) {
  const o = { ...DEFAULT_VAD, ...options };
  let floor = 0.01;
  let loudMs = 0;
  let inSpeech = false;
  let speechMs = 0;
  let silenceMs = 0;
  let totalMs = 0;
  let last = null;

  const threshold = (ref, busy) => {
    let t = Math.max(o.baseThreshold, floor * 3);
    if (busy && ref > 0) t = Math.max(t, ref * o.echoFactor);
    return t;
  };

  return {
    get inSpeech() { return inSpeech; },
    get floor() { return floor; },
    reset() { loudMs = 0; inSpeech = false; speechMs = 0; silenceMs = 0; totalMs = 0; last = null; },
    push(rms, now, { busy = false, ref = 0 } = {}) {
      const dt = last == null ? 0 : Math.min(100, Math.max(0, now - last));
      last = now;
      const thr = threshold(ref, busy);

      if (!inSpeech) {
        if (rms > thr) {
          loudMs += dt;
        } else {
          // Quiet: learn what quiet sounds like here, and let a half-built
          // start fade rather than reset (speech has gaps between words).
          loudMs = Math.max(0, loudMs - dt * 2);
          floor = Math.max(o.floorMin, floor * 0.95 + rms * 0.05);
        }
        const need = busy ? o.bargeSustainMs : o.startMs;
        if (loudMs >= need) {
          inSpeech = true;
          speechMs = loudMs;
          totalMs = loudMs;
          silenceMs = 0;
          const backMs = loudMs;
          loudMs = 0;
          return { type: 'start', barge: !!busy, backMs };
        }
        return null;
      }

      totalMs += dt;
      // Hysteresis: once talking, a dip between words does not end it.
      if (rms > thr * 0.6) { silenceMs = 0; speechMs += dt; } else { silenceMs += dt; }
      if (silenceMs >= o.endSilenceMs || totalMs >= o.maxUtteranceMs) {
        inSpeech = false;
        const out = { type: 'end', speechMs, tooShort: speechMs < o.minSpeechMs };
        loudMs = 0; speechMs = 0; silenceMs = 0; totalMs = 0;
        return out;
      }
      return null;
    }
  };
}

export const rmsOf = (samples) => {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
};

// ---------------------------------------------------------------- audio out of the phone

// Float32 mono at `inRate` -> Float32 at `outRate`, averaging the samples that
// fall into each output sample (a plain decimation would alias).
export function downsample(samples, inRate, outRate = 16000) {
  if (!samples.length || outRate >= inRate) return samples;
  const ratio = inRate / outRate;
  const n = Math.floor(samples.length / ratio);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = a; j < b; j++) sum += samples[j];
    out[i] = b > a ? sum / (b - a) : samples[a];
  }
  return out;
}

// 16-bit PCM mono WAV.
export function encodeWav(samples, rate) {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

// ---------------------------------------------------------------- reply -> sentences

const END = /[.!?…।۔؟]/;
const CLOSERS = /["'”’)\]]/;

// Feed it the model's text as it streams. push() returns whatever sentences are
// complete; flush() returns the rest when the reply ends.
//
// The first one is allowed to be short (the person is waiting for a sound), the
// rest are merged up to a sensible length so the voice does not stop and start
// on every "Ok." And a long run with no full stop is cut at a comma rather
// than held until it is a paragraph.
export function createChunker({ firstMin = 10, min = 28, max = 220 } = {}) {
  let buf = '';
  let emitted = 0;

  const take = (len) => {
    const s = buf.slice(0, len).trim();
    buf = buf.slice(len).replace(/^\s+/, '');
    if (s) emitted++;
    return s;
  };

  const drain = () => {
    const out = [];
    for (;;) {
      const need = emitted === 0 ? firstMin : min;
      let cut = -1;
      for (let i = 0; i < buf.length; i++) {
        const ch = buf[i];
        if (ch === '\n') { if (i + 1 >= need) { cut = i + 1; break; } continue; }
        if (!END.test(ch)) continue;
        let j = i + 1;
        while (j < buf.length && (END.test(buf[j]) || CLOSERS.test(buf[j]))) j++;
        // Needs whitespace after it (so 1,061.95 and 3.5 survive) — and if the
        // buffer ends right here, wait: the next delta may continue the number.
        if (j >= buf.length) break;
        if (!/\s/.test(buf[j])) { i = j - 1; continue; }
        if (j >= need) { cut = j; break; }
        i = j - 1;
      }
      if (cut < 0 && buf.length > max) {
        const c = Math.max(buf.lastIndexOf(', ', max), buf.lastIndexOf(' — ', max), buf.lastIndexOf('; ', max));
        cut = c > need ? c + 1 : buf.lastIndexOf(' ', max);
        if (cut <= 0) cut = max;
      }
      if (cut < 0) break;
      const s = take(cut);
      if (s) out.push(s);
    }
    return out;
  };

  return {
    push(text) { buf += String(text || ''); return drain(); },
    flush() {
      const out = drain();
      const rest = take(buf.length);
      if (rest) out.push(rest);
      return out;
    }
  };
}
