// The check wired into a real Manager turn against a real database.
import { suite, test, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureManagerSchema, managerTurn } from '../lib/manager-call.js';

suite('figure check — inside a Manager turn');

const model = (text) => async () => {
  const body = { content: [{ type: 'text', text }], usage: {}, stop_reason: 'end_turn' };
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
};

async function turn(words, reply) {
  const had = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  const { done } = await withTestDb();
  try {
    await ensureManagerSchema();
    const { rows: [c] } = await query(`INSERT INTO manager_calls (to_number, trigger, status) VALUES ('+1','text','answered') RETURNING id`);
    const out = await managerTurn(c.id, words, { fetchImpl: model(reply) });
    const { rows } = await query('SELECT actions FROM manager_calls WHERE id = $1', [c.id]);
    return { say: out.say, actions: rows[0].actions || [] };
  } finally {
    done();
    if (had === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = had;
  }
}

test('an invented figure is corrected out loud and written down', async () => {
  const r = await turn('how much are we owed', 'You are owed $48,750 right now.');
  assert(r.say.includes("can't match $48,750"), r.say);
  assert(r.actions.some((a) => a.tool === 'figure_check'), 'recorded for the owner');
});

test('a figure he gave himself is not doubted', async () => {
  const r = await turn('the fridge was 900 dollars', 'Got it, $900 for the fridge.');
  assert(!/can't match/.test(r.say), r.say);
  assert(!r.actions.some((a) => a.tool === 'figure_check'));
});
