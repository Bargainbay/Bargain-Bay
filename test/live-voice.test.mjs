// Live two-way voice with the RS Manager.
//
// What matters here is what a person standing at a door would notice: the first
// sentence is spoken before the model has finished writing the second, talking
// over it stops it, a noisy van does not hang up on you, and — the one that
// cannot be got wrong — interrupting a read-back means a "yes" never runs a
// change nobody heard.
import { suite, test, assert, equal } from './_harness.mjs';
import { createVad, createChunker, downsample, encodeWav, rmsOf } from '../lib/live-voice-core.js';
import { createAssembler, sseEvents } from '../lib/assistant/stream.js';
import { withTestDb } from './db.mjs';

// ------------------------------------------------------------------ VAD

// Drive the detector with a level pattern: [[rms, ms], ...] in 20ms frames.
function run(vad, pattern, { busy = false, ref = 0, t0 = 0 } = {}) {
  const events = [];
  let t = t0;
  for (const [rms, ms] of pattern) {
    for (let i = 0; i < ms / 20; i++) {
      t += 20;
      const ev = vad.push(rms, t, { busy, ref });
      if (ev) events.push({ ...ev, at: t });
    }
  }
  return events;
}

suite('live voice — knowing when somebody talks');

test('speech starts a turn, and a pause of about 0.7s ends it', () => {
  const ev = run(createVad(), [[0.002, 400], [0.1, 1200], [0.002, 1000]]);
  equal(ev.map((e) => e.type), ['start', 'end']);
  assert(!ev[0].barge, 'nothing was playing, so this is not an interruption');
  assert(ev[1].speechMs > 1000 && !ev[1].tooShort, 'a real sentence is not "too short"');
});

test('a click or a door slam does not open a turn', () => {
  const ev = run(createVad(), [[0.002, 400], [0.2, 60], [0.002, 1500]]);
  equal(ev, [], 'under the start time, so nothing');
});

test('a short word that does start a turn but is under the minimum is flagged, not sent', () => {
  const ev = run(createVad(), [[0.002, 400], [0.1, 140], [0.002, 1000]]);
  equal(ev.map((e) => e.type), ['start', 'end']);
  assert(ev[1].tooShort, 'a 140ms blip must be dropped by the caller');
});

test('a dip between words does NOT end the turn', () => {
  const ev = run(createVad(), [[0.002, 300], [0.1, 600], [0.002, 400], [0.1, 600], [0.002, 1000]]);
  equal(ev.map((e) => e.type), ['start', 'end'], 'one turn, not two');
});

test('talking OVER the assistant is a barge-in, and needs longer than a normal start', () => {
  const brief = run(createVad(), [[0.002, 200], [0.1, 200], [0.002, 400]], { busy: true });
  equal(brief, [], 'a 200ms cough while it is speaking must not cut it off');
  const real = run(createVad(), [[0.002, 200], [0.1, 500]], { busy: true });
  equal(real.map((e) => e.type), ['start']);
  assert(real[0].barge, 'this one IS an interruption');
});

test('the assistant\'s own voice leaking back into the mic does not interrupt it', () => {
  // Speaker output at 0.08 RMS leaks in at 0.05: below 0.8 x 0.08.
  const ev = run(createVad(), [[0.05, 2000]], { busy: true, ref: 0.08 });
  equal(ev, [], 'echo is not the person talking');
  // ...but somebody clearly louder than the echo is.
  const loud = run(createVad(), [[0.2, 600]], { busy: true, ref: 0.08 });
  equal(loud.map((e) => e.type), ['start']);
});

test('a loud van learns its own noise floor rather than hearing speech forever', () => {
  const vad = createVad();
  const ev = run(vad, [[0.04, 6000]]); // steady engine hum above the base threshold
  // It may report a start early on, but it must not stay in speech: the floor rises.
  assert(vad.floor > 0.004, 'floor adapted');
  assert(ev.filter((e) => e.type === 'end').length <= 1);
});

// ------------------------------------------------------------------ audio out

suite('live voice — what the phone sends');

test('downsample 48k -> 16k keeps a third of the samples, and a tone\'s level', () => {
  const n = 48000;
  const tone = new Float32Array(n);
  for (let i = 0; i < n; i++) tone[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000);
  const out = downsample(tone, 48000, 16000);
  equal(out.length, 16000);
  assert(Math.abs(rmsOf(out) - rmsOf(tone)) < 0.02, 'level preserved');
});

test('the WAV is 16-bit mono PCM with a correct header', () => {
  const wav = encodeWav(new Float32Array([0, 0.5, -0.5, 1]), 16000);
  const v = new DataView(wav.buffer);
  const tag = (o) => String.fromCharCode(wav[o], wav[o + 1], wav[o + 2], wav[o + 3]);
  equal([tag(0), tag(8), tag(36)], ['RIFF', 'WAVE', 'data']);
  equal(v.getUint16(22, true), 1, 'mono');
  equal(v.getUint32(24, true), 16000, 'sample rate');
  equal(v.getUint16(34, true), 16, 'bit depth');
  equal(v.getUint32(40, true), 8, 'four samples of two bytes');
  equal(wav.length, 44 + 8);
  equal(v.getInt16(46, true), 16383, 'half scale');
});

// ------------------------------------------------------------------ sentences

suite('live voice — speaking the reply as it is written');

function feed(ch, pieces) {
  const out = [];
  for (const p of pieces) out.push(...ch.push(p));
  out.push(...ch.flush());
  return out;
}

test('the first sentence leaves as soon as it is complete, not when the reply is', () => {
  const ch = createChunker();
  equal(ch.push('One sec, checking that stop. '), ['One sec, checking that stop.']);
  equal(ch.push('Your next stop is 14 Elm Street'), [], 'a half sentence waits');
  equal(ch.flush(), ['Your next stop is 14 Elm Street']);
});

test('a number is never cut in half by its decimal point', () => {
  const out = feed(createChunker(), ['The total is $1,061.95 with tax. ', 'Want me to read the address?']);
  equal(out[0], 'The total is $1,061.95 with tax.');
  // A delta that ends right on the full stop must wait to see if a digit follows.
  const ch = createChunker({ firstMin: 5 });
  equal(ch.push('It costs 3.'), []);
  equal(ch.push('5 dollars. Fine.'), ['It costs 3.5 dollars.']);
});

test('the pieces always add back up to the whole reply', () => {
  const text = 'Right. Unit L3-2 is on the second shelf. Mind the strap — it is loose, and heavy! Anything else?';
  for (const size of [1, 2, 3, 7, 50]) {
    const pieces = [];
    for (let i = 0; i < text.length; i += size) pieces.push(text.slice(i, i + size));
    const out = feed(createChunker(), pieces);
    equal(out.join(' ').replace(/\s+/g, ' '), text, `chunk size ${size}`);
  }
});

test('a long run with no full stop is cut at a comma instead of held back', () => {
  const long = 'First do this thing, then the next thing, after that the other thing, and when that is finished you can move on to the final step of the whole job without stopping';
  const out = feed(createChunker({ max: 80 }), [long]);
  assert(out.length > 1, 'split');
  assert(out.every((s) => s.length <= 100));
});

test('Tamil, Hindi and Urdu full stops end a sentence too', () => {
  const out = feed(createChunker({ firstMin: 3, min: 3 }), ['नमस्ते। ठीक है। ', 'سمجھ گیا۔ ٹھیک ہے۔']);
  assert(out.length >= 3, out.join('|'));
});

// ------------------------------------------------------------------ the model's stream

suite('live voice — reading the model as it streams');

const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const streamOf = (text, size = 17) => new ReadableStream({
  start(c) {
    const enc = new TextEncoder();
    for (let i = 0; i < text.length; i += size) c.enqueue(enc.encode(text.slice(i, i + size)));
    c.close();
  }
});

const TEXT_THEN_TOOL = [
  { type: 'message_start', message: {} },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'One sec, ' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'checking.' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'my_stops', input: {} } },
  { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"da' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'y":"today"}' } },
  { type: 'content_block_stop', index: 1 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
  { type: 'message_stop' }
];

test('text arrives piece by piece, and the tool call is rebuilt whole', async () => {
  const seen = [];
  const asm = createAssembler({ onText: (t) => seen.push(t) });
  // Cut the bytes at awkward places: events must survive being split anywhere.
  for await (const ev of sseEvents(streamOf(sse(TEXT_THEN_TOOL), 13))) asm.feed(ev);
  const out = asm.result();
  equal(seen, ['One sec, ', 'checking.']);
  equal(out.stop_reason, 'tool_use');
  equal(out.content[0], { type: 'text', text: 'One sec, checking.' });
  equal(out.content[1], { type: 'tool_use', id: 'tu_1', name: 'my_stops', input: { day: 'today' } });
});

test('an error event in the stream is thrown, not swallowed', () => {
  const asm = createAssembler();
  let threw = false;
  try { asm.feed({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }); } catch { threw = true; }
  assert(threw, 'must surface');
});

// ------------------------------------------------------------------ the whole turn, on a real database

suite('live voice — a whole turn against real Postgres');

const person = { key: 'user:7', userId: 7, email: 'd@example.com', name: 'Dee', teams: ['driver'], admin: false, channel: 'web' };

// Script the model: each call to fetch gets the next scripted SSE body.
function scriptModel(...bodies) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('api.anthropic.com')) return real(url, init);
    calls.push(JSON.parse(init.body));
    const body = bodies.shift();
    if (!body) throw new Error('model called more times than scripted');
    return new Response(streamOf(sse(body), 40), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

const textTurn = (text) => [
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' } }
];

async function withEngine(fn) {
  const prevKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  const { client, done } = await withTestDb();
  try {
    const engine = await import('../lib/assistant/engine.js');
    const store = await import('../lib/assistant/store.js');
    await fn({ engine, store, client });
  } finally {
    done();
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prevKey;
  }
}

test('the reply streams out as it is written and both sides are recorded', async () => {
  await withEngine(async ({ engine, client }) => {
    const model = scriptModel(textTurn('Your next stop is on Elm Street.'));
    try {
      const said = [];
      const out = await engine.runAssistantLive({ person, text: 'where am I going', lang: 'en', via: 'voice', onText: (d) => said.push(d) });
      equal(said.join(''), 'Your next stop is on Elm Street.');
      equal(out.reply, 'Your next stop is on Elm Street.');
      assert(!out.aborted);
      assert(model.calls[0].stream === true, 'asked for a stream');
      assert(!model.calls[0].thinking, 'no extended thinking on a live call');
      assert(JSON.stringify(model.calls[0].system).includes('LIVE VOICE CALL'), 'told it is a live call');
      const { rows } = await client.query('SELECT role, content FROM assistant_messages ORDER BY id');
      equal(rows.map((r) => r.role), ['user', 'assistant']);
    } finally { model.restore(); }
  });
});

test('hanging up mid-answer keeps what was asked and what had been said', async () => {
  await withEngine(async ({ engine, client }) => {
    const ctl = new AbortController();
    const model = scriptModel(textTurn('Sure, so the first thing to do is'));
    try {
      const out = await engine.runAssistantLive({
        person, text: 'walk me through it', via: 'voice', signal: ctl.signal,
        onText: () => ctl.abort()
      });
      // The scripted stream finishes, but nothing further may start.
      assert(out.aborted || out.reply.length > 0);
      const { rows } = await client.query('SELECT role, content FROM assistant_messages ORDER BY id');
      assert(rows.length >= 1 && rows[0].role === 'user', 'the question is on record');
    } finally { model.restore(); }
  });
});

test('after hanging up, no tool runs and nothing is proposed for a yes nobody will hear', async () => {
  await withEngine(async ({ engine, client }) => {
    const ctl = new AbortController();
    const model = scriptModel([
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_9', name: 'move_units', input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"skus":["A1"],"spot":"L3-2"}' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' } }
    ]);
    try {
      ctl.abort();
      const out = await engine.runAssistantLive({ person, text: 'put A1 on L3-2', via: 'voice', signal: ctl.signal });
      assert(out.aborted, 'reported as aborted');
      equal(out.actions, [], 'nothing was attempted');
      const { rows } = await client.query("SELECT count(*)::int AS n FROM assistant_pending");
      equal(rows[0].n, 0, 'no proposal was stored');
    } finally { model.restore(); }
  });
});

test('INTERRUPTING A READ-BACK CANCELS IT: a later yes cannot run what they never heard', async () => {
  await withEngine(async ({ engine, store, client }) => {
    // The previous turn proposed a change and was cut off mid read-back.
    await store.ensureAssistantSchema();
    const thread = await store.openThread(person, null, { channel: 'web' });
    const id = await store.proposeAction({
      person, threadId: thread.id, requestId: 'earlier-request', tool: 'move_units',
      input: { skus: ['A1'], spot: 'L3-2' }, readback: 'Move A1 to L3-2'
    });
    assert((await store.openPending(person, thread.id)).length === 1, 'waiting for a yes');

    const model = scriptModel(textTurn('Okay — do you still want A1 moved to L3-2?'));
    try {
      const out = await engine.runAssistantLive({
        person, text: 'yes', via: 'voice', threadId: thread.id, cutOff: true
      });
      const { rows } = await client.query('SELECT status FROM assistant_pending WHERE id = $1', [id]);
      equal(rows[0].status, 'cancelled', 'cancelled in the database, not just in the prompt');
      equal(out.pending, [], 'nothing left to confirm');
      assert(JSON.stringify(model.calls[0].system).includes('CANCELLED'), 'the model is told why');
      // And the old id can no longer be confirmed by anybody.
      const r = await store.takeAction({ person, id, requestId: 'a-new-request' });
      assert(r.error, 'cannot be taken');
    } finally { model.restore(); }
  });
});

test('WITHOUT a cut-off, a yes still works as before', async () => {
  await withEngine(async ({ engine, store }) => {
    await store.ensureAssistantSchema();
    const thread = await store.openThread(person, null, { channel: 'web' });
    const id = await store.proposeAction({
      person, threadId: thread.id, requestId: 'earlier-request', tool: 'move_units',
      input: {}, readback: 'Move A1 to L3-2'
    });
    const model = scriptModel(textTurn('Okay.'));
    try {
      await engine.runAssistantLive({ person, text: 'yes', via: 'voice', threadId: thread.id });
      assert(!JSON.stringify(model.calls[0].system).includes('CANCELLED'), 'no false alarm');
      const pending = await store.openPending(person, thread.id);
      equal(pending.map((p) => p.id), [id], 'still waiting for its yes');
    } finally { model.restore(); }
  });
});
