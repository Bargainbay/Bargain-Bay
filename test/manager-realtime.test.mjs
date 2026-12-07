import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureManagerSchema } from '../lib/manager-call.js';
import { realtimeTurn, realtimeTwiml, realtimeStatus, setupRealtime, llmKey, llmKeyOk } from '../lib/realtime.js';

suite('manager realtime voice');
test('a repeat is not a new turn, revised words drop a pending action, and the cap falls back', async () => {
  const { done } = await withTestDb();
  const had = process.env.ELEVENLABS_API_KEY; process.env.ELEVENLABS_API_KEY = 'test';
  try {
    await ensureManagerSchema();
    const { rows: [c] } = await query(`INSERT INTO manager_calls (to_number, trigger, status) VALUES ('+1','inbound','answered') RETURNING id`);
    let ran = 0; const turn = async () => { ran += 1; return { say: `reply ${ran}` }; };
    const u = (...t) => t.map((content) => ({ role: 'user', content }));
    equal((await realtimeTurn(c.id, u('mark it paid'), { turn })).say, 'reply 1');
    equal((await realtimeTurn(c.id, u('mark it paid'), { turn })).say, 'reply 1'); equal(ran, 1);
    await query(`UPDATE manager_calls SET pending = '{"tool":"x"}'::jsonb WHERE id = $1`, [c.id]);
    await realtimeTurn(c.id, u('mark it paid please'), { turn });
    equal((await query('SELECT pending FROM manager_calls WHERE id = $1', [c.id])).rows[0].pending, null);
    assert(llmKeyOk(`Bearer ${llmKey()}`) && !llmKeyOk('Bearer nope') && !llmKeyOk(null));
    const fake = (xml) => async (url) => ({ ok: true, status: 200, text: async () => (url.endsWith('/secrets') ? '{"secret_id":"s"}' : url.endsWith('/create') ? '{"agent_id":"a"}' : JSON.stringify(xml)) });
    equal(await realtimeTwiml(c.id, { fetchImpl: fake('<Response/>') }), null, 'not set up');
    assert((await setupRealtime({ fetchImpl: fake('') })).ok);
    assert((await realtimeTwiml(c.id, { fetchImpl: fake('<Response><Connect/></Response>') })).startsWith('<Response'));
    await query('UPDATE manager_calls SET realtime_seconds = 100000 WHERE id = $1', [c.id]);
    equal((await realtimeStatus()).leftUsd, 0);
    equal(await realtimeTwiml(c.id, { fetchImpl: fake('<Response/>') }), null, 'cap spent');
  } finally { if (had === undefined) delete process.env.ELEVENLABS_API_KEY; else process.env.ELEVENLABS_API_KEY = had; done(); }
});

suite('realtime: asked twice while still thinking');
test('the second ask waits for the first answer instead of replying with nothing', async () => {
  const { done } = await withTestDb();
  try {
    await ensureManagerSchema();
    const { rows: [c] } = await query(`INSERT INTO manager_calls (to_number, trigger, status) VALUES ('+1','inbound','answered') RETURNING id`);
    let ran = 0; let release; const gate = new Promise((r) => { release = r; });
    const turn = async () => { ran += 1; await gate; return { say: 'the answer' }; };
    const said = [{ role: 'user', content: 'yeah that is fine' }];
    const first = realtimeTurn(c.id, said, { turn });
    for (let i = 0; i < 50 && !ran; i++) await new Promise((r) => setTimeout(r, 20));
    const second = realtimeTurn(c.id, said, { turn, waitMs: 5000 });
    setTimeout(release, 400);
    equal((await first).say, 'the answer'); equal((await second).say, 'the answer'); equal(ran, 1);
  } finally { done(); }
});

suite('realtime: voicemail');
test('a recording is recognised, ordinary talk is not', async () => {
  const { isVoicemail: vm } = await import('../lib/realtime.js');
  assert(vm('At the tone, please record your message. When you are finished recording, you may hang up'));
  assert(!vm('Check whether that customer left us a voicemail'));
  assert(!vm('Yeah go ahead'));
});
