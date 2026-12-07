// A refurbished unit picked onto an invoice starts at 3 months, not a year.
import { suite, test, equal } from './_harness.mjs';
import { defaultWarrantyMonths } from '../lib/constants.js';
import { stockForInvoicing } from '../lib/stock-reconcile.js';

suite('invoice warranty');

test('refurbished and its old name get 3 months; every other condition a year', () => {
  for (const c of ['Refurbished', ' refurbished ', 'Used']) equal(defaultWarrantyMonths(c), 3, c);
  for (const c of ['New in Box', 'New Open Box', 'New Scratch & Dent', 'Like New', '', null]) equal(defaultWarrantyMonths(c), 12, String(c));
});

test('the invoice stock list carries each unit\u2019s term', async () => {
  const list = await stockForInvoicing({ catalog: [
    { id: 'R1', make: 'LG', model: 'A', price: 100, condition: 'Refurbished' },
    { id: 'N1', make: 'LG', model: 'B', price: 100, condition: 'New Scratch & Dent' }
  ] });
  equal(list.find((u) => u.id === 'R1').warrantyMonths, 3);
  equal(list.find((u) => u.id === 'N1').warrantyMonths, 12);
});
