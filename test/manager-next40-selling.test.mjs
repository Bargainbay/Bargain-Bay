// The selling desk: Facebook, descriptions, titles, interest, blocking,
// reschedules, care, registrations, extended warranty, fault checks, returns.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema, createJob } from '../lib/jobs.js';
import { ensureConsentSchema, grantConsent, withdrawConsent } from '../lib/consent.js';
import { ensureAbuseSchema, isBlocked } from '../lib/antifraud.js';
import {
  TOOLS_HC, NAMES_HC, GATED_HC, JOBS_HC, PLANS_HC, runToolHC, readBackHC, precheckHC,
  titleProblems, returnFigures, ensureSellingDeskSchema
} from '../lib/manager-next40-selling.js';

suite('manager — selling desk');

const now = new Date('2026-12-08T15:00:00Z');
const mails = [];
const owner = (extra = {}) => ({ caller: 'Owner', now, callId: 1, dept: 'gm', trackerRows: async () => [{ sku: 'W-1', dateReceived: '2026-09-01' }], ...extra });
const staff = () => owner({ caller: 'Ravi' });
const ask = (report, input = {}, ctx = owner()) => runToolHC('selling_desk', { report, ...input }, ctx);
const act = (action, input = {}, ctx = owner()) => runToolHC('selling_desk_do', { action, ...input }, ctx);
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
    await ensureJobSchema(); await ensureConsentSchema(); await ensureAbuseSchema();
    mails.length = 0;
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    done();
  }
}

const product = (sku, category, extra = {}) => query(
  `INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost, uid, active)
   VALUES ($1,'LG',$2,$3,$4,'New Open Box',900,1200,300,'SER123',true)`,
  [sku, extra.model || `ZZ${sku}`, category, extra.title || `LG ${category}`]);

async function sale({ name = 'Ann Lee', email = 'ann@shop.ca', sku = 'W-1', description = 'LG Washer', at = '2026-12-04T12:00:00Z', status = 'delivered', months = 12 } = {}) {
  const { id: oid } = await one(
    `INSERT INTO orders (email, name, phone, delivery_method, address, city, status, subtotal, hst, total, created_at)
     VALUES ($1,$2,'4165550142','delivery','1 Main St','Ajax',$3,1000,130,1130,$4) RETURNING id`, [email, name, status, at]);
  await query('UPDATE orders SET order_number = $2, delivered_at = $3 WHERE id = $1', [oid, `BB-${1000 + oid}`, status === 'delivered' ? at : null]);
  const { id } = await one(
    `INSERT INTO invoices (email, name, status, subtotal, hst, total, order_id, created_at) VALUES ($1,$2,'paid',1079,140.27,1219.27,$3,$4) RETURNING id`,
    [email, name, oid, at]);
  await query('UPDATE invoices SET number = $2 WHERE id = $1', [id, `INV-${1000 + id}`]);
  await query(`INSERT INTO invoice_items (invoice_id, description, sku, amount, kind, warranty_months) VALUES ($1,$2,$3,1000,'unit',$4)`, [id, description, sku, months]);
  await query(`INSERT INTO invoice_items (invoice_id, description, amount, kind) VALUES ($1,'Delivery',79,'service')`, [id]);
  return { oid, id, inv: `INV-${1000 + id}`, bb: `BB-${1000 + oid}` };
}

test('shape: one read, one gated write, office jobs off by default', () => {
  equal([...NAMES_HC], ['selling_desk', 'selling_desk_do']);
  equal([...GATED_HC], ['selling_desk_do']);
  equal(Object.keys(JOBS_HC).sort(), Object.keys(PLANS_HC).sort());
  for (const j of Object.values(JOBS_HC)) assert(j.defaultOn === false && j.audience === 'office');
  for (const t of TOOLS_HC) assert(t.description.length < 260, `${t.name} ${t.description.length}`);
  const bad = titleProblems([{ sku: 'A', make: 'LG', category: 'Dryer', title: 'LG front load washer' }, { sku: 'B', make: 'GE', category: 'Appliance', title: 'GE stove 30' }]);
  equal(bad.map((b) => [b.sku, b.to]), [['A', 'Washer'], ['B', 'Range']]);
  equal(returnFigures([{ amount: 1000 }, { amount: -100, kind: 'discount' }], [{ amount: 1000 }], true), { back: 813.6, kept: 203.4 });
});

test('Facebook: reply draft, posts noted, sold ones to take down; dry writes nothing', () => db(async () => {
  await ensureSellingDeskSchema();
  await product('W-1', 'Washer');
  const r = await ask('fb_reply', { message: 'Is the ZZW-1 available? would you take $500', unit: 'W-1' });
  assert(r.draft && r.forYou.length, JSON.stringify(r));
  assert(!/500/.test(r.draft));
  assert((await act('fb_posted', { unit: 'W-1' }, owner({ dry: true }))).ok);
  equal(await count('manager_hc_fb_posts'), 0);
  assert((await act('fb_posted', { unit: 'W-1' })).ok);
  equal((await PLANS_HC.hc_fb_takedown(owner())).length, 0);
  await query(`UPDATE products SET sold_at = $1, active = false WHERE sku = 'W-1'`, ['2026-12-07T12:00:00Z']);
  assert((await ask('fb_takedown')).rows[0].includes('sold'));
  equal((await PLANS_HC.hc_fb_takedown(owner())).length, 1);
  assert((await act('fb_taken_down', { unit: 'W-1' })).ok);
  equal((await ask('fb_takedown')).rows, []);
}));

test('descriptions, titles and listings with interest but no buyer', () => db(async () => {
  await product('W-1', 'Washer');
  await product('D-1', 'Washer', { title: 'LG gas dryer' });
  assert((await ask('descriptions')).rows.length === 2);
  assert((await act('save_description', { unit: 'W-1', text: 'A one of a kind washer' })).error);
  assert((await act('save_description', { unit: 'W-1' })).ok);
  equal((await ask('descriptions')).rows.length, 1);
  equal((await one(`SELECT title FROM products WHERE sku = 'W-1'`)).title, 'LG Washer');
  assert((await ask('titles')).rows.some((l) => l.startsWith('D-1')));
  await query(`INSERT INTO cart_sessions (token, email, skus) VALUES ('t','a@b.ca','{D-1}')`);
  await query(`UPDATE cart_sessions SET updated_at = $1`, [now.toISOString()]);
  const n = await ask('no_buyers');
  assert(n.headline.includes('not recorded') && n.rows[0].startsWith('D-1') && n.rows[1].includes('98 days'), JSON.stringify(n));
  assert(!/300/.test(JSON.stringify(n)), 'no cost');
}));

test('block a buyer: owner only, unpaid only', () => db(async () => {
  const s = await sale({ status: 'pending_payment', email: 'x@mailinator.com' });
  assert((await act('block_buyer', { who: s.bb }, staff())).error);
  assert((await readBackHC('selling_desk_do', { action: 'block_buyer', who: s.bb }, { now })).includes('does not cancel'));
  equal(await isBlocked({ email: 'x@mailinator.com' }), false);
  assert((await act('block_buyer', { who: s.bb })).ok);
  equal(await isBlocked({ email: 'x@mailinator.com' }), true);
  const p = await sale({ email: 'paid@shop.ca' });
  await query(`INSERT INTO invoice_payments (invoice_id, amount, method) VALUES ($1,10,'cash')`, [p.id]);
  assert((await precheckHC('selling_desk_do', { action: 'block_buyer', who: p.bb }, owner())).error);
}));

test('reschedule: record, then move only on his yes; nothing sent', () => db(async () => {
  await ensureSellingDeskSchema();
  const j = await createJob({ address: '1 Main St', customerName: 'Ann Lee', jobDate: '2026-12-09' });
  const row = await one('SELECT job_number FROM jobs WHERE id = $1', [j.id]);
  assert((await act('reschedule_request', { who: row.job_number, date: '2026-12-01' })).error);
  assert((await act('reschedule_request', { who: 'ann', date: '2026-12-12', from: '13:00', to: '16:00' }, staff())).ok);
  equal((await one('SELECT job_date::text AS d FROM jobs')).d, '2026-12-09');
  equal((await PLANS_HC.hc_reschedules(owner())).length, 1);
  assert((await act('reschedule_move', {}, staff())).error);
  assert((await act('reschedule_move', {})).ok);
  const after = await one('SELECT job_date::text AS d, window_start::text AS s FROM jobs');
  equal([after.d, after.s.slice(0, 5)], ['2026-12-12', '13:00']);
  equal((await ask('reschedules')).rows, []);
  equal(mails.length, 0);
}));

test('care note and registration', () => db(async () => {
  await ensureSellingDeskSchema();
  await product('W-1', 'Washer');
  const s = await sale();
  equal((await ask('care')).rows.length, 1);
  assert((await ask('care', { who: s.inv })).draft.includes('hoses'));
  assert((await act('send_care', { who: s.inv }, owner({ dry: true }))).ok);
  equal(mails.length, 0);
  assert((await act('send_care', { who: s.inv })).ok);
  assert((await act('send_care', { who: s.inv })).error);
  equal(mails.length, 1);
  assert((await ask('registrations')).rows[0].includes('SER123'));
  assert((await act('registration', { unit: 'W-1', status: 'registered', reference: 'C9' })).ok);
  equal((await ask('registrations')).rows, []);
}));

test('extended warranty: needs consent, his yes, and invents no price', () => db(async () => {
  await ensureSellingDeskSchema();
  const s = await sale();
  await withdrawConsent({ channel: 'email', email: 'ann@shop.ca', source: 'unsubscribe_link' });
  assert((await act('send_extended_offer', { who: s.inv })).error.includes('consent'));
  equal((await ask('extended_warranty')).rows, []);
  const b = await sale({ name: 'Bo Chan', email: 'bo@shop.ca' });
  await grantConsent({ channel: 'email', email: 'bo@shop.ca', source: 'checkout', evidence: 'ticked' });
  assert((await ask('extended_warranty')).rows.some((l) => l.includes('Bo Chan')));
  assert((await act('send_extended_offer', { who: b.inv }, staff())).error);
  const back = await readBackHC('selling_desk_do', { action: 'send_extended_offer', who: b.inv }, { now });
  assert(back.includes('2, 3 or 4 year') && !back.includes('$'), back);
  assert((await act('send_extended_offer', { who: b.inv, price: 99 })).error);
  assert((await act('send_extended_offer', { who: b.inv })).ok);
  equal(mails.length, 1);
}));

test('fault checks stay safe', () => db(async () => {
  const gas = await ask('fault_check', { unit: 'gas range', problem: 'will not heat' });
  assert(gas.headline.includes('licensed') && gas.rows.length === 2);
  assert((await ask('fault_check', { unit: 'washer', problem: 'there is a burning smell' })).headline.startsWith('Stop'));
  const ok = await ask('fault_check', { unit: 'dishwasher', problem: 'will not start' });
  assert(ok.rows.some((l) => l.includes('latched')));
  assert(!/breaker|unscrew|remove the panel/i.test(ok.rows.join(' ')));
  await sale({ description: 'LG Dishwasher', sku: 'DW-1' });
  assert((await act('send_fault_checks', { who: 'ann', problem: 'will not start' })).ok);
  equal(mails.length, 1);
}));

test('return figures keep 20%, refuse final sale, move nothing', () => db(async () => {
  const s = await sale();
  const r = await ask('return_plan', { who: s.inv });
  assert(r.headline.includes('$904.00') && r.headline.includes('$226.00'), r.headline);
  await query(`UPDATE invoice_items SET final_sale = true WHERE invoice_id = $1 AND kind = 'unit'`, [s.id]);
  assert((await ask('return_plan', { who: s.inv })).headline.startsWith('No refund'));
  equal(await count('invoice_refunds'), 0);
}));
