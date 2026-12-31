// Bulk quotes: a line can be for many of one appliance (builders).
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { groupInvoiceLines } from '../lib/group-lines.js';
import { createAndSendQuote, getQuoteByNumber, convertQuoteToInvoice, quotePreTaxLines, updateQuote, quoteLineCosts } from '../lib/quotes.js';

suite('quotes - quantity');

test('totals multiply by quantity, and conversion raises one line per appliance to the cent', async () => {
  const { client, done } = await withTestDb();
  try {
    const q = await createAndSendQuote({
      name: 'Builder', email: 'builder@example.ca', bundlePct: 7,
      items: [
        { description: 'Fridge', amount: 799.99, retail: 1299, qty: 30 },
        { description: 'Range', amount: 650, qty: 3 },
        { description: 'Hood', amount: 100 }
      ]
    });
    const stored = await getQuoteByNumber(q.number);
    equal(stored.items.map((i) => i.qty).join(), '30,3,1');
    equal(Number(stored.subtotal), 26049.7);
    equal(Number(stored.retail_subtotal), 38970);
    const inv = await convertQuoteToInvoice(stored.id, { email: 'a@b.ca', name: 'A' }, { phone: '416-555-0123' });
    equal(inv.lines, 34);
    const { rows } = await client.query('SELECT COUNT(*)::int AS n, SUM(amount) AS s FROM invoice_items WHERE invoice_id = $1', [inv.invoiceId]);
    equal(rows[0].n, 34);
    equal(Number(rows[0].s), Number(stored.bundle_price));
  } finally { await done(); }
});

test('one unit in stock cannot be quoted twice', async () => {
  const { done } = await withTestDb();
  try {
    let msg = '';
    await createAndSendQuote({ email: 'b@example.ca', items: [{ description: 'Fridge', amount: 500, sku: 'SS-1-001', qty: 2 }] })
      .catch((e) => { msg = e.message; });
    assert(/quantity has to be 1/.test(msg), msg);
  } finally { await done(); }
});

test('price checks see the price of ONE appliance', () => {
  const [line] = quotePreTaxLines([{ description: 'Fridge', amount: 500, qty: 20 }]);
  equal(line.amount, 500);
});

test('a Vesta model (ordered in) can be quoted and invoiced in quantity', async () => {
  const { done } = await withTestDb();
  try {
    const q = await createAndSendQuote({ email: 'c@example.ca', items: [{ description: 'Vesta hood', amount: 300, sku: 'VS-123', qty: 4 }] });
    const stored = await getQuoteByNumber(q.number);
    const inv = await convertQuoteToInvoice(stored.id, { email: 'a@b.ca', name: 'A' }, { phone: '416-555-0123' });
    equal(inv.lines, 4);
  } finally { await done(); }
});

test('the invoice shows a bulk order as one line, adding to the same total', () => {
  const fridge = { description: 'Fridge', kind: 'unit', sku: null };
  const rows = groupInvoiceLines([
    ...Array.from({ length: 20 }, () => ({ ...fridge, amount: 720 })),
    { description: 'Range', kind: 'unit', amount: 650 },
    { description: 'Delivery', kind: 'service', amount: 80 },
    { description: 'Delivery', kind: 'service', amount: 80 }
  ]);
  equal(rows.map((r) => r.qty).join(), '20,1,1,1');
  equal(rows[0].amount, 14400);
  equal(rows[0].each, 720);
});

test('lines a penny apart group without claiming a unit price; different prices stay apart', () => {
  const line = (amount) => ({ description: 'Fridge', amount });
  const rows = groupInvoiceLines([line(743.99), line(744), line(743.99), line(500)]);
  equal(rows.map((r) => r.qty).join(), '3,1');
  equal(rows[0].amount, 2231.98);
  equal(rows[0].each, null);
});

test('our cost is kept per line, carried to the invoice, and never in the customer read', async () => {
  const { client, done } = await withTestDb();
  try {
    const q = await createAndSendQuote({ email: 'd@example.ca', items: [{ description: 'Fridge', amount: 800, cost: '500', qty: 3 }] });
    const stored = await getQuoteByNumber(q.number);
    equal(stored.items[0].cost, undefined);
    equal((await quoteLineCosts(stored.id)).join(), '500');
    // An edit by somebody who can't see cost leaves it alone.
    await updateQuote(stored.id, { email: 'd@example.ca', items: [{ description: 'Fridge', amount: 790, qty: 3 }], canSetCost: false, sendEmail: false });
    equal((await quoteLineCosts(stored.id)).join(), '500');
    const inv = await convertQuoteToInvoice(stored.id, { email: 'a@b.ca', name: 'A' }, { phone: '416-555-0123' });
    const { rows } = await client.query('SELECT SUM(cost) AS c FROM invoice_items WHERE invoice_id = $1', [inv.invoiceId]);
    equal(Number(rows[0].c), 1500);
  } finally { await done(); }
});
