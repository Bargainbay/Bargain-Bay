// A bank deposit can be matched to a payment staff already recorded on an invoice. Matching changes nothing on
// the invoice, one payment backs at most one deposit, and ambiguous pairs are left for a person.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { scoreRecordedPayment, rankCandidates, autoMatchDeposits, confirmDeposit, recordDeposit, depositQueue } from '../lib/deposit-match.js';
import { bankReconciliation } from '../lib/bank-reconcile.js';

suite('deposit to recorded payment');

test('SAME AMOUNT A DAY APART IS A SURE MATCH; A DIFFERENT AMOUNT IS NOT A MATCH AT ALL', () => {
  const dep = { amountCents: 50000, receivedOn: '2026-10-11', sender: 'E-TRANSFER', memo: '' };
  const cand = { kind: 'payment', id: 1, ref: 'INV-1', name: 'Sam Buyer', owingCents: 50000, paidOn: '2026-10-10' };
  const ranked = rankCandidates(dep, [cand]);
  equal(ranked[0].confidence, 'sure');
  equal(scoreRecordedPayment(dep, { ...cand, owingCents: 49999 }).score, 0);
});

async function setup() {
  const inv = (await query(`INSERT INTO invoices (number,email,name,status,subtotal,hst,total) VALUES ('INV-8001','a@b.ca','Sam Buyer','paid',442.48,57.52,500) RETURNING id`)).rows[0];
  const pay = (await query(`INSERT INTO invoice_payments (invoice_id, amount, method, paid_at) VALUES ($1,500,'E-transfer','2026-10-10 12:00-04') RETURNING id`, [inv.id])).rows[0];
  return { inv, pay };
}

test('THE OBVIOUS ONE IS LINKED, THE INVOICE IS UNTOUCHED, AND THE PAYMENT CANNOT BACK A SECOND DEPOSIT', async () => {
  const { done } = await withTestDb();
  try {
    const { inv, pay } = await setup();
    await recordDeposit({ extId: 'plaid:a', receivedOn: '2026-10-11', amountCents: 50000, sender: 'E-TRANSFER', memo: '' });
    const plan = await autoMatchDeposits({ apply: false });
    equal(plan.found, 1);
    const r = await autoMatchDeposits({ apply: true, by: 'test' });
    equal(r.done, 1);
    const d = (await query(`SELECT status, matched_kind, matched_payment_id FROM bank_deposits WHERE ext_id='plaid:a'`)).rows[0];
    equal(d.status, 'matched'); equal(d.matched_kind, 'payment'); equal(Number(d.matched_payment_id), Number(pay.id));
    const after = (await query(`SELECT status, total FROM invoices WHERE id=$1`, [inv.id])).rows[0];
    equal(after.status, 'paid'); equal(Number(after.total), 500);
    await recordDeposit({ extId: 'plaid:b', receivedOn: '2026-10-12', amountCents: 50000, sender: 'E-TRANSFER', memo: '' });
    const b = (await query(`SELECT id FROM bank_deposits WHERE ext_id='plaid:b'`)).rows[0];
    let refused = '';
    try { await confirmDeposit(Number(b.id), { kind: 'payment', id: Number(pay.id), by: 'test' }); } catch (e) { refused = e.message; }
    assert(/already matched/.test(refused), 'second deposit refused: ' + refused);
    equal((await autoMatchDeposits({ apply: false })).found, 0);
  } finally { await done(); }
});

test('TWO DEPOSITS OF THE SAME AMOUNT AND ONE PAYMENT IS LEFT FOR A PERSON', async () => {
  const { done } = await withTestDb();
  try {
    await setup();
    await recordDeposit({ extId: 'plaid:c', receivedOn: '2026-10-11', amountCents: 50000, sender: 'E-TRANSFER', memo: '' });
    await recordDeposit({ extId: 'plaid:d', receivedOn: '2026-10-12', amountCents: 50000, sender: 'E-TRANSFER', memo: '' });
    equal((await autoMatchDeposits({ apply: false })).found, 0);
    const q = await depositQueue({ status: 'new' });
    assert(q.every((x) => x.suggestions.length >= 1), 'both still get the suggestion to look at');
  } finally { await done(); }
});

test('THE RECONCILIATION COUNTS WHAT IS STILL OPEN', async () => {
  const { done } = await withTestDb();
  try {
    await recordDeposit({ extId: 'plaid:e', receivedOn: '2026-10-11', amountCents: 12345, sender: 'E-TRANSFER', memo: '' });
    const r = await bankReconciliation({ from: '2026-08-01' });
    equal(r.open >= 1, true);
    equal(r.rows.find((m) => m.month === '2026-10').inUnmatched.n, 1);
  } finally { await done(); }
});
