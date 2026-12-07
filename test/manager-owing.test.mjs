// "How much is overdue" must be what is still owing, whichever way it is asked.
//
// Found on a practice call: the opening line said $4,930 and the snapshot said
// $5,430, because the snapshot counted a deposit already paid.
//
// Rows are written directly: creating an invoice through lib/invoices relies on
// a once-per-process schema step that an earlier test file has already used up.
import { suite, test, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { businessSnapshot } from '../lib/manager-actions.js';

suite('manager — overdue means still owing');

test('a deposit already paid is not counted as overdue', async () => {
  const { done } = await withTestDb();
  try {
    const { rows: [inv] } = await query(
      `INSERT INTO invoices (number, name, email, subtotal, hst, total, status, due_date)
       VALUES ('INV-9001', 'Pat', 'pat@example.com', 1000, 0, 1000, 'partial', current_date - 5) RETURNING id`);
    await query(`INSERT INTO invoice_payments (invoice_id, amount, method) VALUES ($1, 500, 'cash')`, [inv.id]);
    const snap = await businessSnapshot();
    equal(snap.receivables.overdueTotal, 500);
    equal(snap.receivables.overdueInvoices, 1);
  } finally {
    done();
  }
});
