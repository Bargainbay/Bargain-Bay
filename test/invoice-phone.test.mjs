import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { phoneProblem, contactPhoneProblem } from '../lib/constants.js';
import { createAndSendQuote, getQuoteByNumber, convertQuoteToInvoice } from '../lib/quotes.js';

suite('invoice phone numbers');

test('blank and short numbers are refused, any spelling of a full one passes', () => {
  for (const bad of ['', null, '555-0123', 'n/a']) assert(phoneProblem(bad), String(bad));
  for (const ok of ['4165550123', '(416) 555-0123', '+1 416 555 0123']) equal(phoneProblem(ok), '');
});

test('a quote with no number on file cannot become an invoice until one is given', async () => {
  await withTestDb(async () => {
    const q = await createAndSendQuote({ name: 'A', email: 'nophone@b.ca', items: [{ description: 'Fridge', amount: 500 }], addHst: true, sendEmail: false });
    const stored = await getQuoteByNumber(q.number);
    let code = null;
    try { await convertQuoteToInvoice(stored.id, { email: 'a@b.ca' }); } catch (e) { code = e.code; }
    equal(code, 'PHONE_REQUIRED');
    assert((await convertQuoteToInvoice(stored.id, { email: 'a@b.ca' }, { phone: '416-555-0123' })).number);
  });
});

test('website orders, offers and quote requests ask the customer for a full number', () => {
  assert(contactPhoneProblem('') && contactPhoneProblem('12345'));
  equal(contactPhoneProblem('416 555 0123'), '');
});
