// What leads on the storefront, how the shop pages split, and what the chat is told is for sale.
import { suite, test, equal, assert } from './_harness.mjs';
import { readyFirst, newestModels, groupByModel, shelfOf } from '../lib/group-units.js';
import { pageList } from '../lib/paging.js';
import { chatCatalogue } from '../lib/chat-catalog.js';
import { smsHref, SALES_PHONE_TEL } from '../lib/constants.js';
import { validateVisit, requestVisit } from '../lib/visit-requests.js';
import { upsertCustomer } from '../lib/customers.js';
import { query } from '../lib/db.js';
import { withTestDb } from './db.mjs';

const u = (id, extra = {}) => ({ id, make: 'LG', model: id, title: `Unit ${id}`, category: 'Range', condition: 'Like New', price: 500, compareAt: 900, ...extra });
const soon = { eta: '2026-12-01', label: 'Coming soon · arriving Tue, Dec 1' };

suite('Shop shelves');

test('each unit sits on one shelf', () => {
  equal(shelfOf(u('A')), 'now');
  equal(shelfOf(u('B', { comingSoon: soon })), 'soon');
  equal(shelfOf(u('VS-1')), 'vesta');
});

test('stock that is here leads new arrivals, even when a truck on the way is newer', () => {
  const units = [u('OLD'), u('NEW'), u('VS-9'), u('TRUCK', { comingSoon: soon })];
  equal(newestModels(units, 4).map((g) => g.rep.id).join(), 'NEW,OLD,TRUCK,VS-9');
  equal(readyFirst(groupByModel(units)).map((g) => g.rep.id).join(), 'OLD,NEW,TRUCK,VS-9');
});

test('page numbers keep the ends and mark the gaps', () => {
  equal(JSON.stringify(pageList(1, 1)), '[1]');
  equal(JSON.stringify(pageList(1, 6)), '[1,2,null,6]');
  equal(JSON.stringify(pageList(4, 6)), '[1,2,3,4,5,6]');
});

test('the chat is given live units, with the ones on the way kept apart', async () => {
  const text = await chatCatalogue({ read: async () => [u('A'), u('B', { comingSoon: soon, cost: 123 })] });
  assert(text.includes('1 units in stock now'));
  assert(text.indexOf('[A]') < text.indexOf('COMING SOON — 1'));
  assert(text.indexOf('[B]') > text.indexOf('COMING SOON — 1'));
  assert(!text.includes('123'), 'no cost');
});

test('an unreadable stock list is never reported as an empty shop', async () => {
  const text = await chatCatalogue({ read: async () => { throw new Error('down'); } });
  assert(text.includes('cannot be read'));
});

test('the text link carries the number and the message', () => {
  equal(smsHref('Hi & bye'), `sms:${SALES_PHONE_TEL}?&body=Hi%20%26%20bye`);
});

test('a visit needs a name, a real phone and a listed time', () => {
  const slots = [{ value: '2026-12-01T10:00', label: 'x' }];
  const ok = { name: 'Sam', phone: '(647) 555-0134', slot: '2026-12-01T10:00' };
  equal(validateVisit(ok, slots).ok, true);
  equal(validateVisit({ ...ok, phone: '123' }, slots).ok, false);
  equal(validateVisit({ ...ok, slot: '2026-12-01T03:00' }, slots).ok, false);
  equal(validateVisit({ ...ok, email: 'nope' }, slots).ok, false);
});

test('a visit request becomes one follow-up, without rewriting a customer on file', async () => {
  const { done } = await withTestDb();
  try {
    const existing = await upsertCustomer({ name: 'Real Name', phone: '6475550134' });
    const mails = [];
    const send = async (m) => { mails.push(m); return { ok: true }; };
    const slots = [{ value: '2026-12-01T10:00', label: 'x' }];
    const body = { name: 'Someone Else', phone: '(647) 555-0134', slot: '2026-12-01T10:00', sku: 'A1' };
    const r = await requestVisit({ body }, { send, slots });
    equal(r.ok, true);
    const { rows } = await query(`SELECT t.title, t.customer_id, c.name FROM customer_tasks t JOIN customers c ON c.id = t.customer_id`);
    equal(rows.length, 1);
    equal(rows[0].customer_id, existing);
    equal(rows[0].name, 'Real Name');
    equal(mails.length, 1);
    for (let i = 0; i < 2; i++) await requestVisit({ body }, { send, slots });
    equal((await requestVisit({ body }, { send, slots })).ok, false, 'fourth in an hour');
    equal((await requestVisit({ body: { ...body, website: 'spam' } }, { send, slots })).ok, true);
    equal(mails.length, 3, 'the bot sent nothing');
  } finally { done(); }
});
