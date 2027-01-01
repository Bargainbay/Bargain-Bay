import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';

suite('a Vesta item typed onto a sale (no SKU)');

test('it asks for a cost, not for a unit, and the typed cost lands on the invoice and order', async () => {
  const db = await withTestDb();
  try {
    const { checkSaleIntegrity } = await import('../lib/sale-integrity.js');
    const { needsPersonLines, setLineCostByHand } = await import('../lib/cost-audit.js');
    await db.client.query('ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cost numeric(10,2)');
    const { rows: [o] } = await db.client.query(
      "INSERT INTO orders (order_number, email, status, subtotal, hst, total) VALUES ('BB-1', 'a@b.ca', 'confirmed', 550, 71.5, 621.5) RETURNING id");
    await db.client.query("INSERT INTO order_items (order_id, title, price) VALUES ($1, 'Vesta Copenhagen 36BSS', 550)", [o.id]);
    const { rows: [i] } = await db.client.query(
      "INSERT INTO invoices (number, email, status, subtotal, hst, total, order_id) VALUES ('INV-1', 'a@b.ca', 'paid', 550, 71.5, 621.5, $1) RETURNING id", [o.id]);
    await db.client.query("INSERT INTO invoice_items (invoice_id, description, amount, kind) VALUES ($1, 'Vesta Copenhagen 36BSS', 550, 'unit')", [i.id]);

    const r = await checkSaleIntegrity({ fillCosts: false, since: '2000-01-01' });
    equal(r.problems.filter((p) => p.kind === 'noUnit').length, 0);
    equal(r.problems.filter((p) => p.kind === 'noCost').length, 1);

    const { lines } = await needsPersonLines({ read: async () => new Map() });
    equal(lines.length, 1);
    const saved = await setLineCostByHand({ lineId: lines[0].id, cost: '409.99' });
    equal(saved.orderLines, 1);
    const { rows } = await db.client.query('SELECT cost FROM order_items WHERE order_id = $1', [o.id]);
    assert(Number(rows[0].cost) === 409.99, 'order line carries the cost');
    equal((await checkSaleIntegrity({ fillCosts: false, since: '2000-01-01' })).problems.length, 0);
  } finally { db.done(); }
});

test('editing the sale without costs keeps them; an edit that sends one corrects it', async () => {
  const db = await withTestDb();
  try {
    const { updateInvoice } = await import('../lib/invoices.js');
    const { fromInvoice } = await import('../lib/invoice-lines.js');
    equal(fromInvoice([{ description: 'x', amount: 5, kind: 'unit', cost: '539.99' }])[0].cost, '539.99');
    await db.client.query('ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cost numeric(10,2)');
    const { rows: [i] } = await db.client.query(
      "INSERT INTO invoices (number, email, status, subtotal, hst, total) VALUES ('INV-2', 'a@b.ca', 'open', 550, 71.5, 621.5) RETURNING id");
    await db.client.query("INSERT INTO invoice_items (invoice_id, description, amount, kind, cost) VALUES ($1, 'Vesta Copenhagen 36BSS', 550, 'unit', 539.99)", [i.id]);
    const cost = async () => Number((await db.client.query('SELECT cost FROM invoice_items WHERE invoice_id = $1', [i.id])).rows[0].cost);
    const line = { description: 'Vesta Copenhagen 36BSS', amount: 550, kind: 'unit' };
    await updateInvoice(i.id, { items: [line], addHst: true });
    equal(await cost(), 539.99);
    await updateInvoice(i.id, { items: [{ ...line, cost: '469.99' }], addHst: true });
    equal(await cost(), 469.99);
  } finally { db.done(); }
});
