// Backing HST out of sales that were saved with none: totals never move, the tax is carved out of the price,
// and running it twice changes nothing.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { planOne, previewHstBackout, applyHstBackout } from '../lib/hst-backout.js';

suite('hst back-out');

test('ONE INVOICE: THE TOTAL STAYS, THE SUBTOTAL FALLS, THE HST IS THE DIFFERENCE', () => {
  const p = planOne({ invoice: { total: 1130, subtotal: 1130, hst: 0 }, items: [{ id: 1, amount: 1130 }], order: null, orderItems: [] });
  equal(p.subtotal, 1000); equal(p.hst, 130); equal(p.total, 1130);
  const q = planOne({ invoice: { total: 1200, subtotal: 1200, hst: 0 }, items: [{ id: 1, amount: 1000 }, { id: 2, amount: 300 }, { id: 3, amount: -100 }] });
  equal(Math.round((q.lines.reduce((a, l) => a + l.now, 0) - q.subtotal) * 100), 0);
  equal(Math.round((q.subtotal + q.hst - 1200) * 100), 0);
});

test('AN INVOICE WHOSE LINES DO NOT ADD UP IS LEFT ALONE', () => {
  const p = planOne({ invoice: { total: 1000, subtotal: 1000, hst: 0 }, items: [{ id: 1, amount: 900 }] });
  assert(p.skip, 'skipped');
});

test('APPLY MOVES ONLY THE TAX, AND A SECOND RUN DOES NOTHING', async () => {
  const { done } = await withTestDb();
  try {
    const inv = (await query(`INSERT INTO invoices (number, email, name, status, subtotal, hst, total, created_at)
      VALUES ('INV-7001','a@b.ca','Buyer','paid',2260,0,2260,'2026-07-10 12:00-04') RETURNING id`)).rows[0];
    await query(`INSERT INTO invoice_items (invoice_id, description, amount) VALUES ($1,'Fridge',2000),($1,'Delivery',260)`, [inv.id]);
    await query(`INSERT INTO invoice_payments (invoice_id, amount, method, paid_at) VALUES ($1,2260,'Cash','2026-07-10')`, [inv.id]);
    const prev = await previewHstBackout();
    equal(prev.summary.invoices, 1); equal(prev.summary.hstAdded, 260);
    const r = await applyHstBackout({ by: 'test' });
    equal(r.done, 1); equal(r.failed.length, 0);
    const after = (await query(`SELECT subtotal, hst, total, tax_inclusive FROM invoices WHERE id=$1`, [inv.id])).rows[0];
    equal(Number(after.subtotal), 2000); equal(Number(after.hst), 260); equal(Number(after.total), 2260); assert(after.tax_inclusive);
    const paid = (await query(`SELECT SUM(amount) AS s FROM invoice_payments WHERE invoice_id=$1`, [inv.id])).rows[0];
    equal(Number(paid.s), 2260);
    const again = await applyHstBackout({ by: 'test' });
    equal(again.done, 0);
  } finally { await done(); }
});
