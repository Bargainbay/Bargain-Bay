// The partner desk: scrap, refrigerant, haul-away costs, consignment, affiliates,
// sellers, resellers, client lots. No network: fetch is stubbed.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureConsignmentSchema } from '../lib/consignment.js';
import {
  TOOLS_HP, NAMES_HP, GATED_HP, JOBS_HP, PLANS_HP, runToolHP, readBackHP, precheckHP
} from '../lib/manager-next40-partners.js';

suite('manager — partner desk');

const now = new Date('2026-12-02T15:00:00Z');
const mails = [];
const floor = {
  units: [
    { id: 'C-1', status: 'repair', model: 'WRF1', arrived: true, client: 'Acme Appliances', own: false },
    { id: 'C-2', status: 'ready', model: 'WRF2', arrived: true, client: 'Acme Appliances', own: false },
    { id: 'O-1', status: 'repair', model: 'X', arrived: true, client: 'RS', own: true }
  ]
};
const owner = (extra = {}) => ({
  caller: 'Owner', now, callId: 1, dept: 'gm',
  fetcher: async () => new Response(JSON.stringify(floor), { status: 200 }), ...extra
});
const staff = () => owner({ caller: 'Ravi' });
const ask = (report, input = {}, ctx = owner()) => runToolHP('partner_desk', { report, ...input }, ctx);
const act = (action, input = {}, ctx = owner()) => runToolHP('partner_desk_do', { action, ...input }, ctx);
const one = async (sql, p) => (await query(sql, p)).rows[0];
const count = async (table, where = 'true') => Number((await one(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`)).n);

const ENV = { RESEND_API_KEY: 'k', STAGING_EMAIL_TO: 'stage@example.com', RSOPS_INTAKE_KEY: 'k' };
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
    await ensureConsignmentSchema();
    mails.length = 0;
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    done();
  }
}

test('shape: one read, one gated write, office jobs off by default', () => {
  equal(TOOLS_HP.length, 2);
  equal([...NAMES_HP], ['partner_desk', 'partner_desk_do']);
  equal([...GATED_HP], ['partner_desk_do']);
  equal(Object.keys(JOBS_HP).sort(), Object.keys(PLANS_HP).sort());
  for (const j of Object.values(JOBS_HP)) assert(j.defaultOn === false && j.audience === 'office');
  for (const t of TOOLS_HP) assert(t.description.length < 260, `${t.name} ${t.description.length}`);
});

test('empty records: every report answers and every job returns nothing', () => db(async () => {
  for (const report of TOOLS_HP[0].input_schema.properties.report.enum) {
    const r = await ask(report);
    assert(r.headline, `${report}: ${r.error}`);
  }
  for (const plan of Object.values(PLANS_HP)) equal(await plan({ now }), []);
}));

test('scrap: record, send only on his yes, collected, paid, checked', () => db(async () => {
  assert((await act('scrap_request', { who: 'Metal Co', email: 'm@metal.ca', pieces: 12 }, owner({ dry: true }))).ok);
  equal(await count('manager_hp_scrap'), 0);
  assert((await act('scrap_request', { who: 'Metal Co', email: 'm@metal.ca', pieces: 12 })).ok);
  equal(mails.length, 0);
  assert((await act('scrap_request', { who: 'Metal Co' })).error.includes('already'));
  assert((await act('scrap_send', {}, staff())).error);
  assert((await readBackHP('partner_desk_do', { action: 'scrap_send' }, { now })).includes('m@metal.ca'));
  assert((await act('scrap_send', {}, owner({ dry: true }))).ok);
  equal(mails.length, 0);
  assert((await act('scrap_send')).ok);
  equal(mails.length, 1);
  assert((await act('scrap_send')).error);
  assert((await act('scrap_left', {})).error);
  assert((await act('scrap_left', { pieces: 12, kg: 600, date: '2026-12-01' })).ok);
  await query(`INSERT INTO bank_deposits (ext_id, received_on, amount_cents, sender) VALUES ('a','2026-12-02',15000,'METAL CO LTD')`);
  const r = await ask('scrap_payments');
  assert(r.rows[0].includes('may be it'), r.rows[0]);
  assert((await ask('scrap_payments', {}, staff())).error);
  assert((await act('scrap_paid', { amount: 150, method: 'cash' })).ok);
  assert((await ask('scrap_payments')).rows[0].includes('$0.25 a kg'));
}));

test('refrigerant and haul-away: only what was told, missing is named', () => db(async () => {
  await query(`INSERT INTO salvage_units (sku, title) VALUES ('S-1','LG Refrigerator'), ('S-2','LG Dryer')`);
  assert((await ask('refrigerant')).noneRecorded[0].includes('S-1'));
  assert((await act('refrigerant_record', { sku: 's-1' })).error);
  assert((await act('refrigerant_record', { sku: 's-1', done_by: 'Sam', certificate: 'ODP-1' }, staff())).ok);
  const r = await ask('refrigerant');
  assert(r.rows[0].includes('ODP-1') && !r.noneRecorded);
  assert((await ask('haul_price')).headline.includes('Missing'));
  assert((await act('disposal_cost', { amount: 40, pieces: 4 }, staff())).error);
  assert((await act('disposal_cost', { amount: 40, pieces: 4 })).ok);
  const p = await ask('haul_price', { minutes: 30, hour_rate: 20, margin_pct: 50 });
  assert(p.headline.includes('$20.00') && p.headline.includes('$30.00'), p.headline);
}));

test('consignment statement: sold and unpaid, sent once, never marked paid', () => db(async () => {
  await query(`INSERT INTO products (sku, make, model, title, price, sold_at, active) VALUES
    ('VD-1','LG','A1','x',500,'2026-11-10T15:00:00Z',false), ('VD-2','LG','A2','x',500,NULL,true)`);
  await query(`INSERT INTO consignment_units (sku, vendor, cost) VALUES ('VD-1','Abi',300), ('VD-2','abi',200)`);
  const r = await ask('consign_statement', { who: 'abi' });
  assert(r.headline.includes('$300.00') && r.draft.includes('VD-1'), r.headline);
  assert((await act('consign_send', { who: 'abi' })).error.includes('email'));
  equal((await PLANS_HP.hp_consign_statements({ now })).length, 1);
  assert((await act('consign_send', { who: 'abi', email: 'abi@v.ca' })).ok);
  assert((await act('consign_send', { who: 'abi', email: 'abi@v.ca' })).error);
  equal(mails.length, 1);
  equal(await PLANS_HP.hp_consign_statements({ now }), []);
  equal(await count('consignment_units', 'paid_on IS NOT NULL'), 0);
}));

test('affiliates: odd sales flagged, nothing recorded', () => db(async () => {
  const c = await one(`INSERT INTO coupons (code, kind, value) VALUES ('PAL','percent',3) RETURNING id`);
  const a = await one(`INSERT INTO affiliates (email, name, phone, payout_email, status, coupon_id, code)
    VALUES ('p@x.ca','Pat Pal','4165550100','p@x.ca','approved',$1,'PAL') RETURNING id`, [c.id]);
  const o = await one(`INSERT INTO orders (order_number, email, name, phone, status, subtotal, hst, total, delivery_method, delivered_at)
    VALUES ('BB-1','friend@x.ca','Friend','416-555-0100','delivered',8000,0,8000,'pickup','2026-01-01') RETURNING id`);
  await query(`INSERT INTO coupon_redemptions (coupon_id, order_id, code, discount, commission_pct) VALUES ($1,$2,'PAL',0,5)`, [c.id, o.id]);
  const r = await ask('affiliate_check');
  assert(r.headline.includes('$400.00'), r.headline);
  assert(r.odd[0].includes('phone') && r.odd[0].includes('large'), r.odd[0]);
  equal(await count('affiliate_payouts', `affiliate_id = ${a.id}`), 0);
  assert((await ask('affiliate_check', {}, staff())).error);
}));

test('sellers: says ordering is off, chases a late order once, owner only', () => db(async () => {
  const v = await one(`INSERT INTO vendors (slug, legal_name, contact_email) VALUES ('s','Seller Inc','s@s.ca') RETURNING id`);
  await query(`INSERT INTO vendor_orders (order_id, order_number, vendor_id, lane, status, item_cents, accept_by)
    VALUES (1,'BB-9',$1,'A','awaiting_accept',1000,'2026-12-01T00:00:00Z')`, [v.id]);
  const r = await ask('late_sellers');
  assert(r.headline.includes('switched off') && r.rows[0].includes('BB-9'));
  assert((await precheckHP('partner_desk_do', { action: 'seller_chase' }, staff())).error);
  assert((await act('seller_chase', { order_number: 'bb 9' })).ok);
  assert((await act('seller_chase', { order_number: 'BB-9' })).error);
  equal(mails.length, 1);
  equal((await PLANS_HP.hp_late_sellers({ now }))[0].channel, 'email');
}));

test('resellers: nothing changes without the owner, approve and decline', () => db(async () => {
  const mk = async (email, biz) => (await one(`INSERT INTO users (email, name, password_hash, member_status, business_name, member_requested_at)
    VALUES ($1,'N','x','pending',$2,'2026-11-01') RETURNING id`, [email, biz])).id;
  const a = await mk('a@r.ca', 'Alpha Resale');
  const b = await mk('b@r.ca', 'Beta Resale');
  assert((await ask('resellers')).rows.length === 2);
  assert((await act('reseller_decide', { who: 'resale', answer: 'approve' })).error.includes('Which'));
  assert((await act('reseller_decide', { id: a, answer: 'approve' }, staff())).error);
  assert((await act('reseller_decide', { id: a, answer: 'approve' }, owner({ dry: true }))).ok);
  equal(await count('users', `member_status = 'pending'`), 2);
  assert((await act('reseller_decide', { who: 'alpha', answer: 'approve' })).ok);
  assert((await act('reseller_decide', { id: b, answer: 'decline' })).ok);
  equal((await one('SELECT member_status FROM users WHERE id = $1', [a])).member_status, 'approved');
  equal((await one('SELECT member_status FROM users WHERE id = $1', [b])).member_status, 'rejected');
}));

test('client lot: only their units, sent on his yes; RS Ops unset says so', () => db(async () => {
  const r = await ask('client_lot', { who: 'acme' });
  assert(r.draft.includes('C-1') && !r.draft.includes('O-1'), r.draft);
  assert((await act('client_send', { who: 'acme' })).error.includes('email'));
  await query(`INSERT INTO clients (name, contact_email) VALUES ('Acme Appliances','ops@acme.ca')`);
  assert((await act('client_send', { who: 'acme' }, owner({ dry: true }))).ok);
  equal(mails.length, 0);
  assert((await act('client_send', { who: 'acme' })).ok);
  equal(mails.length, 1);
  delete process.env.RSOPS_INTAKE_KEY;
  assert((await ask('client_lot')).error.includes('RS Ops'));
}));
