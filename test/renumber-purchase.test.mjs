import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { recordPurchaseInvoice, renumberPurchaseInvoice, listPurchaseInvoices } from '../lib/finance.js';

suite('renumber supplier invoice');

test('a re-written supplier invoice is renumbered, not recorded twice', async () => {
  const { done } = await withTestDb();
  try {
    const base = { vendor: 'SecondShop', invoiceDate: '2026-09-07', subtotal: 100, tax: 13, total: 113 };
    const a = await recordPurchaseInvoice({ ...base, invoiceNumber: 'A-1' });
    await recordPurchaseInvoice({ ...base, invoiceNumber: 'B-1' });
    await renumberPurchaseInvoice(a.id, 'A-2', 'Re-written.');
    const rows = await listPurchaseInvoices();
    equal(rows.length, 2);
    const r = rows.find((x) => x.id === a.id);
    equal(r.invoiceNumber, 'A-2');
    equal(r.invoiceDate, '2026-09-07');
    equal(r.note, 'Was A-1. Re-written.');
    for (const [id, num, want] of [[a.id, 'b-1', /already recorded/], [999, 'C', /No supplier invoice/]]) {
      const msg = await renumberPurchaseInvoice(id, num).then(() => '', (e) => e.message);
      assert(want.test(msg), msg);
    }
  } finally { done(); }
});
