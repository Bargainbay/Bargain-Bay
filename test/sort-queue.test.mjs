// The one sorting list: both queues in it, honest suggestions, and an undo that really puts a transfer back.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { upsertExpense } from '../lib/finance.js';
import { recordActivity } from '../lib/bank-activity.js';
import { sortQueue, sortItems, undoSort, nameItems } from '../lib/sort-queue.js';
import { cleanBankText, transferTag, supplierCategoryFor, suggestFor } from '../lib/sort-suggest.js';
import { candidateNames } from '../lib/interac-names.js';

const transfer = (id, over = {}) => recordActivity({
  extId: `plaid:${id}`, date: '2026-11-30', amount: -6389.04, pending: false, name: null,
  description: 'View more SEND E-TFR ***KSu SUPP View more SEND E-TFR ***KSu SUPP', memo: null, category: 'TRANSFER_OUT',
  accountLabel: 'Chequing ····1234', counterparty: null, ...over
});

suite('sorting money');

test('TD\'S DOUBLED "VIEW MORE" TEXT IS CLEANED, AND THE SENDER\'S TAG IS READ', () => {
  const t = cleanBankText('View more SEND E-TFR ***KSu SUPP View more SEND E-TFR ***KSu SUPP');
  equal(t, 'SEND E-TFR ***KSu SUPP');
  equal(transferTag(t), 'SUPP');
  equal(transferTag('SEND E-TFR ***hPn'), '');
  equal(suggestFor({ named: true, who: 'Ravi', bankDesc: '', current: '' }, { category: 'Receipt payback', count: 3, total: 10 }), null, 'mixed history says nothing');
  equal(supplierCategoryFor('SECONDSHOP INC.', ['Supplier Payment - Other', 'Supplier Payment Secondshop']), 'Supplier Payment Secondshop');
});

test('BOTH QUEUES ARE IN ONE LIST; UNNAMED TRANSFERS ARE ONLY PILED BY THE TAG THE SENDER TYPED', async () => {
  const { done } = await withTestDb();
  try {
    await transfer('a', { description: 'SEND E-TFR ***hPn', amount: -1000 });
    await transfer('b', { description: 'SEND E-TFR ***G4g', amount: -100 });
    await transfer('s1', { description: 'SEND E-TFR ***aaa SALA', amount: -300 });
    await transfer('s2', { description: 'SEND E-TFR ***bbb SALA', amount: -400 });
    await transfer('in', { amount: 500 });
    await transfer('p', { pending: true });
    await upsertExpense({ incurredOn: '2026-11-27', category: 'Tools / supplies', vendor: 'Tesco', amount: 200, tax: null, extId: 'plaid:t', source: 'plaid', catSource: 'guess' });
    const q = await sortQueue();
    equal(q.cards.length, 4);
    equal(q.cards.filter((c) => c.kind === 'bank').length, 3);
    equal(q.cards.find((c) => c.items.length === 2).suggest.category, 'Wages');
    equal(q.cards[3].suggest.category, 'Tools / supplies');
  } finally { done(); }
});

test('SORTING A TRANSFER MAKES IT AN EXPENSE AND UNDO PUTS IT BACK IN THE QUEUE', async () => {
  const { done } = await withTestDb();
  try {
    await transfer('s', { counterparty: null });
    const { rows } = await query('SELECT id FROM bank_activity');
    await nameItems({ items: [{ kind: 'bank', id: rows[0].id }], name: 'SECONDSHOP INC.' });
    const r = await sortItems({ items: [{ kind: 'bank', id: rows[0].id }], category: 'Supplier Payment - Other', by: 'a@b.test' });
    equal(r.count, 1);
    equal((await query('SELECT count(*)::int AS c FROM bank_activity')).rows[0].c, 0);
    equal((await query('SELECT category FROM expenses')).rows[0].category, 'Supplier Payment - Other');
    await undoSort(r.undo);
    equal((await query('SELECT count(*)::int AS c FROM expenses')).rows[0].c, 0);
    const back = (await query(`SELECT amount, who_override, to_char(activity_date,'YYYY-MM-DD') AS d FROM bank_activity`)).rows[0];
    equal(Number(back.amount), -6389.04); equal(back.who_override, 'SECONDSHOP INC.'); equal(back.d, '2026-11-30');
  } finally { done(); }
});

test('CHECKING A GUESS CAN BE UNDONE TOO, AND UNDO CANNOT DELETE SOMETHING ELSE', async () => {
  const { done } = await withTestDb();
  try {
    await upsertExpense({ incurredOn: '2026-11-27', category: 'Other', vendor: 'Esso', amount: 100, tax: null, extId: 'plaid:e', source: 'plaid', catSource: 'guess' });
    const id = (await query('SELECT id FROM expenses')).rows[0].id;
    const r = await sortItems({ items: [{ kind: 'expense', id }], category: 'Fuel' });
    await undoSort(r.undo);
    const e = (await query('SELECT category, reviewed_at FROM expenses')).rows[0];
    equal(e.category, 'Other'); equal(e.reviewed_at, null);
    let threw = false;
    try { await undoSort({ bank: [{ extId: 'plaid:e', date: '2026-11-27', amount: -100 }] }); } catch { threw = true; }
    assert(threw, 'a line nobody sorted is not removed');
    equal((await query('SELECT count(*)::int AS c FROM expenses')).rows[0].c, 1);
  } finally { done(); }
});

test('AMBIGUOUS E-TRANSFERS OFFER EVERY POSSIBLE NAME, WITHOUT CHOOSING ONE', () => {
  const at = Date.parse('2026-10-28T15:00:00Z');
  const names = candidateNames([{ amountCents: 10000, name: 'A', at }, { amountCents: 10000, name: 'B', at }], [{ id: 'b1', grossCents: 10000, date: '2026-10-28' }]);
  equal(names.b1.join(), 'A,B');
});
