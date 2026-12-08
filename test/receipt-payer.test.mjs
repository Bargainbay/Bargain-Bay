import { suite, test, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { createReceipt, correctPayer, listReceipts } from '../lib/receipts.js';

suite('receipt payer correction');

test('renames the payer without moving money or paid-back state', async () => {
  const t = await withTestDb();
  try {
    const id = await createReceipt({ date: '2026-01-05', vendor: 'Shop', total: 10, category: 'Fuel', paidWith: 'personal', paidBy: 'Smaple' });
    await correctPayer(id, 'Sample');
    const r = (await listReceipts()).find((x) => x.id === id);
    equal(r.paidBy, 'Sample');
    equal(r.total, 10);
    equal(r.reimburse, 'owed');
  } finally { await t.done(); }
});
