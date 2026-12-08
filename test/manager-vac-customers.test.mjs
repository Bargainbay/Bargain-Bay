// Standing in with customers and prices: complaints, client emails, quoting,
// haggling, warranty visits, plan changes, supplier lots, markdowns, promotions.
// No network: the tracker and Gmail are passed in and fetch is stubbed.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { ensurePartSchema, addPart } from '../lib/parts.js';
import { ensureConsignmentSchema, recordConsignmentUnit } from '../lib/consignment.js';
import { ensureCouponSchema } from '../lib/coupons.js';
import { runToolVM } from '../lib/manager-mandate.js';
import {
  TOOLS_VC, NAMES_VC, GATED_VC, JOBS_VC, PLANS_VC, runToolVC, readBackVC, precheckVC, isSensitive
} from '../lib/manager-vac-customers.js';

suite('manager — standing in with customers');

const now = new Date('2026-12-20T15:00:00Z');
const ago = (days) => new Date(now.getTime() - days * 86400_000).toISOString().slice(0, 10);
const row = (sku, o = {}) => ({ sku, dateReceived: ago(100), model: 'LRFCS2503S', make: 'LG', category: 'Refrigerator', status: 'Tested Working', cost: '400', price: '1000', retail: '2000', ...o });
let ROWS = [];
const mails = [];
const sent = [];
const gmail = {
  gmailConfigured: () => true, inboxes: () => ['desk@example.com'],
  listRecent: async () => ({ emails: [{ id: 'm1', threadId: 't1', from: 'Pat <pat@client.ca>', subject: 'Question', date: now.toISOString() }] }),
  readEmail: async () => ({ threadId: 't1', from: 'Pat <pat@client.ca>', subject: 'Question', body: GMAIL.body, messageId: '<a>', references: '' }),
  sendEmail: async (box, m) => { sent.push(m); return { ok: true }; }
};
const GMAIL = { body: 'What time can the truck load tomorrow?' };

const owner = (extra = {}) => ({ caller: 'Owner', now, readTracker: async () => ROWS, gmail, saveDraft: async () => ({ ok: true }), callId: 1, dept: 'gm', ...extra });
const staff = (extra = {}) => owner({ caller: 'Ravi', ...extra });
const ask = (report, input = {}, ctx = owner()) => runToolVC('cover_customers', { report, ...input }, ctx);
const act = (action, input = {}, ctx = owner()) => runToolVC('cover_customers_do', { action, ...input }, ctx);
const away = (extra = {}) => runToolVM('vacation_set', { action: 'start', from: '2026-12-20', to: '2026-12-27', ...extra }, { caller: 'Owner', now });
const one = async (sql, p) => (await query(sql, p)).rows[0];
const count = async (table, where = 'true') => Number((await one(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`)).n);

const ENV = { RESEND_API_KEY: 'k', STAGING_EMAIL_TO: 'stage@example.com' };
async function db(fn) {
  const realFetch = globalThis.fetch;
  const keep = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
  Object.assign(process.env, ENV);
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('api.resend.com')) mails.push(JSON.parse(opts.body));
    return new Response('{"id":"x","items":[]}', { status: 200 });
  };
  const { done } = await withTestDb();
  try {
    await ensureJobSchema(); await ensurePartSchema(); await ensureConsignmentSchema(); await ensureCouponSchema();
    await query('ALTER TABLE order_items ALTER COLUMN sku DROP NOT NULL');
    mails.length = 0; sent.length = 0; ROWS = []; GMAIL.body = 'What time can the truck load tomorrow?';
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    done();
  }
}

const product = (sku, price = 1000, cost = 450) => query(
  `INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost, active)
   VALUES ($1,'LG','LRFCS2503S','Refrigerator',$2,'Refurbished',$3,2000,$4,true)`, [sku, `LG fridge ${sku}`, price, cost]);
async function order({ name = 'Ann Lee', email = 'ann@shop.ca', total = 900, subtotal = total, at = now } = {}) {
  const { id } = await one(
    `INSERT INTO orders (email, name, phone, delivery_method, address, city, status, subtotal, hst, total, created_at)
     VALUES ($1,$2,NULL,'delivery','1 Main St','Ajax','delivered',$3,0,$4,$5) RETURNING id`, [email, name, subtotal, total, at.toISOString()]);
  await query('UPDATE orders SET order_number = $2 WHERE id = $1', [id, `BB-${1000 + id}`]);
  return `BB-${1000 + id}`;
}

test('shape: one read, one gated write, jobs off by default', () => {
  equal(TOOLS_VC.length, 2);
  equal([...NAMES_VC], ['cover_customers', 'cover_customers_do']);
  equal([...GATED_VC], ['cover_customers_do']);
  equal(Object.keys(JOBS_VC).sort(), Object.keys(PLANS_VC).sort());
  for (const j of Object.values(JOBS_VC)) assert(j.defaultOn === true && j.audience !== 'customer');
  for (const t of TOOLS_VC) assert(t.description.length < 260, `${t.name} ${t.description.length}`);
});

test('complaint: open, make good within the limit or held, tell, close', () => db(async () => {
  const bb = await order();
  assert((await act('complaint_open', { who: bb, problem: 'door dented' })).ok);
  const { id } = await one('SELECT id FROM manager_vc_complaints');
  assert((await act('complaint_make_good', { id, kind: 'goodwill', amount: 40 }, staff())).error, 'staff cannot off vacation');
  await away({ goodwill: 50, daily_total: 80 });
  assert((await act('complaint_make_good', { id, kind: 'goodwill', amount: 40 }, staff({ dry: true }))).ok);
  equal([await count('store_credits'), await count('manager_alone')], [0, 0]);
  assert((await act('complaint_make_good', { id, kind: 'goodwill', amount: 90 }, staff())).said.includes('held'));
  equal(await count('store_credits'), 0);
  assert((await act('complaint_make_good', { id, kind: 'goodwill', amount: 40 }, staff())).said.includes('approved'));
  equal(await count('store_credits'), 1);
  assert((await act('complaint_make_good', { id, kind: 'refund', amount: 10 })).error, 'one make-good');
  assert((await act('complaint_tell', { id }, staff())).error, 'no tell_customers permission');
  assert((await act('complaint_tell', { id })).ok);
  equal(mails.length, 1);
  assert((await act('complaint_tell', { id })).error, 'not twice');
  assert((await ask('complaints')).rows[0].includes('close it'));
  assert((await act('complaint_close', { id, outcome: 'happy' })).ok);
}));

test('client email: a plain one goes, a sensitive one is held for him', () => db(async () => {
  assert(isSensitive('we can give a refund') && isSensitive('$50') && !isSensitive('the truck loads at 8, see you then'));
  assert((await act('email_reply', { about: 'pat', reply: 'The truck loads at 8.' }, staff())).said.includes('NOT sent'));
  equal(sent.length, 0);
  assert((await act('email_reply', { about: 'pat', reply: 'Loading starts at nine.' })).ok);
  equal(sent.length, 1);
  assert((await act('email_reply', { about: 'pat', reply: 'We will refund you.' })).said.includes('held'));
  equal(sent.length, 1);
  const { id } = await one(`SELECT id FROM manager_vc_emails WHERE body LIKE '%refund%'`);
  assert((await act('email_approve', { id }, staff())).error);
  assert((await readBackVC('cover_customers_do', { action: 'email_approve', id }, owner())).includes('We will refund you.'));
  assert((await act('email_approve', { id })).ok);
  assert((await act('email_approve', { id })).error);
  equal(sent.length, 2);
}));

test('quote: his rates only, never an invented one', () => db(async () => {
  assert((await ask('client_quote', { km: 20 })).headline.includes('not set'));
  assert((await act('rate_rule_set', { rate: 'zone', km: 30, amount: 80 }, staff())).error);
  await act('rate_rule_set', { rate: 'zone', km: 30, amount: 80 });
  await act('rate_rule_set', { rate: 'haul_away', amount: 25 });
  assert((await ask('client_quote', { km: 20, haul_away: 2 })).headline.startsWith('$130'));
  assert((await ask('client_quote', { km: 20, install: 1 })).headline.includes('install'));
  assert((await ask('client_quote', { km: 90 })).headline.includes('cannot'));
}));

test('haggling: floor from the limit, never under cost, kept from everyone but him', () => db(async () => {
  await product('S1', 999.99, 450);
  await product('C1', 999.99, 950);
  await recordConsignmentUnit({ sku: 'C1', vendor: 'Abi', cost: 950 });
  await away({ discount: 100, daily_total: 100 });
  const mine = await ask('offer', { unit: 'S1', offer: 500 });
  equal([mine.answer, mine.floor], ['counter', '$899.99']);
  const theirs = await ask('offer', { unit: 'S1', offer: 500 }, staff());
  assert(!('floor' in theirs) && !('cost' in theirs) && theirs.price >= 899.99);
  const c = await ask('offer', { unit: 'C1', offer: 100 });
  assert(Number(c.floor.replace(/[$,]/g, '')) >= 950, 'never under the vendor cost');
  const low = await act('agree_price', { unit: 'S1', price: 300 }, staff());
  assert(low.error && !low.error.includes('450'));
  assert((await act('agree_price', { unit: 'S1', price: 850 }, staff())).said.includes('check'));
  assert((await act('agree_price', { unit: 'S1', price: 920 }, staff())).said.startsWith('agreed'));
  equal(await count('manager_vc_deals', `status = 'approved'`), 1);
}));

test('warranty visit: books the call and orders the part he said yes to', () => db(async () => {
  await order();
  await addPart({ name: 'Igniter', partNumber: 'IG100', by: 'x@y.ca' });
  const input = { who: 'Ann Lee', problem: 'oven will not light', part: 'IG100', supplier: 'PartsCo', date: '2027-01-05' };
  const dry = await act('warranty_visit', input, owner({ dry: true }));
  assert(dry.ok, dry.error);
  equal([await count('service_tickets'), await count('purchase_orders')].map(Number), [0, 0]);
  const r = await act('warranty_visit', input);
  assert(r.ok, r.error);
  equal([await count('service_tickets'), await count('purchase_orders')], [1, 1]);
  const s = await act('warranty_visit', { ...input, who: 'Ann Lee' }, staff());
  assert(s.ok, s.error);
  equal(await count('purchase_orders'), 1);
}));

test('plan change: affected customers only, with permission, once', () => db(async () => {
  await query(`INSERT INTO jobs (job_number, type, status, source, customer_name, email, address, job_date)
    VALUES ('RS-1','delivery','scheduled','manual','Ann Lee','ann@shop.ca','1 Main','2026-12-21')`);
  assert((await act('tell_affected', { date: '2026-12-21', change: 'late' }, staff())).error);
  await away({ tell_customers: true });
  assert((await act('tell_affected', { date: '2026-12-21', change: 'late' }, staff({ dry: true }))).ok);
  equal(mails.length, 0);
  assert((await act('tell_affected', { date: '2026-12-21', change: 'late' }, staff())).ok);
  equal(mails.length, 1);
  assert((await act('tell_affected', { date: '2026-12-21', change: 'late' }, staff())).error);
}));

test('lots: his rules or nothing, good lines held, nothing bought', () => db(async () => {
  const text = 'Model,Brand,Type,Qty,Price\nABC1234,LG,Refrigerator,1,200\nXYZ9999,Danby,Refrigerator,1,900';
  assert((await ask('lot_judge', { text })).error);
  await act('buy_rules_set', { max_unit_price: 300 });
  assert((await ask('lot_judge', { text })).headline.startsWith('1 of 2'));
  assert((await act('hold_lot', { text, supplier: 'SecondShop' })).ok);
  equal((await ask('lot_holds')).rows.length, 1);
  equal(await count('purchase_orders'), 0);
}));

test('markdowns: only away with permission, down only, never under the floors', () => db(async () => {
  await product('S1', 999.99, 450);
  await product('C1', 999.99, 700);
  await recordConsignmentUnit({ sku: 'C1', vendor: 'Abi', cost: 700 });
  ROWS = [row('S1'), row('C1')];
  const ctx = { now, readTracker: async () => ROWS };
  equal(await PLANS_VC.vc_reprice(ctx), []);
  assert((await act('reprice_slow', {}, staff())).error);
  await away({ reprice_stock: true });
  equal((await PLANS_VC.vc_reprice({ ...ctx, dry: true })).length, 1);
  equal(await count('clearance'), 0);
  await PLANS_VC.vc_reprice(ctx);
  const rows = (await query('SELECT sku, price::float AS price FROM clearance ORDER BY sku')).rows;
  equal(rows.map((r) => r.sku), ['C1', 'S1']);
  assert(rows[0].price >= 840 && rows[0].price < 999.99, `consigned ${rows[0].price}`);
  assert(rows[1].price >= 450 && rows[1].price < 999.99);
  equal(await PLANS_VC.vc_reprice(ctx), []);
}));

test('promotion: behind target only, whole promotion inside the discount limit', () => db(async () => {
  assert((await act('start_promo')).error, 'no rule');
  await act('promo_rules_set', { monthly_target: 100000, behind_pct: 20, amount_off: 25, days: 7 });
  await order({ at: new Date('2026-12-02T15:00:00Z') });
  equal(await PLANS_VC.vc_promo({ now }), []);
  await away({ reprice_stock: true, discount: 100, daily_total: 200 });
  equal((await PLANS_VC.vc_promo({ now, dry: true })).length, 1);
  equal([await count('coupons'), await count('manager_alone')], [0, 0]);
  equal((await PLANS_VC.vc_promo({ now })).length, 1);
  const c = await one('SELECT value::float AS value, max_uses, auto_apply FROM coupons');
  equal([c.value, c.max_uses, c.auto_apply], [25, 4, true]);
  equal(await PLANS_VC.vc_promo({ now }), []);
  assert((await act('end_promo')).ok);
  equal(await count('coupons', 'active'), 0);
}));

test('unknown and read-back', () => db(async () => {
  assert((await act('nope')).error);
  assert((await ask('nope')).error);
  assert((await precheckVC('cover_customers_do', { action: 'complaint_close', id: 9 }, owner())).error);
  assert((await readBackVC('cover_customers_do', { action: 'complaint_close', id: 9 })).startsWith('nothing yet'));
}));
