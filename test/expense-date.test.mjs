// A date a person set on a bank line survives the bank sending it again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withTestDb } from './db.mjs';
import { upsertExpense, updateExpense } from '../lib/finance.js';

test('a moved bank line stays moved; an untouched one follows the bank', async () => {
  const { client, done } = await withTestDb();
  try {
    const send = (extId, incurredOn) => upsertExpense({ incurredOn, vendor: 'SEND E-TFR', amount: 50, extId, source: 'plaid' });
    const row = async (extId) => (await client.query(
      `SELECT id, to_char(incurred_on,'YYYY-MM-DD') AS d FROM expenses WHERE ext_id = $1`, [extId])).rows[0];
    await send('plaid:a', '2026-11-30');
    await send('plaid:b', '2026-11-30');
    await updateExpense((await row('plaid:a')).id, { incurredOn: '2026-11-29' });
    // Saving the same date is not a decision.
    await updateExpense((await row('plaid:b')).id, { incurredOn: '2026-11-30' });
    await send('plaid:a', '2026-11-30');
    await send('plaid:b', '2026-12-01');
    assert.equal((await row('plaid:a')).d, '2026-11-29');
    assert.equal((await row('plaid:b')).d, '2026-12-01');
  } finally { done(); }
});
