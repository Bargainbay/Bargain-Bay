import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureManagerSchema, runTool, managerTurn, callsToday } from '../lib/manager-call.js';
import { callModel } from '../lib/manager-model.js';
import { cutOff } from '../lib/realtime.js';
import { TOOL_TIER } from '../lib/manager-policy.js';
import { REHEARSAL_READS } from '../lib/manager-rehearsal-rules.js';
import { rehearse } from '../lib/manager-rehearse.js';

const stream = (events) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });

suite('manager: practice calls and streaming');
test('nothing that costs, changes or sends is on the rehearsal read list', () => {
  for (const name of Object.keys(TOOL_TIER)) assert(!REHEARSAL_READS.has(name), name);
  for (const name of ['scan_payments', 'assign_task', 'text_employee', 'post_team_message', 'assign_stop', 'pull_orders', 'mark_handled', 'add_note', 'email_details', 'pull_meta_leads', 'move_unit', 'record_cause']) assert(!REHEARSAL_READS.has(name), name);
});
test('on a rehearsal an action is pretended, money still needs a later yes, and it never counts as a call', async () => {
  const { done } = await withTestDb();
  try {
    await ensureManagerSchema();
    const { rows: [c] } = await query(`INSERT INTO manager_calls (to_number, trigger, status, caller) VALUES ('rehearsal','rehearsal','answered','Owner') RETURNING id`);
    const a = await runTool(c.id, 'add_note', { text: 'x' }, { turn: 1 });
    assert(a.ok && a.said === 'done' && a.__sim === undefined);
    equal((await query('SELECT count(*)::int AS n FROM manager_notes')).rows[0].n, 0);
    const p = await runTool(c.id, 'mark_invoice_paid', { number: 'INV-1' }, { turn: 1 });
    assert(p.needs_confirmation);
    assert((await runTool(c.id, 'mark_invoice_paid', { number: 'INV-1' }, { turn: 2 })).ok);
    equal((await callsToday()).length, 0);
    equal((await rehearse('morning', { scan: { issues: [] } })).error !== undefined, true);
  } finally { done(); }
});
test('a streamed answer is spoken as it arrives and a tool call is rebuilt', async () => {
  const heard = [];
  const r = await callModel({}, { key: 'k', onText: (t) => heard.push(t), fetchImpl: async () => stream([
    { type: 'message_start', message: { usage: { input_tokens: 5 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Give me ' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'a sec.' } },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't', name: 'late_stops', input: {} } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"a":1}' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: {}, usage: { output_tokens: 9 } }]) });
  equal(heard.join(''), 'Give me a sec.');
  equal(r.content[1].input.a, 1); equal(r.usage.output_tokens, 9);
});
test('a turn speaks the words before a lookup and the answer after it', async () => {
  const { done } = await withTestDb();
  const had = process.env.ANTHROPIC_API_KEY; process.env.ANTHROPIC_API_KEY = 'test';
  try {
    await ensureManagerSchema();
    const { rows: [c] } = await query(`INSERT INTO manager_calls (to_number, trigger, status, caller) VALUES ('rehearsal','rehearsal','answered','Owner') RETURNING id`);
    let n = 0;
    const fetchImpl = async () => new Response(JSON.stringify({ content: n++ === 0 ? [{ type: 'text', text: 'One sec.' }, { type: 'tool_use', id: 'a', name: 'list_drivers', input: {} }] : [{ type: 'text', text: 'Nobody yet.' }] }), { headers: { 'content-type': 'application/json' } });
    const r = await managerTurn(c.id, 'who is driving', { fetchImpl });
    equal(r.say, 'One sec. Nobody yet.');
  } finally { if (had === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = had; done(); }
});
test('being cut off is noticed, a full hearing is not', () => {
  const said = 'The one I would look at first is the past due invoice, twelve hundred dollars. Want to start there?';
  const m = (a) => [{ role: 'assistant', content: a }, { role: 'user', content: 'no wait' }];
  assert(cutOff(m('The one I would look at first'), said));
  equal(cutOff(m(said), said), null);
  // Only the "hang on" reached him: nothing of a read-back was heard.
  assert(cutOff(m('... Hang on.'), said));
  equal(cutOff(m(`Let me look. ${said}`), said), null);
  equal(cutOff(m('Something completely different'), said), null);
});
