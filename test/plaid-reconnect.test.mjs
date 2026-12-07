// Signing in to the bank again must keep the connection exactly where it was: a reset cursor re-reads
// history in "details only" mode, and the lines missed while it was broken would never be imported.
import { suite, test, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { getSetting, setSetting } from '../lib/settings.js';
import { plaidReconnected, plaidStatus } from '../lib/plaid.js';

suite('signing in to the bank again');

test('IT CLEARS THE FLAG AND KEEPS THE TOKEN, THE CURSOR AND THE DETAIL VERSION', async () => {
  const { done } = await withTestDb();
  try {
    const td = { itemId: 'item-td', accessToken: 'tok', institution: 'TD Canada Trust', cursor: 'c-42', detailsV: 3, needsReauth: true };
    await setSetting('plaid_items', [td]);
    equal((await plaidStatus()).institutions[0].needsReauth, true);
    await plaidReconnected('item-td');
    const [after] = await getSetting('plaid_items', []);
    equal(after.needsReauth, false);
    equal(after.cursor, 'c-42');
    equal(after.accessToken, 'tok');
    equal(after.detailsV, 3);
  } finally { done(); }
});
