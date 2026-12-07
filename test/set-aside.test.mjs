import assert from 'node:assert/strict';
import { test } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { setAsideSkus } from '../lib/rep-holds.js';

test('only a long admin hold takes a unit out of the ad catalogue', async () => {
  const { client, done } = await withTestDb();
  try {
    await client.query(
      `INSERT INTO reservations (sku, order_id, expires_at, held_by) VALUES
        ('PRIZE', NULL, now() + interval '60 days', 'admin@example.test'),
        ('REPHOLD', NULL, now() + interval '47 hours', 'rep@example.test'),
        ('CHECKOUT', NULL, now() + interval '60 days', NULL)`);
    assert.deepEqual([...(await setAsideSkus())], ['PRIZE']);
  } finally { done(); }
});
