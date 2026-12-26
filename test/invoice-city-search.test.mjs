// The invoice list finds a sale by where it went, not only by who bought it.
import { suite, test, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { listInvoices } from '../lib/invoices.js';

suite('invoice search — city and address');

test('MATCHES THE INVOICE ADDRESS AND THE ORDER ADDRESS', async () => {
  const { done } = await withTestDb();
  try {
    await listInvoices({}); // creates the invoice columns
    await query(`INSERT INTO invoices (number, email, name, status, total, city)
                 VALUES ('INV-1', 'a@example.com', 'A', 'open', 10, 'Whitby')`);
    const o = await query(`INSERT INTO orders (order_number, email, name, status, subtotal, hst, total, city, delivery_method)
                 VALUES ('BB-1', 'b@example.com', 'B', 'confirmed', 10, 0, 10, 'Ajax', 'delivery') RETURNING id`);
    await query(`INSERT INTO invoices (number, email, name, status, total, order_id)
                 VALUES ('INV-2', 'b@example.com', 'B', 'open', 10, $1)`, [o.rows[0].id]);

    const whitby = await listInvoices({ q: 'whitby' });
    equal(whitby.invoices.map((i) => i.number).join(), 'INV-1');
    equal(whitby.total, 1);
    const ajax = await listInvoices({ q: 'Ajax' });
    equal(ajax.invoices.map((i) => i.number).join(), 'INV-2');
    equal(ajax.invoices[0].city, 'Ajax');
  } finally {
    done();
  }
});
