// Money and tasks: the reports, the yes-path of every action, and jobs off.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema, createJob } from '../lib/jobs.js';
import { ensureShiftSchema } from '../lib/shifts.js';
import { ensureFinanceSchema } from '../lib/finance.js';
import { ensureTaskSchema, HANDOFF_BY } from '../lib/manager-chase.js';
import { torontoToday } from '../lib/constants.js';
import { TOOLS, NAMES, GATED, JOBS, PLANS, IDEAS, run, readBack, precheck } from '../lib/manager-h-flow.js';

suite('manager — money and tasks flow');

const today = torontoToday();
const day = (d) => new Date(Date.parse(`${today}T12:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);
const noTracker = async () => new Map();
const owner = { callId: 1, caller: 'Owner', read: noTracker };
const look = (report, extra = {}, ctx = {}) => run('flow_look', { report, ...extra }, { ...owner, ...ctx });
const act = (input, ctx = {}) => run('flow_do', input, { ...owner, ...ctx });
const one = async (sql, p) => (await query(sql, p)).rows[0];

async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  const { done } = await withTestDb();
  try {
    await ensureJobSchema(); await ensureShiftSchema(); await ensureFinanceSchema(); await ensureTaskSchema();
    await fn();
  } finally { globalThis.fetch = realFetch; done(); }
}

const invoice = async (number, { status = 'open', total = 113, due = today, name = 'Pat Sample', createdBy = null } = {}) =>
  (await one(`INSERT INTO invoices (number, email, name, subtotal, hst, total, status, due_date, created_by)
    VALUES ($1,$2,$3,100,13,$4,$5,$6::date,$7) RETURNING id`, [number, `${number.toLowerCase()}@example.com`, name, total, status, due, createdBy])).id;
const task = async (title, { who = 'Sam Seller', email = 'sam@example.com', due = day(-3), by = null } = {}) =>
  (await one(`INSERT INTO manager_tasks (title, owner_name, owner_email, due_on, created_by) VALUES ($1,$2,$3,$4::date,$5) RETURNING id`, [title, who, email, due, by])).id;
const status = async (id) => (await one('SELECT status, outcome, owner_name, due_on::text AS due FROM manager_tasks WHERE id = $1', [id]));
const employee = async (name, email) => (await one('INSERT INTO employees (email, name, active) VALUES ($1,$2,true) RETURNING id', [email, name])).id;
const customer = async (name, email) => (await one('INSERT INTO customers (name, email) VALUES ($1,$2) RETURNING id', [name, email])).id;

test('two tools, one gated, every job off with a planner, all twenty ideas', () => {
  equal(TOOLS.map((t) => t.name), ['flow_look', 'flow_do']);
  equal([...NAMES].length, 2);
  equal([...GATED], ['flow_do']);
  for (const [k, j] of Object.entries(JOBS)) { assert(k.startsWith('h-flow_') && PLANS[k], k); equal(j.defaultOn, false, k); }
  equal(Object.keys(IDEAS).map(Number), Array.from({ length: 20 }, (_, i) => i + 1));
  for (const i of Object.values(IDEAS)) if (i.how === 'job') assert(JOBS[i.use], i.use);
});

test('every job runs on an empty database and sends nothing', () => db(async () => {
  for (const k of Object.keys(PLANS)) equal(await PLANS[k]({ read: noTracker }), [], k);
  for (const report of ['no_cost', 'deposits', 'under_cost', 'due_tomorrow', 'cash_today', 'double_charges', 'fuel_by_van', 'hst_missing',
    'duplicates', 'done_already', 'unowned', 'off_tasks', 'dead', 'call_list', 'stuck', 'day_end']) {
    const r = await look(report);
    assert(r.say && !r.error, `${report}: ${r.error}`);
  }
}));

test('owner only: cost and bank reports, and every action', () => db(async () => {
  const staff = { caller: 'Staff' };
  for (const report of ['no_cost', 'under_cost', 'deposits']) assert(/Only the owner/.test((await look(report, {}, staff)).error), report);
  assert(/Only the owner/.test((await act({ action: 'merge_tasks' }, staff)).error));
  assert(/Only the owner/.test((await precheck('flow_do', { action: 'merge_tasks' }, staff)).error));
}));

test('sold without a cost is asked about, once per invoice', () => db(async () => {
  const id = await invoice('INV-1');
  await query(`INSERT INTO invoice_items (invoice_id, description, sku, amount, kind) VALUES ($1,'Fridge','U-1',100,'unit')`, [id]);
  assert(/1 sold unit/.test((await look('no_cost')).say));
  const [mail] = await PLANS['h-flow_nocost']({ read: noTracker });
  equal(mail.ref, 'inv:INV-1');
  equal(await PLANS['h-flow_nocost']({ read: async () => new Map([['U-1', 50]]) }), []);
}));

test('certain e-transfers are listed and confirmed with one yes', () => db(async () => {
  await invoice('INV-2001', { name: 'Pat Sample', total: 113 });
  await query(`INSERT INTO bank_deposits (ext_id, received_on, amount_cents, sender) VALUES ('t:1', $1::date, 11300, 'PAT SAMPLE')`, [today]);
  const r = await look('deposits');
  equal(r.ids.length, 1, r.say);
  equal((await PLANS['h-flow_deposits']({})).length, 1);
  const input = { action: 'confirm_deposits', ids: r.ids };
  assert(/INV-2001/.test(await readBack('flow_do', input)));
  assert(/^I would/.test((await act(input, { dry: true })).said));
  equal((await one('SELECT status FROM bank_deposits')).status, 'new');
  const done = await act(input);
  assert(done.ok, done.error);
  equal((await one('SELECT status FROM invoices')).status, 'paid');
  assert((await act(input)).error);
}));

test('an open quote under cost is flagged before it is invoiced', () => db(async () => {
  const q = await one(`INSERT INTO quotes (number, email, name, status, total) VALUES ('Q-1','a@example.com','Ann','open',90) RETURNING id`);
  await query(`INSERT INTO quote_items (quote_id, description, sku, amount, cost) VALUES ($1,'Stove','U-2',80,200)`, [q.id]);
  const r = await look('under_cost');
  assert(/1 line/.test(r.say) && /cost \$200/.test(r.rows[0]), JSON.stringify(r));
  equal((await PLANS['h-flow_under_cost']({})).length, 1);
}));

test('due tomorrow goes to the rep, never Multani; today\'s collections add up', () => db(async () => {
  await invoice('INV-3', { due: day(1) });
  await invoice('INV-4', { due: day(1), name: 'Multani Homes' });
  const items = await PLANS['h-flow_due_tomorrow']({});
  equal(items.map((i) => i.ref), [`INV-3:${day(1)}`]);
  assert(/2 balances/.test((await look('due_tomorrow')).say));
  assert(/1 balance /.test((await look('due_tomorrow', {}, { caller: 'Staff' })).say));
  const j = await createJob({ customerName: 'Ann Lee', address: '1 Main St', jobDate: today, type: 'delivery' }, 'test@example.com');
  await query('UPDATE jobs SET collect_cash = 40 WHERE id = $1', [j.id ?? j.job?.id]);
  const cash = await look('cash_today');
  assert(/\$40\.00 to collect/.test(cash.say), cash.say);
}));

test('identical bank charges, fuel per van and missing HST', () => db(async () => {
  for (const [ext, d] of [['a', today], ['b', day(-2)], ['c', day(-20)]]) {
    await query(`INSERT INTO expenses (incurred_on, category, vendor, amount, source, ext_id) VALUES ($1::date,'Software','Acme Hosting',20,'plaid',$2)`, [d, ext]);
  }
  equal((await look('double_charges')).rows.length, 1);
  equal((await PLANS['h-flow_double_charges']({})).length, 1);
  await query(`INSERT INTO dispatch_expenses (expense_date, kind, amount) VALUES ($1::date,'gas',60)`, [today]);
  const fuel = await look('fuel_by_van');
  assert(/NO receipt/.test(fuel.rows[0]) && /\$60/.test(fuel.say), JSON.stringify(fuel));
  equal((await PLANS['h-flow_fuel']({})).length, 1);
  const hst = await look('hst_missing');
  assert(/no HST answer/.test(hst.say) && hst.rows.length >= 1, hst.say);
  equal((await PLANS['h-flow_hst']({ now: new Date('2026-05-10T15:00:00Z') })), []);
}));

test('duplicates merge to the hand-off task; paid closes; void drops', () => db(async () => {
  await invoice('INV-10'); await invoice('INV-11', { status: 'paid' }); await invoice('INV-12', { status: 'void' });
  const a = await task('Chase INV-10: Pat owes $113');
  const b = await task('Chase INV-10: Pat owes $113', { by: HANDOFF_BY });
  const paid = await task('Chase INV-11: Lee owes $5');
  const dead = await task('Chase INV-12: Kim owes $5');
  const keepIt = await task('Deliver a part for INV-11');

  equal((await look('duplicates')).rows.length, 1);
  assert(/^I would/.test((await act({ action: 'merge_tasks' }, { dry: true })).said));
  assert((await act({ action: 'merge_tasks' })).ok);
  equal([(await status(a)).status, (await status(b)).status], ['dropped', 'open']);

  equal((await look('done_already')).rows.length, 1);
  assert((await act({ action: 'close_done' }, { dry: true })).said);
  equal((await status(paid)).status, 'open');
  assert((await act({ action: 'close_done' })).ok);
  equal([(await status(paid)).status, (await status(keepIt)).status], ['done', 'open']);

  assert(/void/.test((await look('dead')).rows[0]));
  assert((await act({ action: 'drop_dead' }, { dry: true })).said);
  assert((await act({ action: 'drop_dead' })).ok);
  const d = await status(dead);
  assert(d.status === 'dropped' && /void/.test(d.outcome), JSON.stringify(d));
}));

test('one owner and one date; tasks move off somebody who is away', () => db(async () => {
  await employee('Sam Seller', 'sam@example.com');
  await employee('Robin Cover', 'robin@example.com');
  const c = await customer('Ann', 'ann@example.com');
  const f = await one(`INSERT INTO customer_tasks (customer_id, title) VALUES ($1,'Call about the stove') RETURNING id`, [c]);
  equal((await look('unowned')).rows.length, 1);
  const own = { action: 'own_task', list: 'followup', id: f.id, who: 'Robin', date: day(1) };
  assert((await act(own, { dry: true })).said);
  assert((await act(own)).ok);
  equal((await look('unowned')).rows.length, 0);

  const t = await task('Sweep the bay');
  const m = await task('Ring Multani about the order');
  await query(`INSERT INTO manager_absences (who, who_email, day) VALUES ('Sam Seller','sam@example.com',$1::date)`, [today]);
  equal((await look('off_tasks')).rows.length, 2);
  assert((await act({ action: 'move_off' })).error);
  assert((await act({ action: 'move_off', who: 'Robin' }, { dry: true })).said);
  equal((await status(t)).owner_name, 'Sam Seller');
  assert((await act({ action: 'move_off', who: 'Robin' })).ok);
  equal([(await status(t)).owner_name, (await status(m)).owner_name], ['Robin Cover', 'Sam Seller']);
}));

test('the second push needs a reason, once; top three, stuck and day end show it', () => db(async () => {
  const e = await employee('Sam Seller', 'sam@example.com');
  await query('INSERT INTO staff_shifts (employee_id, started_at) VALUES ($1, now())', [e]);
  const t = await task('Count the shelf');
  await task('Ring Multani', {});
  const push = (n, extra = {}) => act({ action: 'push_task', id: t, date: day(n), ...extra });
  assert((await act({ action: 'push_task', id: t, date: day(1) }, { dry: true })).said);
  equal((await status(t)).due, day(-3));
  assert((await push(1)).ok);
  assert(/Why is it moving/.test((await push(2)).error));
  assert((await push(2, { reason: 'waiting for the key' })).ok);
  assert((await push(3)).ok, 'the reason is only asked once');
  assert(/waiting for the key/.test((await look('day_end')).rows.join(' ')));

  const why = await task('Wash the van', { due: today });
  assert((await act({ action: 'note_why', id: why, reason: 'no water' }, { dry: true })).said);
  assert((await act({ action: 'note_why', id: why, reason: 'no water' })).ok);
  const end = await look('day_end');
  assert(end.rows.some((r) => /Why: no water/.test(r)), JSON.stringify(end));

  assert(/pushed 3 times/.test((await look('stuck')).rows.join(' ')));
  equal((await PLANS['h-flow_stuck']({})).length, 1);
  equal((await PLANS['h-flow_day_end']({})).length, 1);
  const top = await look('top_three', { who: 'Sam' });
  assert(top.rows.length === 3, JSON.stringify(top));
  const [mail] = await PLANS['h-flow_top_three']({});
  equal(mail.to, 'sam@example.com');
  assert(!/Multani/.test(mail.body), mail.body);
}));

test('one customer is one call, however many reasons', () => db(async () => {
  await invoice('INV-20', { due: day(-4), name: 'Ann' });
  const c = await customer('Ann', 'inv-20@example.com');
  await query(`INSERT INTO customer_tasks (customer_id, title, due_on) VALUES ($1,'Call about delivery',$2::date)`, [c, today]);
  const r = await look('call_list');
  equal(r.rows.length, 1, JSON.stringify(r));
  assert(/INV-20/.test(r.rows[0]) && /delivery/.test(r.rows[0]), r.rows[0]);
}));
