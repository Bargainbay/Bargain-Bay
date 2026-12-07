// A bank payment tied to what it paid for: marked paid only when covered, dated to the money, and reversible.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { upsertExpense, updateExpense } from '../lib/finance.js';
import { recordConsignmentUnit } from '../lib/consignment.js';
import { applyPayment, unapplyPayment, releaseOrphans, paymentDetail } from '../lib/payment-apply.js';

const pay = async (extId, day, amount, category = 'Supplier Payment - Abi') => {
  await upsertExpense({ incurredOn: day, category, vendor: 'ABITECH', amount, tax: null, extId, source: 'plaid', catSource: 'manual' });
  return (await query('SELECT id FROM expenses WHERE ext_id = $1', [extId])).rows[0].id;
};
const unit = async (sku, cost) => {
  await query(`INSERT INTO products (sku, title, price, sold_at) VALUES ($1,$1,100,'2026-11-01')`, [sku]);
  await recordConsignmentUnit({ sku, vendor: 'Abi', cost });
};
const state = async (sku) => (await query(`SELECT to_char(paid_on,'YYYY-MM-DD') AS d, paid_amount AS a FROM consignment_units WHERE sku = $1`, [sku])).rows[0];
const refuses = async (fn, re) => { try { await fn(); } catch (e) { assert(re.test(e.message), e.message); return; } assert(false, 'should have refused'); };

suite('applying supplier payments');

test('ONE PAYMENT COVERS SEVERAL THINGS; EACH IS PAID ONLY WHEN COVERED, ON THE BANK DATE', async () => {
  const { done } = await withTestDb();
  try {
    await unit('VD-A', 700); await unit('VD-B', 900);
    await query(`INSERT INTO purchase_invoices (vendor, invoice_number, invoice_date, subtotal, tax, total) VALUES ('SecondShop','PS-1','2026-11-02',100,13,113)`);
    const inv = String((await query('SELECT id FROM purchase_invoices')).rows[0].id);
    const first = await pay('p1', '2026-11-10', 1113);
    const d = await paymentDetail(first);
    equal(d.targets.length, 3);
    equal(d.targets[0].sameSupplier, true);
    await applyPayment({ expenseId: first, picks: [{ type: 'unit', id: 'VD-A', amount: 700 }, { type: 'invoice', id: inv, amount: 113 }, { type: 'unit', id: 'VD-B', amount: 300 }] });
    equal((await state('VD-A')).d, '2026-11-10');
    equal((await state('VD-B')).d, null, 'part paid stays owing');
    equal((await query('SELECT paid_at FROM purchase_invoices')).rows[0].paid_at != null, true);
    const second = await pay('p2', '2026-11-20', 600);
    await applyPayment({ expenseId: second, picks: [{ type: 'unit', id: 'VD-B', amount: 600 }] });
    equal((await state('VD-B')).d, '2026-11-20');
    equal(Number((await state('VD-B')).a), 900);
  } finally { done(); }
});

test('NOTHING IS OVERPAID, AND A LINE THAT STOPS BEING A SUPPLIER PAYMENT LETS GO', async () => {
  const { done } = await withTestDb();
  try {
    await unit('VD-A', 700); await unit('VD-B', 900);
    await query(`UPDATE consignment_units SET paid_on = '2026-11-01' WHERE sku = 'VD-A'`);
    const id = await pay('p1', '2026-11-10', 1000);
    await refuses(() => applyPayment({ expenseId: id, picks: [{ type: 'unit', id: 'VD-A', amount: 800 }] }), /left to pay/);
    await refuses(() => applyPayment({ expenseId: id, picks: [{ type: 'unit', id: 'VD-A', amount: 700 }, { type: 'unit', id: 'VD-B', amount: 900 }] }), /more than this payment/);
    // Marked paid by hand earlier: linking it moves the date to the real one.
    await applyPayment({ expenseId: id, picks: [{ type: 'unit', id: 'VD-A', amount: 700 }] });
    equal((await state('VD-A')).d, '2026-11-10');
    await updateExpense(id, { category: 'Wages' });
    equal((await releaseOrphans()).removed, 1);
    equal((await state('VD-A')).d, null);
  } finally { done(); }
});

test('TAKING A LINK OFF REOPENS WHAT IT PAID', async () => {
  const { done } = await withTestDb();
  try {
    await unit('VD-A', 700);
    const id = await pay('p1', '2026-11-10', 700);
    await applyPayment({ expenseId: id, picks: [{ type: 'unit', id: 'VD-A', amount: 700 }] });
    await unapplyPayment((await paymentDetail(id)).applications[0].id);
    equal((await state('VD-A')).d, null);
  } finally { done(); }
});
