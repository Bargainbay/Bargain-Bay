// One request/response shape for every door into the assistant — the web
// widget, RS Ops, and the native app. A turn is either JSON `{ text }` or a
// multipart form carrying an `audio` recording; either way it can ask for the
// reply spoken back (`speak`), which comes back inline as base64 mp3 so a phone
// can play it without a second round trip.
import { NextResponse } from 'next/server';
import { query } from '../db';
import { voiceConfigured, transcribeWithLanguage, synthesizeSpeech } from '../voice';
import { runAssistant, runAssistantLive } from './engine';
import { createChunker } from '../live-voice-core';
import { ensureAssistantSchema, recentMessages, openPending, getBanter, setBanter } from './store';

const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
// Per person, rows in Postgres (serverless instances don't share memory). A
// crew member working all day is nowhere near it; a stuck client looping is.
const RATE_MAX = Number(process.env.ASSISTANT_RATE_MAX || 40);
const RATE_MINUTES = 10;

const truthy = (v) => v === true || v === 'true' || v === '1' || v === 1;

export async function readTurn(req) {
  const type = req.headers.get('content-type') || '';
  if (type.includes('multipart/form-data')) {
    const form = await req.formData();
    const audio = form.get('audio');
    const fields = {};
    for (const [k, v] of form.entries()) if (typeof v === 'string') fields[k] = v;
    let buf = null;
    let mime = null;
    if (audio && typeof audio === 'object' && typeof audio.arrayBuffer === 'function') {
      if (audio.size > MAX_AUDIO_BYTES) throw Object.assign(new Error('That recording is too long — keep it under a minute.'), { status: 413 });
      buf = Buffer.from(await audio.arrayBuffer());
      mime = audio.type || 'audio/webm';
    }
    return { ...fields, audio: buf, mime, speak: truthy(fields.speak) };
  }
  const body = await req.json().catch(() => ({}));
  return { ...body, audio: null, speak: truthy(body.speak) };
}

async function rateLimited(person) {
  try {
    const { rows } = await query(
      `SELECT count(*)::int AS n FROM assistant_messages m JOIN assistant_threads t ON t.id = m.thread_id
        WHERE t.person_key = $1 AND m.role = 'user' AND m.at > now() - make_interval(mins => $2::int)`,
      [person.key, RATE_MINUTES]
    );
    return (rows[0]?.n || 0) >= RATE_MAX;
  } catch {
    return false; // degrade open: a crew member must not be locked out by a DB blip
  }
}

export async function handleTurn(person, turn) {
  await ensureAssistantSchema();
  // Just flipping the banter switch — no question attached.
  if (turn.banter !== undefined && !turn.text && !turn.audio) {
    return NextResponse.json({ ok: true, banter: await setBanter(person, truthy(turn.banter)) });
  }
  if (await rateLimited(person)) {
    return NextResponse.json({ error: 'That is a lot of questions in a few minutes — give it a moment.' }, { status: 429 });
  }

  let text = String(turn.text || '').trim();
  let lang = null;
  let via = 'text';
  if (turn.audio) {
    if (!voiceConfigured()) {
      return NextResponse.json({ error: 'Voice is not switched on here yet (ELEVENLABS_API_KEY). Type it instead.' }, { status: 503 });
    }
    const heard = await transcribeWithLanguage(turn.audio, turn.mime);
    text = heard.text;
    lang = heard.lang;
    via = 'voice';
    if (!text) return NextResponse.json({ error: "I didn't catch that — try again a little closer to the phone." }, { status: 422 });
  }
  if (!text) return NextResponse.json({ error: 'Say or type something first.' }, { status: 400 });

  const out = await runAssistant({ person, text, lang, threadId: turn.threadId, via });

  let audio = null;
  if (turn.speak && out.reply && voiceConfigured()) {
    const mp3 = await synthesizeSpeech(out.reply, { format: 'mp3', lang });
    if (mp3) audio = { mime: 'audio/mpeg', base64: mp3.toString('base64') };
  }
  return NextResponse.json({ ...out, heard: via === 'voice' ? text : null, lang, audio });
}

// The live call. Same checks as handleTurn, but the answer comes back as a
// STREAM of newline-delimited JSON, one event per line:
//   { t:'heard', text, lang }          what we made of their speech
//   { t:'working' }                    a lookup has started
//   { t:'say', seq, text, audio }      one sentence, with its mp3 (base64) when voice is on
//   { t:'done', threadId, pending, actions, aborted }
//   { t:'error', error }
// Sentences are written, spoken and sent while the model is still writing the
// next, so the first one reaches the speaker in about the time it takes to
// write one sentence — not the whole reply. `signal` is the request's own: when
// the phone hangs up or talks over us, the model call is cancelled with it.
export async function handleLiveTurn(person, turn, signal) {
  await ensureAssistantSchema();
  if (await rateLimited(person)) {
    return NextResponse.json({ error: 'That is a lot of questions in a few minutes — give it a moment.' }, { status: 429 });
  }

  let text = String(turn.text || '').trim();
  let lang = null;
  let via = 'text';
  if (turn.audio) {
    if (!voiceConfigured()) {
      return NextResponse.json({ error: 'Voice is not switched on here yet (ELEVENLABS_API_KEY). Type it instead.' }, { status: 503 });
    }
    const heard = await transcribeWithLanguage(turn.audio, turn.mime);
    text = heard.text;
    lang = heard.lang;
    via = 'voice';
    // Noise, a cough, a word to somebody else: not an error on a live call, the
    // phone just carries on listening.
    if (!text) return NextResponse.json({ error: 'nothing heard', soft: true }, { status: 422 });
  }
  if (!text) return NextResponse.json({ error: 'Say something first.' }, { status: 400 });

  const wantAudio = truthy(turn.speak) && voiceConfigured();
  const enc = new TextEncoder();
  const body = new ReadableStream({
    async start(controller) {
      let closed = false;
      const send = (o) => {
        if (closed) return;
        try { controller.enqueue(enc.encode(`${JSON.stringify(o)}\n`)); } catch { closed = true; }
      };
      const chunker = createChunker();
      let seq = 0;
      let chain = Promise.resolve();
      // Speech is synthesised as soon as a sentence exists, all of them in
      // parallel, but SENT in order — a long sentence must not be overtaken.
      const enqueue = (sentence) => {
        const n = seq++;
        const mp3 = wantAudio ? synthesizeSpeech(sentence, { format: 'mp3', lang, live: true }) : null;
        chain = chain.then(async () => {
          const buf = mp3 ? await mp3 : null;
          if (signal?.aborted) return;
          send({ t: 'say', seq: n, text: sentence, audio: buf ? buf.toString('base64') : null });
        });
      };
      try {
        if (via === 'voice') send({ t: 'heard', text, lang });
        const out = await runAssistantLive({
          person, text, lang, threadId: turn.threadId, via, signal,
          cutOff: truthy(turn.cutOff),
          onText: (d) => { for (const s of chunker.push(d)) enqueue(s); },
          // A lookup is starting. Say what has been written so far NOW (it would
          // otherwise wait for the lookup to finish), and if it said nothing,
          // fill the silence ourselves.
          onWorking: () => {
            for (const s of chunker.flush()) enqueue(s);
            if (!seq && (!lang || lang === 'en')) enqueue('One sec.');
            send({ t: 'working' });
          }
        });
        for (const s of chunker.flush()) enqueue(s);
        await chain;
        send({ t: 'done', threadId: out.threadId, pending: out.pending, actions: out.actions, aborted: out.aborted });
      } catch (e) {
        console.error('assistant live turn failed', e?.message || e);
        send({ t: 'error', error: 'The assistant hit a problem — try again.' });
      } finally {
        closed = true;
        try { controller.close(); } catch { /* already closed */ }
      }
    }
  });
  return new Response(body, {
    headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' }
  });
}

export async function handleHistory(person, threadId) {
  await ensureAssistantSchema();
  const id = Number(threadId) || null;
  const [messages, pending, banter] = await Promise.all([
    id ? recentMessages(person, id) : [],
    id ? openPending(person, id) : [],
    getBanter(person).catch(() => false)
  ]);
  return NextResponse.json({
    ok: true,
    name: person.name,
    teams: person.teams,
    voice: voiceConfigured(),
    // Only a driver has one; everyone else gets false and no switch.
    banter,
    threadId: messages.length ? id : null,
    messages,
    pending: pending.map((p) => ({ id: p.id, readback: p.readback }))
  });
}

export function failure(e) {
  console.error('assistant route failed', e?.message || e);
  return NextResponse.json({ error: e?.status ? e.message : 'The assistant hit a problem — try again.' }, { status: e?.status || 500 });
}
