// Sorting bank lines on a call: a yes on a LATER turn, the right line, and it can be put back.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { runTool, ensureManagerSchema } from '../lib/manager-call.js';
import { ensureActionSchema } from '../lib/manager-actions.js';
import { ensureFinanceSchema } from '../lib/finance.js';
import { ensureBankActivitySchema } from '../lib/bank-activity.js';
import { looksLikeCardDeposit } from '../lib/card-in-transit.js';

suite('manager sorts bank lines');

test('the TD merchant deposit is recognised as card money, and its fee line is not', () => {
  assert(looksLikeCardDeposit({ amount: 12228.57, name: 'DP29474100013 MSP' }));
  assert(!looksLikeCardDeposit({ amount: -0.14, name: 'MRCH29474100013 MSP' }));
});

test('lists, reads back, files only after a later yes, refuses a wrong line, and undoes', async () => {
  const { client, done } = await withTestDb();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb, updated_at timestamptz DEFAULT now())`);
    await ensureFinanceSchema(); await ensureBankActivitySchema(); await ensureActionSchema();
    await ensureManagerSchema();
    const { rows: [call] } = await client.query(`INSERT INTO manager_calls (to_number, trigger, issues, caller, dept) VALUES ('+14165550100','manual','{"list":[]}'::jsonb,'Owner','gm') RETURNING id`);
    const { rows: [line] } = await client.query(`INSERT INTO bank_activity (ext_id, activity_date, amount, pending, name) VALUES ('x1', current_date, -20500, false, 'TRANSFER') RETURNING id`);
    const run = (name, input, turn) => runTool(call.id, name, input, { turn });
    const count = async () => (await client.query('SELECT count(*)::int AS c FROM expenses')).rows[0].c;

    const listed = await run('bank_lines_to_sort', {}, 1);
    equal(listed.lines[0].line, `b${line.id}`);
    const args = { lines: [{ line: `b${line.id}`, amount: 20500 }], category: 'Owner draw - Sai' };
    const first = await run('sort_bank_line', args, 2);
    assert(first.needs_confirmation && first.over_fifty && /20,500\.00/.test(first.read_back), JSON.stringify(first));
    assert((await run('sort_bank_line', args, 2)).needs_confirmation, 'it cannot confirm itself');
    equal(await count(), 0);

    const wrong = { lines: [{ line: `b${line.id}`, amount: 2050 }], category: 'Owner draw - Sai' };
    await run('sort_bank_line', wrong, 3);
    assert(/Nothing was changed/.test((await run('sort_bank_line', wrong, 4)).error));
    equal(await count(), 0);

    await run('sort_bank_line', args, 5);
    const filed = await run('sort_bank_line', args, 6);
    assert(filed.ok, JSON.stringify(filed));
    equal((await client.query('SELECT category FROM expenses')).rows[0].category, 'Owner draw - Sai');

    assert((await run('undo_bank_sort', {}, 7)).ok);
    equal(await count(), 0);
    equal((await client.query('SELECT count(*)::int AS c FROM bank_activity')).rows[0].c, 1);
  } finally { done(); }
});
