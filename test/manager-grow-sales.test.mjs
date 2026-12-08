// Growing sales: prospects, outreach, tenders, bids, referrals, matching
// appliances, the reseller price list. No network: fetch is stubbed, Gmail and
// web search are passed in.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { ensureShiftSchema } from '../lib/shifts.js';
import { ensureConsentSchema, withdrawConsent, grantConsent } from '../lib/consent.js';
import {
  TOOLS_GS, NAMES_GS, GATED_GS, JOBS_GS, PLANS_GS, runToolGS, readBackGS, precheckGS, typesOfAppliance
} from '../lib/manager-grow-sales.js';

suite('manager — growing sales');

const now = new Date('2026-12-02T15:00:00Z');
const later = new Date('2026-12-08T15:00:00Z');
const mails = [];
const gmail = {
  gmailConfigured: () => true, inboxes: () => ['desk@example.com'],
  listRecent: async () => ({ emails: [{ from: 'city@town.ca', subject: 'RFP: delivery' }] })
};
const owner = (extra = {}) => ({ caller: 'Owner', now, gmail, webSearch: async () => [{ title: 'Acme Homes', url: 'https://acme.example' }], callId: 1, dept: 'gm', ...extra });
const staff = () => owner({ caller: 'Ravi' });
const ask = (report, input = {}, ctx = owner()) => runToolGS('grow_sales', { report, ...input }, ctx);
const act = (action, input = {}, ctx = owner()) => runToolGS('grow_sales_do', { action, ...input }, ctx);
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
    await ensureJobSchema(); await ensureShiftSchema(); await ensureConsentSchema();
    mails.length = 0;
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    done();
  }
}

const product = (sku, category, price, cost = 100, make = 'LG') => query(
  `INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost, active)
   VALUES ($1,$2,$1,$3,$4,'Refurbished',$5,2000,$6,true)`, [sku, make, category, `${make} ${category}`, price, cost]);
async function order({ name = 'Ann Lee', email = 'ann@shop.ca', status = 'delivered', item = 'Washer' } = {}) {
  const { id } = await one(
    `INSERT INTO orders (email, name, delivery_method, address, city, status, subtotal, hst, total, created_at)
     VALUES ($1,$2,'delivery','1 Main St','Ajax',$3,900,0,900,$4) RETURNING id`, [email, name, status, '2026-11-25T12:00:00Z']);
  await query('UPDATE orders SET order_number = $2 WHERE id = $1', [id, `BB-${1000 + id}`]);
  await query(`INSERT INTO order_items (order_id, sku, title, price) VALUES ($1,$2,$3,900)`, [id, `OLD-${id}`, `LG ${item}`]);
  return `BB-${1000 + id}`;
}

test('shape: one read, one gated write, office jobs off by default', () => {
  equal(TOOLS_GS.length, 2);
  equal([...NAMES_GS], ['grow_sales', 'grow_sales_do']);
  equal([...GATED_GS], ['grow_sales_do']);
  equal(Object.keys(JOBS_GS).sort(), Object.keys(PLANS_GS).sort());
  for (const j of Object.values(JOBS_GS)) assert(j.defaultOn === false && j.audience === 'office');
  for (const t of TOOLS_GS) assert(t.description.length < 260, `${t.name} ${t.description.length}`);
  equal(typesOfAppliance('', 'Over the range microwave'), ['microwave']);
  equal(typesOfAppliance('Dishwasher', ''), ['dishwasher']);
});

test('prospects: records and web pages only, writes nothing', () => db(async () => {
  await order({ name: 'Maple Property Management', email: 'pm@maple.ca' });
  const r = await ask('prospects', { web: true });
  assert(r.rows[0].includes('Maple'), r.rows[0]);
  assert(r.web[0].includes('https://acme.example'));
  equal(await count('leads'), 0);
  equal((await ask('prospects', { web: true }, owner({ dry: true }))).web, []);
}));

test('outreach: needs a basis and his yes, then follow-up, never after unsubscribe or a no', () => db(async () => {
  const dryAdd = await act('prospect_add', { company: 'Acme Homes', email: 'buy@acme.ca', segment: 'builder' }, owner({ dry: true }));
  assert(dryAdd.ok); equal(await count('leads'), 0);
  assert((await act('prospect_add', { company: 'No Contact Co' })).error);
  assert((await act('prospect_add', { company: 'Acme Homes', email: 'buy@acme.ca', segment: 'builder' })).ok);
  assert((await act('send_outreach', { who: 'acme' })).error.includes('How did you get'));
  assert((await act('prospect_add', { company: 'Acme Homes', basis: 'published' })).ok);
  assert((await act('send_outreach', { who: 'acme' }, staff())).error);
  const back = await readBackGS('grow_sales_do', { action: 'send_outreach', who: 'acme' }, owner());
  assert(back.includes('buy@acme.ca') && back.includes('RS Solutions') && !/one of a kind/i.test(back), back);
  assert((await act('send_outreach', { who: 'acme', message: 'A one-of-a-kind offer' })).error);
  assert((await act('send_outreach', { who: 'acme' }, owner({ dry: true }))).ok);
  equal(mails.length, 0);
  assert((await act('send_outreach', { who: 'acme' })).ok);
  assert(mails[0].html.includes('/unsubscribe') && mails[0].html.includes('Pickering'));
  assert((await act('send_outreach', { who: 'acme', step: 'first' })).error);
  assert((await act('send_outreach', { who: 'acme' })).error.includes('three days'));
  assert((await act('send_outreach', { who: 'acme' }, owner({ now: later }))).ok);
  equal(mails.length, 2);

  await act('prospect_add', { company: 'Birch Rentals', email: 'b@birch.ca', basis: 'they_gave_it' });
  await withdrawConsent({ channel: 'email', email: 'b@birch.ca', source: 'reply' });
  assert((await precheckGS('grow_sales_do', { action: 'send_outreach', who: 'birch' }, owner())).error.includes('unsubscribed'));

  assert((await act('prospect_result', { who: 'birch', answer: 'no' })).error);
  assert((await act('prospect_result', { who: 'birch', answer: 'no', reason: 'has_vendor' })).ok);
  assert((await act('prospect_result', { who: 'acme', answer: 'yes' })).ok);
  const p = await ask('pipeline');
  assert(p.headline.includes('0 delivery prospects') && p.headline.includes('1 yes, 1 no'), p.headline);
  assert((await act('send_outreach', { who: 'birch' })).error.includes('said no'));
}));

test('tenders: his list with closing dates, office reminder only', () => db(async () => {
  assert((await act('tender_add', { title: 'Town appliance delivery', closes: '2026-12-04' })).ok);
  assert((await act('tender_add', { title: 'town appliance delivery' })).error);
  const r = await ask('tenders');
  assert(r.headline.includes('no tender feed') && r.rows[0].includes('2026-12-04') && r.emailsThatMentionOne.length === 1);
  const job = await PLANS_GS.gs_tender_closing(owner({ dry: true }));
  assert(job.length === 1 && /rssolutions\.ca$/i.test(job[0].to));
  assert((await act('tender_done', { id: 1, outcome: 'submitted' })).ok);
  equal(await PLANS_GS.gs_tender_closing(owner()), []);
}));

test('bid: real costs only, says what is missing', () => db(async () => {
  await query(`INSERT INTO users (email, name, password_hash, is_driver) VALUES ('d@x.ca','Ruban','x',true)`);
  await query(`INSERT INTO vehicles (name, day_rate) VALUES ('Box truck', 60)`);
  assert((await ask('bid', { days: 2, hours: 8, driver: 'ruban' }, staff())).error);
  const gap = await ask('bid', { days: 2, hours: 8, driver: 'ruban', margin_pct: 30 });
  assert(gap.headline.includes('pay rate') && gap.headline.includes('fuel') && !gap.draft, gap.headline);
  await query('UPDATE users SET hourly_rate = 25');
  const { id } = await one('SELECT id FROM users');
  await query(`INSERT INTO driver_shifts (user_id, vehicle_id, started_at, ended_at, start_km, end_km) VALUES ($1,1,'2026-11-20T12:00:00Z','2026-11-20T20:00:00Z',1000,1400)`, [id]);
  await query(`INSERT INTO dispatch_expenses (expense_date, kind, amount, vehicle_id) VALUES ('2026-11-20','gas',100,1)`);
  const r = await ask('bid', { days: 2, hours: 8, driver: 'ruban', km: 100, margin_pct: 30 });
  // (200 pay + 60 truck + 25 fuel) x 2 = 570, plus 30%
  assert(r.headline.includes('$570') && r.headline.includes('$741'), r.headline);
}));

test('referral: delivered, no complaint, consent, his yes, once', () => db(async () => {
  await order();
  await order({ name: 'Bo Sad', email: 'bo@shop.ca' });
  await query(`INSERT INTO order_ratings (order_id, rating) VALUES (2, 1)`);
  await order({ name: 'Cy Wait', email: 'cy@shop.ca', status: 'confirmed' });
  const r = await ask('referrals');
  equal(r.rows.length, 1);
  assert(r.rows[0].includes('Ann'));
  assert((await act('referral_ask', { who: 'Bo Sad' })).error.includes('low rating'));
  assert((await act('referral_ask', { who: 'Cy Wait' })).error.includes('delivered'));
  assert((await act('referral_ask', { who: 'Ann Lee' }, staff())).error);
  assert((await act('referral_ask', { who: 'Ann Lee' }, owner({ dry: true }))).ok);
  equal(mails.length, 0);
  assert((await act('referral_ask', { who: 'Ann Lee' })).ok);
  equal(mails.length, 1);
  assert((await act('referral_ask', { who: 'Ann Lee' })).error);
}));

test('matching: washer buyer is offered a dryer on sale, with consent', () => db(async () => {
  await product('DRY1', 'Dryer', 499.99);
  await product('FRG1', 'Refrigerator', 299.99);
  const bb = await order();
  assert((await ask('matching')).rows[0].includes('DRY1'));
  const back = await readBackGS('grow_sales_do', { action: 'offer_match', who: bb }, owner());
  assert(back.includes('DRY1') && !back.includes('FRG1') && !/one of a kind/i.test(back), back);
  assert((await act('offer_match', { who: bb }, staff())).error);
  assert((await act('offer_match', { who: bb })).ok);
  equal(mails.length, 1);
  assert((await act('offer_match', { who: bb })).error);
  await order({ name: 'Zed Out', email: 'zed@shop.ca' });
  await withdrawConsent({ channel: 'email', email: 'zed@shop.ca', source: 'reply' });
  assert((await act('offer_match', { who: 'Zed Out' })).error.includes('opted out'));
}));

test('price list: member prices, approved members with consent, prepared then sent once', () => db(async () => {
  await product('A1', 'Refrigerator', 999.99, 300);
  const user = (email, status) => query(`INSERT INTO users (email, name, password_hash, role, member_status) VALUES ($1,$1,'x','member',$2)`, [email, status]);
  await user('yes@r.ca', 'approved'); await user('noconsent@r.ca', 'approved'); await user('pending@r.ca', 'pending');
  await grantConsent({ channel: 'email', email: 'yes@r.ca', source: 'signup' });
  await grantConsent({ channel: 'email', email: 'pending@r.ca', source: 'signup' });
  assert((await act('price_list_send')).error.includes('not prepared'));
  assert((await act('price_list_prepare', {}, staff())).error);
  assert((await act('price_list_prepare', {}, owner({ dry: true }))).ok);
  equal(await count('manager_gs_price_lists'), 0);
  assert((await act('price_list_prepare')).ok);
  const { items } = await one('SELECT items FROM manager_gs_price_lists');
  assert(items[0].price < 999.99 && items[0].price > 300 && !('cost' in items[0]));
  await query('UPDATE products SET price = 899.99, compare_at = 1500');
  const stale = await precheckGS('grow_sales_do', { action: 'price_list_send' }, owner());
  assert(stale?.error?.includes('Prepare it again'), JSON.stringify(stale));
  await act('price_list_prepare');
  assert((await PLANS_GS.gs_price_list(owner())).length === 1);
  assert((await act('price_list_send')).ok);
  equal(mails.length, 1);
  assert(mails[0].html.includes('Unsubscribe') && !mails[0].html.includes('$300'));
  assert((await act('price_list_send')).error);
  equal(await PLANS_GS.gs_price_list(owner()), []);
}));
