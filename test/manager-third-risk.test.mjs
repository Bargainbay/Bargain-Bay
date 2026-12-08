// Risk checks: they report, and change nothing. The restore check must never write
// to the database it is checking.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { ensureFinanceSchema } from '../lib/finance.js';
import { torontoToday, SERVICE_EMAIL } from '../lib/constants.js';
import {
  TOOLS_RK, NAMES_RK, GATED_RK, JOBS_RK, PLANS_RK, runToolRK, readBackRK, maskPhonesRK, scoreOrderRK,
  noteAccessSeen, restoreDrillRK, __forgetRK
} from '../lib/manager-third-risk.js';

suite('manager — third risk checks');

const today = torontoToday();
const addDays = (iso, k) => new Date(Date.parse(`${iso}T12:00:00Z`) + k * 86400_000).toISOString().slice(0, 10);
const log = [];
const said = async (...a) => { log.push(a); };
const check = (report, input = {}, ctx = {}) => runToolRK('risk_check', { report, ...input }, ctx, said);

async function db(fn) {
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    await ensureFinanceSchema();
    log.length = 0; __forgetRK();
    await fn();
  } finally { done(); }
}

const one = async (sql, p) => (await query(sql, p)).rows[0];
const count = async (t) => (await one(`SELECT count(*)::int AS k FROM ${t}`)).k;
const invoice = async (subtotal, hst, total, { email = 'pat@example.com', status = 'open', lines = subtotal } = {}) => {
  const r = await one(`INSERT INTO invoices (email, name, status, subtotal, hst, total) VALUES ($1,'Pat Lee',$2,$3,$4,$5) RETURNING id`, [email, status, subtotal, hst, total]);
  await query('UPDATE invoices SET number = $2 WHERE id = $1', [r.id, `INV-${1000 + r.id}`]);
  await query('INSERT INTO invoice_items (invoice_id, description, amount) VALUES ($1,$2,$3)', [r.id, 'Fridge', lines]);
  return { id: r.id, number: `INV-${1000 + r.id}` };
};
const pay = (id, amount, method = 'cash') => query('INSERT INTO invoice_payments (invoice_id, amount, method) VALUES ($1,$2,$3)', [id, amount, method]);
const order = async (num, { email, name = 'Sam Park', phone = null, ip = null, status = 'pending_payment' }) =>
  query(`INSERT INTO orders (order_number, email, name, phone, ip, status, delivery_method, subtotal, hst, total) VALUES ($1,$2,$3,$4,$5,$6,'pickup',500,65,565)`,
    [num, email, name, phone, ip, status]);

test('shape: one read tool, one gated write, a plan for every job, nobody but owner or office', () => {
  equal(TOOLS_RK.map((t) => t.name), ['risk_check', 'risk_record']);
  assert(NAMES_RK.has('risk_check') && GATED_RK.has('risk_record') && !GATED_RK.has('risk_check'));
  equal(Object.keys(JOBS_RK).sort(), Object.keys(PLANS_RK).sort());
  assert(Object.values(JOBS_RK).every((j) => ['owner', 'office'].includes(j.audience)));
  assert(!/\d{10}/.test(maskPhonesRK('driver-4165550199@drivers.bargainbay.ca (416) 555-0199 +14165550199')));
  equal(maskPhonesRK('INV-1204 on 2026-12-08 $1,858.40'), 'INV-1204 on 2026-12-08 $1,858.40');
});

test('suspicious orders are flagged with reasons and left exactly as they were', () => db(async () => {
  await order('BB-1', { email: 'a@mailinator.com', name: 'asdf', phone: '1111111111', ip: '203.0.113.9' });
  await order('BB-2', { email: 'good@example.com', name: 'Maria Silva', phone: '9052214417', ip: '198.51.100.4' });
  const r = await check('suspicious_orders');
  equal(r.rows.length, 1);
  assert(/BB-1/.test(r.rows[0]) && /throwaway email/.test(r.rows[0]) && !/1111111111/.test(r.rows[0]));
  equal((await one(`SELECT count(*)::int AS k FROM orders WHERE status = 'pending_payment'`)).k, 2);
  const early = await scoreOrderRK({ email: 'x@yopmail.com', ip: '203.0.113.9' });
  assert(early.flagged, 'usable before the order exists');
  const out = await PLANS_RK.rk_orders({});
  equal(out[0].to, SERVICE_EMAIL);
}));

test('HST: wrong, missing and unbalanced invoices are named; right and void ones are not', () => db(async () => {
  const good = await invoice(100, 13, 113);
  const wrong = await invoice(100, 5, 105);
  const none = await invoice(200, 0, 200);
  const adds = await invoice(100, 13, 120);
  const lines = await invoice(100, 13, 113, { lines: 90 });
  const dead = await invoice(100, 0, 100, { status: 'void' });
  const r = await check('invoice_hst');
  const text = r.rows.join(' ');
  for (const i of [wrong, none, adds, lines]) assert(text.includes(`${i.number} `), i.number);
  assert(!text.includes(`${good.number} `) && !text.includes(`${dead.number} `));
  equal((await PLANS_RK.rk_invoice_hst({})).length, 1);
}));

test('a payment entered twice is reported and never removed', () => db(async () => {
  const a = await invoice(100, 13, 113, { status: 'partial' });
  await pay(a.id, 113);
  await pay(a.id, 113);
  const b = await invoice(200, 26, 226, { email: 'jo@example.com' });
  await pay(b.id, 100, 'etransfer');
  await query(`INSERT INTO expenses (incurred_on, category, vendor, amount, source) VALUES ($1,'Fuel','Esso',80,'plaid'), ($1,'Fuel','ESSO',80,'qbo')`, [today]);
  const r = await check('double_payments');
  assert(r.rows.some((x) => x.includes(a.number) && /OVERPAID/.test(x)), r.rows.join('|'));
  assert(r.rows.some((x) => /in twice/.test(x)));
  assert(!r.rows.some((x) => x.includes(b.number)));
  equal(await count('invoice_payments'), 3);
  equal(await count('expenses'), 2);
  const sent = await PLANS_RK.rk_double_payment({});
  await query(`CREATE TABLE IF NOT EXISTS manager_auto_sends (job text, ref text, at timestamptz DEFAULT now(), status text, sent_to text, body text, reason text, PRIMARY KEY (job, ref))`);
  await query('INSERT INTO manager_auto_sends (job, ref) VALUES ($1,$2)', ['rk_double_payment', sent[0].ref]);
  equal(await PLANS_RK.rk_double_payment({}), []);
}));

test('renewals: a dry run writes nothing, a real one warns, gaps are named', () => db(async () => {
  await query(`INSERT INTO vehicles (name, active) VALUES ('Box truck', true)`);
  const input = { kind: 'business_licence', subject: 'Pickering licence', expires_on: addDays(today, 10) };
  assert(/would record/.test((await runToolRK('risk_record', input, { dry: true }, said)).said));
  equal(await count('manager_renewals'), 0);
  equal(log.length, 0);
  assert(/Pickering licence/.test(await readBackRK('risk_record', input)));
  assert((await runToolRK('risk_record', { ...input, expires_on: '2026-02-31' }, {}, said)).error);
  assert((await runToolRK('risk_record', input, {}, said)).ok);
  await runToolRK('risk_record', input, {}, said);
  equal(await count('manager_renewals'), 1);
  const r = await check('renewals');
  assert(/expires in 10 days/.test(r.rows[0]));
  assert(r.missing.some((m) => /Box truck: no plate/.test(m)));
  equal((await PLANS_RK.rk_renewals({})).length, 1);
}));

test('access: lists holders and last use, flags an unclaimed grant, changes nothing', () => db(async () => {
  const env = { ADMIN_EMAILS: 'owner@example.com', SALES_EMAILS: 'left@example.com' };
  await query(`INSERT INTO users (email, name, password_hash, is_driver) VALUES ('owner@example.com','Owner','x',false), ('driver-4165550199@drivers.bargainbay.ca','Dee','x',true), ('buyer@example.com','Buyer','x',false)`);
  await query(`INSERT INTO staff_access (email, role, revoked_at) VALUES ('left@example.com','sales', now())`);
  let r = await check('access', {}, { env });
  assert(/NOT recorded yet/.test(r.note));
  assert(r.problems.some((p) => /left@example.com/.test(p) && /no account/.test(p)));
  assert(r.problems.some((p) => /still grant/.test(p)));
  assert(!JSON.stringify(r.rows).includes('4165550199'));
  assert(await noteAccessSeen('owner@example.com', { env }));
  assert(!(await noteAccessSeen('buyer@example.com', { env })), 'a customer is not recorded');
  r = await check('access', {}, { env });
  assert(r.rows.some((x) => /owner@example.com/.test(x) && /signed in/.test(x)));
  equal(await count('staff_access'), 1);
}));

test('restore check: a good copy restores and the live database is untouched', () => db(async () => {
  const a = await invoice(100, 13, 113);
  await pay(a.id, 50);
  const before = await count('invoices');
  const r = await restoreDrillRK({});
  assert(r.ran, r.problems.join('|'));
  assert(r.ok, r.problems.join('|'));
  assert(r.notVerified.some((x) => /No stored backup file/.test(x)));
  equal(await count('invoices'), before);
  equal(await count('invoice_payments'), 1);
}));

test('restore check: a column or table no migration makes, and a JSON list, are failures', () => db(async () => {
  await invoice(100, 13, 113);
  await query('CREATE TABLE only_at_runtime (id int)');
  await query('INSERT INTO only_at_runtime VALUES (1)');
  await query('ALTER TABLE invoice_items ADD COLUMN not_in_migrations text');
  await query(`INSERT INTO settings (key, value) VALUES ('a_list', '["x"]'::jsonb)`);
  const r = await restoreDrillRK({});
  const text = r.problems.join(' | ');
  assert(!r.ok);
  assert(/only_at_runtime/.test(text) && /invoice_items: would not restore/.test(text), text);
  assert(/settings\.value: holds a JSON list/.test(text), text);
  const none = await restoreDrillRK({ open: async () => { throw new Error('no in-memory database here'); } });
  assert(!none.ran && /could not run/.test(none.problems[0]));
  const day1 = new Date(`${today.slice(0, 7)}-01T09:00:00Z`);
  let runs = 0;
  const drill = async () => { runs += 1; return { ok: false, problems: ['boom'] }; };
  equal((await PLANS_RK.rk_backup_restore({ now: day1, drill })).length, 1);
  await PLANS_RK.rk_backup_restore({ now: day1, drill });
  equal(runs, 1);
}));

test('a service bill that jumped is named; a steady one is not', () => db(async () => {
  const add = (who, back, amount) => query(`INSERT INTO expenses (incurred_on, category, vendor, amount) VALUES ($1::date,'Software',$2,$3)`,
    [addDays(`${today.slice(0, 7)}-01`, -back), who, amount]);
  for (const [back, a] of [[70, 40], [40, 42], [10, 140]]) await add('Twilio', back, a);
  for (const back of [70, 40, 10]) await add('Adobe', back, 30);
  const r = await check('bill_jumps');
  equal(r.rows.length, 1);
  assert(/Twilio/.test(r.rows[0]));
  equal((await PLANS_RK.rk_bill_jumps({})).length, 1);
}));

test('with nothing wrong, the jobs stay quiet', () => db(async () => {
  const drill = async () => ({ ok: true, problems: [] });
  for (const [key, p] of Object.entries(PLANS_RK)) equal(await p({ drill, env: {} }), [], key);
}));
