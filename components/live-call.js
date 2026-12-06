// The browser half of the live call with the RS Manager. Not a React component:
// a small machine that owns the microphone, the speaker and the request, so the
// widget only has to draw its state.
//
//   listening -> hearing -> thinking -> speaking -> listening ...
//
// The microphone stays OPEN for the whole call (echo-cancelled), and the same
// voice-activity detector watches it in every state. That is what makes
// interruption work: talk while it is thinking or speaking and it stops, throws
// away what it was going to say and listens.
//
// Audio goes up as 16 kHz WAV built from raw samples rather than MediaRecorder,
// so the first syllable is never lost (a short rolling buffer is kept from
// before the detector fires) and iOS Safari and Chrome send the same thing.
//
// Limit that no code can remove: a web page cannot hear the microphone once the
// phone is locked or another app is in front. The native app is for that.
import { createVad, rmsOf, downsample, encodeWav } from '../lib/live-voice-core';

const PRE_ROLL_MS = 380;
const RING_MS = 1500;

export function createLiveCall({
  endpoint = '/api/assistant/live',
  headers = {},
  extra = () => ({}),
  onState = () => {},
  onHeard = () => {},
  onSay = () => {},
  onDone = () => {},
  onError = () => {},
  onLevel = () => {}
}) {
  let ctx = null;
  let stream = null;
  let source = null;
  let proc = null;
  let silent = null;
  let outGain = null;
  let analyser = null;
  let wake = null;
  let running = false;
  let state = 'idle';
  const vad = createVad();

  // Frames the mic produced recently, newest last: [{ t, data }].
  let ring = [];
  let utter = null; // frames of the utterance being captured
  let playing = []; // live AudioBufferSourceNodes
  let queue = []; // decoded buffers waiting their turn
  let generation = 0; // bumps on every interrupt so stale decodes are dropped
  let decodeChain = Promise.resolve();
  let abort = null;
  let turnOpen = false; // a request is in flight or audio is still playing
  let streamDone = false;
  let cutOffNext = false;
  let threadId = null;
  const outBuf = new Float32Array(1024);

  const setState = (s) => { if (s !== state) { state = s; onState(s); } };
  const busy = () => state === 'thinking' || state === 'speaking';
  const outLevel = () => {
    if (!analyser || !playing.length) return 0;
    analyser.getFloatTimeDomainData(outBuf);
    return rmsOf(outBuf);
  };

  function stopAudio() {
    generation++;
    queue = [];
    for (const s of playing) { s.onended = null; try { s.stop(); } catch { /* already stopped */ } }
    playing = [];
  }

  function finishTurnIfIdle() {
    if (!turnOpen || !streamDone || playing.length || queue.length) return;
    turnOpen = false;
    if (running) setState('listening');
  }

  function playNext() {
    if (!ctx || !queue.length) { finishTurnIfIdle(); return; }
    const buffer = queue.shift();
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(outGain);
    src.onended = () => {
      playing = playing.filter((p) => p !== src);
      if (queue.length) playNext(); else finishTurnIfIdle();
    };
    playing.push(src);
    setState('speaking');
    src.start();
  }

  function enqueueAudio(b64) {
    const gen = generation;
    decodeChain = decodeChain.then(async () => {
      if (gen !== generation || !ctx) return;
      try {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const buffer = await ctx.decodeAudioData(bytes.buffer);
        if (gen !== generation) return;
        queue.push(buffer);
        if (!playing.length) playNext();
      } catch { /* one undecodable sentence: skip it, keep the rest */ }
    });
  }

  // They talked over it (or hung up): everything in flight stops.
  function interrupt() {
    if (abort) { try { abort.abort(); } catch { /* already aborted */ } abort = null; }
    // If any of its answer was still unplayed, they may not have heard a
    // read-back; the server cancels anything waiting for a yes.
    if (turnOpen) cutOffNext = true;
    stopAudio();
    turnOpen = false;
    streamDone = true;
  }

  function utteranceForm(frames, rate) {
    let total = 0;
    for (const f of frames) total += f.data.length;
    const pcm = new Float32Array(total);
    let at = 0;
    for (const f of frames) { pcm.set(f.data, at); at += f.data.length; }
    const wav = encodeWav(downsample(pcm, rate, 16000), Math.min(rate, 16000));
    const form = new FormData();
    form.append('audio', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
    return form;
  }

  // One turn: upload, then read the answer as it streams back.
  async function submit(form) {
    form.append('speak', '1');
    if (threadId) form.append('threadId', String(threadId));
    if (cutOffNext) form.append('cutOff', '1');
    for (const [k, v] of Object.entries(extra() || {})) if (v != null) form.append(k, String(v));
    cutOffNext = false;

    const ctl = new AbortController();
    abort = ctl;
    turnOpen = true;
    streamDone = false;
    setState('thinking');

    let res;
    try {
      res = await fetch(endpoint, { method: 'POST', body: form, headers, signal: ctl.signal });
    } catch (e) {
      if (ctl.signal.aborted) return;
      turnOpen = false;
      onError('Lost the connection — check your signal.');
      if (running) setState('listening');
      return;
    }
    if (!res.ok || !res.body) {
      turnOpen = false;
      if (res.status === 422) { if (running) setState('listening'); return; } // nothing heard: carry on listening
      const data = await res.json().catch(() => ({}));
      onError(data.error || 'That didn’t go through.');
      if (running) setState('listening');
      return;
    }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let ev;
          try { ev = JSON.parse(line); } catch { continue; }
          if (ctl.signal.aborted) return;
          if (ev.t === 'heard') onHeard(ev);
          else if (ev.t === 'say') { onSay(ev); if (ev.audio) enqueueAudio(ev.audio); }
          else if (ev.t === 'error') onError(ev.error || 'Something went wrong.');
          else if (ev.t === 'done') {
            if (ev.threadId) threadId = ev.threadId;
            onDone(ev);
          }
        }
      }
    } catch (e) {
      if (ctl.signal.aborted) return;
      onError('The connection dropped mid-answer.');
    }
    if (ctl.signal.aborted) return;
    streamDone = true;
    // No audio at all (voice off, or nothing said): straight back to listening.
    if (!playing.length && !queue.length) {
      // Give an in-flight decode a moment to land before calling it silent.
      decodeChain.then(() => finishTurnIfIdle());
    }
  }

  function onFrame(e) {
    if (!running) return;
    const data = new Float32Array(e.inputBuffer.getChannelData(0));
    const now = performance.now();
    const rms = rmsOf(data);
    ring.push({ t: now, data });
    while (ring.length && now - ring[0].t > RING_MS) ring.shift();
    if (utter) utter.push({ t: now, data });
    onLevel(rms);

    const ev = vad.push(rms, now, { busy: busy(), ref: outLevel() });
    if (!ev) return;
    if (ev.type === 'start') {
      if (ev.barge) interrupt();
      const from = now - ev.backMs - PRE_ROLL_MS;
      utter = ring.filter((f) => f.t >= from);
      setState('hearing');
    } else if (ev.type === 'end') {
      const frames = utter;
      utter = null;
      if (ev.tooShort || !frames || !frames.length) { if (running) setState('listening'); return; }
      submit(utteranceForm(frames, ctx.sampleRate));
    }
  }

  return {
    get state() { return state; },
    get threadId() { return threadId; },
    setThread(id) { threadId = id || null; },

    // MUST be called from inside the tap: iOS only lets audio start from a gesture.
    async start() {
      if (running) return;
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx || !navigator.mediaDevices?.getUserMedia) throw new Error('This browser can’t do live voice — use the mic button instead.');
      ctx = new Ctx();
      await ctx.resume?.();
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        });
      } catch {
        ctx.close?.().catch(() => {});
        ctx = null;
        throw new Error('Microphone permission is off for this site. Turn it on in the browser settings to talk.');
      }
      source = ctx.createMediaStreamSource(stream);
      proc = ctx.createScriptProcessor(2048, 1, 1);
      proc.onaudioprocess = onFrame;
      // A processor only runs while connected to the destination; muted so the
      // mic is never played back at the speaker.
      silent = ctx.createGain();
      silent.gain.value = 0;
      source.connect(proc);
      proc.connect(silent);
      silent.connect(ctx.destination);
      outGain = ctx.createGain();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      outGain.connect(analyser);
      analyser.connect(ctx.destination);
      try { wake = await navigator.wakeLock?.request('screen'); } catch { wake = null; }
      vad.reset();
      ring = [];
      utter = null;
      cutOffNext = false;
      running = true;
      setState('listening');
    },

    // A typed line or a Yes / No button during the call.
    sendText(text) {
      if (!running || !text) return;
      interrupt();
      vad.reset();
      const form = new FormData();
      form.append('text', text);
      submit(form);
    },

    // Same as talking over it, for a tap on the screen.
    interrupt() {
      if (!running) return;
      interrupt();
      vad.reset();
      setState('listening');
    },

    // Phones suspend the audio context when the page is hidden; call on return.
    async resume() { try { await ctx?.resume?.(); } catch { /* nothing to do */ } },

    stop() {
      running = false;
      interrupt();
      try { proc && (proc.onaudioprocess = null); } catch { /* gone */ }
      for (const n of [source, proc, silent, outGain, analyser]) { try { n?.disconnect(); } catch { /* gone */ } }
      stream?.getTracks().forEach((t) => t.stop());
      try { wake?.release?.(); } catch { /* gone */ }
      ctx?.close?.().catch(() => {});
      ctx = stream = source = proc = silent = outGain = analyser = wake = null;
      ring = [];
      utter = null;
      setState('idle');
    }
  };
}
