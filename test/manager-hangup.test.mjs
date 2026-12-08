// 2026-12-08: it hung up on him. A failure at the model must not end the call.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureManagerSchema, managerTurn } from '../lib/manager-call.js';
import { agentBody, MAX_CALL_SECONDS, LLM_WAIT_SECONDS } from '../lib/realtime.js';

suite('manager — never hang up on him');

async function turnWith(fetchImpl) {
  const { done } = await withTestDb();
  const had = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  try {
    await ensureManagerSchema();
    const { rows: [c] } = await query(`INSERT INTO manager_calls (to_number, trigger, status, caller) VALUES ('+1','inbound','answered','Owner') RETURNING id`);
    return await managerTurn(c.id, 'how are we doing', { fetchImpl });
  } finally {
    if (had === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = had;
    done();
  }
}
const reply = (status, body) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });

test('the model failing keeps him on the line', async () => {
  let tries = 0;
  const out = await turnWith(async () => { tries += 1; return reply(529, { error: { message: 'overloaded' } }); });
  equal(out.done, false);
  equal(tries, 2);
  assert(/Say it again/.test(out.say), out.say);
});

test('one hiccup is retried and he never hears about it', async () => {
  let tries = 0;
  const out = await turnWith(async () => {
    tries += 1;
    if (tries === 1) throw new Error('socket closed');
    return reply(200, { content: [{ type: 'text', text: 'Doing fine.' }], usage: {} });
  });
  equal([out.done, out.say], [false, 'Doing fine.']);
});

test('the voice service waits longer and a call can run twenty minutes', () => {
  const cc = agentBody('s').conversation_config;
  equal(cc.agent.prompt.cascade_timeout_seconds, LLM_WAIT_SECONDS);
  equal(cc.conversation.max_duration_seconds, MAX_CALL_SECONDS);
  assert(MAX_CALL_SECONDS >= 1200 && LLM_WAIT_SECONDS >= 15);
});
