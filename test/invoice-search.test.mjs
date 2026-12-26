import { suite, test, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { createAndSendInvoice, listInvoices } from '../lib/invoices.js';

suite('invoice search');

test('a model number never matches a phone by its digits; a phone still does', async () => {
  const db = await withTestDb();
  try {
    const made = await createAndSendInvoice({ name: 'Phone Buyer', email: 'phone@example.test', phone: '4165551522', sendEmail: false, addHst: true,
      items: [{ description: 'Delivery', amount: 50, kind: 'service' }] });
    const finds = async (q) => (await listInvoices({ q })).invoices.some((i) => i.number === made.number);
    assert(!(await finds('MLTE52M2BGG')));
    for (const q of ['4165551522', '(416) 555-1522', '555 1522', '1522']) assert(await finds(q), q);
  } finally { db.done(); }
});
