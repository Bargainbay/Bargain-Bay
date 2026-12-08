// Bank matching, the month-end pack, HST ahead, recurring bills, client pricing and the
// supplier payment plan. The point of most of these: nothing is recorded or sent until asked.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { ensureShiftSchema } from '../lib/shifts.js';
import { ensureFinanceSchema } from '../lib/finance.js';
import { ensureBankActivitySchema } from '../lib/bank-activity.js';
import { ensureApplySchema } from '../lib/payment-apply.js';
import { torontoToday, SERVICE_EMAIL } from '../lib/constants.js';
import { TOOLS_MN, NAMES_MN, GATED_MN, JOBS_MN, PLANS_MN, runToolMN, readBackMN } from '../lib/manager-next-money.js';

suite('manager — money work');

const today = torontoToday();
const addDays = (iso, k) => new Date(Date.parse(`${iso}T12:00:00Z`) + k * 86400_000).toISOString().slice(0, 10);

const log = [];
const mails = [];
const mail = async (m) => { mails.push(m); return { ok: true }; };
const said = async (...a) => { log.push(a); };
const read = (report, input = {}, ctx = {}) => runToolMN('money_work', { report, ...input }, ctx, said);
const act = (input, ctx = {}) => runToolMN('money_act', input, { mail, ...ctx }, said);

async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    await ensureShiftSchema();
    // These remember "schema ready" across test databases, so a fresh one is covered by the migrations.
    await ensureFinanceSchema();
    await ensureBankActivitySchema();
    await ensureApplySchema();
    log.length = 0; mails.length = 0;
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    done();
  }
}

const one = async (sql, p) => (await query(sql, p)).rows[0];
const count = async (table, where = 'true') => (await one(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`)).n;
let seq = 0;
const bank = (amount, { name = null, day = addDays(today, -2), desc = 'x' } = {}) => {
  seq += 1;
  return one(`INSERT INTO bank_activity (ext_id, activity_date, amount, name, description) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [`t:${seq}`, day, amount, name, desc]);
};
const supplier = async (name, terms) => (await one('INSERT INTO suppliers (name, name_key, terms_days) VALUES ($1,$2,$3) RETURNING id', [name, name.toLowerCase(), terms])).id;
const bill = (vendor, number, total, daysAgo, supplierId = null) => one(
  'INSERT INTO purchase_invoices (vendor, invoice_number, invoice_date, subtotal, total, supplier_id) VALUES ($1,$2,$3,$4,$4,$5) RETURNING id',
  [vendor, number, addDays(today, -daysAgo), total, supplierId]);
const expense = (amount, category, vendor, day, { tax = null, source = 'manual' } = {}) => {
  seq += 1;
  return one(`INSERT INTO expenses (incurred_on, category, vendor, amount, tax, source, ext_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [day, category, vendor, amount, tax, source, `e:${seq}`]);
};
const forecast = (over = {}) => async () => ({
  start: 20000, weeklyIn: 10000, weeklyOut: 7000, floor: 5000, basedOnWeeks: 8, balanceOld: false, notRead: [],
  rows: Array.from({ length: 13 }, (_, i) => ({ week: i + 1, expected: 20000 + 3000 * (i + 1), slow: 20000 + 1000 * (i + 1) })), ...over
});

test('two tools, one gated, jobs have plans', async () => {
  equal(TOOLS_MN.length, 2);
  assert(GATED_MN.every((g) => NAMES_MN.has(g)));
  for (const t of TOOLS_MN) assert(t.description.length < 220, `${t.name} ${t.description.length}`);
  for (const k of Object.keys(JOBS_MN)) { assert(typeof PLANS_MN[k] === 'function', k); equal(JOBS_MN[k].audience, 'owner'); }
  equal(await readBackMN('money_work', {}), 'money_work');
});

test('bank lines get proposals; reading and a dry run record nothing; a yes records one', () => db(async () => {
  const b = await bill('SecondShop', 'PS-1', 1500, 20);
  const line = await bank(-1500, { name: 'SECONDSHOP INC' });
  await bank(-42.5, { name: 'Nobody Knows' });
  await bank(812, { name: 'MONERIS', desc: 'MONERIS MERCHANT DEP' });
  const r = await read('bank_matches');
  assert(/3 bank lines waiting/.test(r.headline), JSON.stringify(r));
  const hit = r.matches.find((m) => m.line === `b${line.id}`);
  equal([hit.match, hit.confidence], ['PS-1', 'sure']);
  assert(r.rows.some((x) => /No idea/.test(x)));
  assert(r.matches.some((m) => m.match === 'Card sales deposit'));
  equal(await count('expenses'), 0);

  const input = { action: 'confirm_match', line: hit.line, amount: 1500, match: 'PS-1' };
  assert(/tie it to bill PS-1/.test(await readBackMN('money_act', input)));
  assert(/^I would/.test((await act(input, { dry: true })).said));
  equal(await count('expenses'), 0);
  assert((await act({ ...input, amount: 15 })).error);
  assert((await act({ ...input, match: 'PS-9' })).error);
  const done = await act(input);
  assert(done.ok, JSON.stringify(done));
  equal(await count('supplier_payment_applications', `purchase_invoice_id = ${b.id}`), 1);
  equal(await count('purchase_invoices', 'paid_at IS NOT NULL'), 1);
  equal(log.length, 1);
  assert((await act(input)).error, 'a replayed yes does nothing');
}));

test('two bills of one amount are only "maybe", and an e-transfer in is proposed, not applied', () => db(async () => {
  await bill('SecondShop', 'PS-1', 900, 20);
  await bill('SecondShop', 'PS-2', 900, 10);
  await bank(-900, { name: 'SecondShop' });
  const { id } = await one(`INSERT INTO invoices (number, email, name, status, subtotal, hst, total) VALUES ('INV-9','a@example.com','Ann Lee','open',500,0,500) RETURNING id`);
  await query(`INSERT INTO bank_deposits (ext_id, received_on, amount_cents, sender) VALUES ('d:1',$1,50000,'ANN LEE')`, [today]);
  const r = await read('bank_matches');
  equal(r.matches.find((m) => m.line.startsWith('b')).confidence, 'maybe');
  const dep = r.matches.find((m) => m.line.startsWith('d'));
  equal(dep.match, 'INV-9');
  assert(/customer gets the receipt/.test(await readBackMN('money_act', { action: 'confirm_match', ...dep })));
  equal(await count('invoice_payments', `invoice_id = ${id}`), 0);
}));

test('the overnight job lists a proposal once', () => db(async () => {
  await bank(812, { desc: 'MONERIS MERCHANT DEP' });
  const first = await PLANS_MN.mn_bank_match({});
  equal(first.length, 1);
  equal(first[0].to, SERVICE_EMAIL);
  await query(`CREATE TABLE IF NOT EXISTS manager_auto_sends (job text, ref text, sent_to text, body text, status text, PRIMARY KEY (job, ref))`);
  await query(`INSERT INTO manager_auto_sends (job, ref) VALUES ('mn_bank_match', $1)`, [first[0].ref]);
  equal((await PLANS_MN.mn_bank_match({})).length, 0);
}));

test('month-end pack names what is missing and goes to the owner only', () => db(async () => {
  const lastMonth = addDays(`${today.slice(0, 7)}-01`, -3);
  await bank(-300, { day: lastMonth });
  await expense(100, 'Utilities', 'Hydro', lastMonth);
  const r = await read('month_end_pack');
  assert(r.rows.some((x) => /1 bank line going out/.test(x)), JSON.stringify(r.rows));
  assert(r.rows.some((x) => /no HST answer/.test(x)));
  assert(r.files.some((f) => /section=expenses&period=last_month/.test(f.url)));
  assert(!r.rows.some((x) => /Could not check/.test(x)), JSON.stringify(r.rows));
  await act({ action: 'email_pack' }, { dry: true });
  equal(mails.length, 0);
  assert((await act({ action: 'email_pack' })).ok);
  equal([mails.length, mails[0].to], [1, SERVICE_EMAIL]);
}));

test('HST two months ahead warns when cash will not cover it', () => db(async () => {
  const ctx = { now: new Date('2026-12-08T15:00:00Z') };
  await query(`INSERT INTO orders (order_number, email, name, status, subtotal, hst, total, created_at) VALUES ('BB-H1','a@example.com','A','delivered',100000,13000,113000,'2026-11-10T17:00:00Z')`);
  const rich = await read('hst_ahead', {}, { ...ctx, forecast: forecast() });
  assert(/falls due within two months/.test(rich.headline) && !/SHORT/.test(rich.headline), rich.headline);
  assert(rich.rows[0].includes('2027-01-31'), rich.rows[0]);
  const poor = forecast({ start: 6000, rows: Array.from({ length: 13 }, (_, i) => ({ week: i + 1, expected: 6000, slow: 5000 })) });
  assert(/SHORT/.test((await read('hst_ahead', {}, { ...ctx, forecast: poor })).headline));
  const job = await PLANS_MN.mn_hst_ahead({ ...ctx, forecast: poor });
  equal(job.length, 1);
}));

test('recurring bills show a price change and say no quotes can be fetched', () => db(async () => {
  await expense(100, 'Software', 'Adobe', addDays(today, -60));
  await expense(130, 'Software', 'Adobe', addDays(today, -30));
  await expense(5000, 'Supplier Payment - Other', 'Adobe', addDays(today, -30));
  const r = await read('recurring_bills');
  equal(r.rows.length, 1);
  assert(/UP from \$100/.test(r.rows[0]), r.rows[0]);
  assert(/cannot fetch quotes/.test(r.note));
  equal((await PLANS_MN.mn_recurring_review({ now: new Date('2026-03-02T15:00:00Z') })).length, 0);
}));

test('client pricing: crew cost per stop, and what cannot be allocated', () => db(async () => {
  const { id: client } = await one(`INSERT INTO clients (name) VALUES ('Transource') RETURNING id`);
  const { id: driver } = await one(`INSERT INTO users (email, password_hash, name, is_driver, hourly_rate) VALUES ('d@example.com','x','D',true,20) RETURNING id`);
  const day = addDays(today, -3);
  const stop = (num, charge) => query(
    `INSERT INTO jobs (job_number, type, status, client_id, driver_id, job_date, customer_name, address, charge_amount, time_in, time_out)
     VALUES ($1,'delivery','done',$2,$3,$4,'C','1 Main',$5,$6,$7)`,
    [num, client, driver, day, charge, `${day}T14:00:00Z`, `${day}T15:00:00Z`]);
  await stop('RS-1', 30);
  await stop('RS-2', null);
  await query(`INSERT INTO dispatch_expenses (expense_date, kind, amount) VALUES ($1,'gas',60)`, [day]);
  const r = await read('client_pricing');
  assert(/Transource.*charged \$30.*crew cost \$20.*-\$20/.test(r.rows[0]), r.rows[0]);
  assert(/Only 1 of 2/.test(r.rows[0]));
  assert(r.notAllocated.some((x) => /not recorded per stop/.test(x)));
}));

test('supplier plan: oldest first, held bill left out, emailed to him only', () => db(async () => {
  const s = await supplier('SecondShop', 15);
  await bill('SecondShop', 'NEW-1', 2000, 5, s);
  await bill('SecondShop', 'OLD-1', 3000, 60, s);
  await bill('SecondShop', 'PS-INV117078', 16950, 90, s);
  await expense(8000, 'Supplier Payment Secondshop', 'SecondShop', addDays(today, -7), { source: 'plaid' });
  const ctx = { forecast: forecast({ weeklyIn: 10000, weeklyOut: 9000 }) };
  // room = 1000 usual to suppliers + 8000 - 9000 = 0
  const none = await read('supplier_plan', {}, ctx);
  assert(/would not propose/.test(none.headline), none.headline);
  const r = await read('supplier_plan', { supplier: 'second', weekly: 2500 }, ctx);
  assert(/clears \$5,000.*2 weeks/.test(r.headline), r.headline);
  assert(/OLD-1/.test(r.rows[0]), r.rows[0]);
  assert(r.caveats.some((x) => /PS-INV117078/.test(x)));
  assert((await act({ action: 'email_plan', weekly: 2500 }, ctx)).ok);
  equal([mails.length, mails[0].to], [1, SERVICE_EMAIL]);
  assert((await read('supplier_plan', {}, { forecast: async () => ({ error: 'no balance' }) })).error);
}));
