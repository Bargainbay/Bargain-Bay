// A money-only refund can be taken back: the invoice, the order and the store credit all return to
// where they were, and it is refused once the credit has been spent.
import { suite, test, assert, equal } from './_harness.mjs';
import { sharedCheckoutDb } from './shared-checkout-db.mjs';
import { query, withTransaction } from '../lib/db.js';
import { getStoreCredit, spendStoreCredit } from '../lib/store-credit.js';
import { createAndSendInvoice, recordInvoicePayment, refundInvoiceAmount, cancelAmountRefund } from '../lib/invoices.js';

suite('cancelling an amount refund');

const make = async () => {
  const inv = await createAndSendInvoice({
    name: 'Pat Buyer', email: 'pat@example.com', items: [{ description: 'Delivery', amount: 1000, kind: 'service' }],
    addHst: true, sendEmail: false, createdBy: { email: 'rep@rssolutions.ca', name: 'Rep' }
  });
  await recordInvoicePayment(inv.id, { amount: 1130, method: 'etransfer' });
  return inv;
};
const state = async (id) => {
  const { rows } = await query(
    `SELECT i.status, i.refund_total, o.subtotal, o.hst, o.total FROM invoices i JOIN orders o ON o.id = i.order_id WHERE i.id = $1`, [id]);
  return Object.values(rows[0]).join('|');
};
const refundId = async (id) => (await query('SELECT id FROM invoice_refunds WHERE invoice_id = $1', [id])).rows[0].id;

test('CANCELLING PUTS THE INVOICE, ORDER AND CREDIT BACK', async () => {
  await sharedCheckoutDb();
  const inv = await make();
  const before = await state(inv.id);
  const r = await refundInvoiceAmount(inv.id, { amount: 500, asCredit: true });
  const id = await refundId(inv.id);
  const out = await cancelAmountRefund(inv.id, id, { by: 'owner@x.ca' });
  equal(out.orderAdjusted, true);
  equal(await state(inv.id), before);
  equal((await getStoreCredit(r.storeCredit.code)).balance, 0);
  let again = '';
  try { await cancelAmountRefund(inv.id, id); } catch (e) { again = e.message; }
  assert(/not on this invoice/.test(again), again);
});

test('A SPENT CREDIT CANNOT BE CANCELLED, AND NOTHING CHANGES', async () => {
  await sharedCheckoutDb();
  const inv = await make();
  const r = await refundInvoiceAmount(inv.id, { amount: 200, asCredit: true });
  await withTransaction((c) => spendStoreCredit(c, r.storeCredit.code, 50));
  const before = await state(inv.id);
  let refused = '';
  try { await cancelAmountRefund(inv.id, await refundId(inv.id)); } catch (e) { refused = e.message; }
  assert(/already been used/.test(refused), refused);
  equal(await state(inv.id), before);
  equal((await getStoreCredit(r.storeCredit.code)).balance, 150);
});
