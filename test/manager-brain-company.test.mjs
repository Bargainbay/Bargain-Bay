// Promises, decision reviews, the case against, one-person jobs, first week,
// workload, huddle, what-ifs, his usual answers, and what the Manager did.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { torontoToday } from '../lib/constants.js';
import { TOOLS_CO, NAMES_CO, GATED_CO, JOBS_CO, PLANS_CO, runToolCO, readBackCO } from '../lib/manager-brain-company.js';

suite('manager — the company view');

const today = torontoToday();
const day = (d) => new Date(Date.parse(`${today}T12:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);
const at = (d) => `${day(d)}T16:00:00Z`;
const log = [];
const said = async (...a) => { log.push(a); };
const texts = [];
const send = async (m) => { texts.push(m); return { ok: true }; };
const ask = (report, extra = {}) => runToolCO('company_insight', { report, ...extra }, { callId: 1 }, said);
const record = (input, extra = {}) => runToolCO('company_record', input, { callId: 1, send, ...extra }, said);

async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    log.length = 0; texts.length = 0;
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    done();
  }
}

const person = (name, email, extra = {}) => query(
  'INSERT INTO employees (name, email, hourly_rate, phone, role_label) VALUES ($1,$2,$3,$4,$5)',
  [name, email, extra.rate ?? 20, extra.phone ?? '4165550111', extra.role ?? 'Warehouse']);
let seq = 0;
async function sale(daysAgo, price, cost = price / 2) {
  seq += 1;
  const { rows: [o] } = await query(
    `INSERT INTO orders (order_number, email, status, subtotal, hst, total, created_at) VALUES ($1,'c@example.com','delivered',$2,0,$2,$3) RETURNING id`,
    [`BB-T${seq}`, price, at(-daysAgo)]);
  await query(`INSERT INTO order_items (order_id, sku, title, price, cost) VALUES ($1,$2,'Fridge',$3,$4)`, [o.id, `S${seq}`, price, cost]);
}

test('two tools, one of them gated, every job has a plan', () => {
  equal([...NAMES_CO], ['company_insight', 'company_record']);
  equal([...GATED_CO], ['company_record']);
  equal(Object.keys(JOBS_CO), Object.keys(PLANS_CO));
  for (const j of Object.values(JOBS_CO)) assert(j.audience !== 'customer');
  for (const t of TOOLS_CO) assert(t.description.length < 260, t.name);
});

test('every report answers on an empty database', () => db(async () => {
  const inputs = {
    promises: {}, decision_review: {}, devils_advocate: { move: 'truck' }, single_points: {}, trainer: { role: 'driver' },
    workload: {}, huddle: {}, what_if_business: { scenario: 'second_truck' }, your_calls: {}, earns_keep: {}
  };
  for (const [report, extra] of Object.entries(inputs)) {
    const r = await ask(report, extra);
    assert(r.headline && Array.isArray(r.rows) && r.rows.length <= 8, `${report}: ${JSON.stringify(r)}`);
  }
  equal(log.length, 0);
}));

test('a promise is written down, chased once it is late, and closed', () => db(async () => {
  await person('Sam Roy', 'sam@example.com');
  assert(/By which day/.test((await record({ action: 'add_promise', who: 'Sam', what: 'send the bill' })).error), 'no day');
  const input = { action: 'add_promise', who: 'Sam', what: 'will send the bill', due_on: day(-2) };
  assert(/Sam will send the bill by/.test(await readBackCO('company_record', input)), 'readback');
  assert(/^would /.test((await record(input, { dry: true })).said), 'dry');
  equal((await ask('promises')).rows.length, 0, 'dry wrote');
  const r = await record(input);
  assert(r.ok && /Sam Roy/.test(r.said), JSON.stringify(r));
  assert((await record(input)).error, 'dup');
  await record({ action: 'add_promise', who: 'Acme Supply', what: 'deliver the parts', due_on: day(3) });
  const list = await ask('promises');
  assert(/1 promise overdue, 1 not yet due/.test(list.headline), list.headline);

  const mail = await PLANS_CO.promise_overdue({});
  assert(mail.length === 1 && mail[0].channel === 'email' && !/Acme/.test(mail[0].body), JSON.stringify(mail));
  await query(`CREATE TABLE IF NOT EXISTS manager_auto_sends (job text, ref text, at timestamptz DEFAULT now(), status text DEFAULT 'sent', sent_to text, body text, reason text, PRIMARY KEY (job, ref))`);
  await query(`INSERT INTO manager_auto_sends (job, ref) VALUES ('promise_overdue', $1)`, [mail[0].ref]);
  equal((await PLANS_CO.promise_overdue({})).length, 0, 'repeat');
  const nudge = await PLANS_CO.promise_nudge({});
  assert(nudge.length === 1 && nudge[0].to === '4165550111', JSON.stringify(nudge));

  assert((await record({ action: 'close_promise', promise_id: r.id, status: 'kept' })).ok, 'close');
  assert((await record({ action: 'close_promise', promise_id: r.id })).error, 'close twice');
  const after = await ask('promises');
  assert(/1 kept, 0 broken/.test(after.last90Days), JSON.stringify(after));
}));

test('a decision is compared 30 days either side, and said to be correlation', () => db(async () => {
  await query(`INSERT INTO manager_decisions (decision, expect, check_on, created_at) VALUES ('Raise delivery to $95','same sales',$1,$2)`, [day(-10), at(-40)]);
  await sale(50, 1000); await sale(55, 1000); await sale(20, 500);
  const r = await ask('decision_review');
  assert(/Raise delivery/.test(r.headline), r.headline);
  assert(r.rows.some((x) => /Sales before tax: \$2,000.* before, \$500.* after \(down 75%\)/.test(x)), r.rows.join(' | '));
  assert(/not proof/.test(r.caution));
  const alert = await PLANS_CO.decision_slid({});
  assert(alert.length === 1 && /not proof/.test(alert[0].html), JSON.stringify(alert));
}));

test('the case against uses recorded figures and names what is missing', () => db(async () => {
  await sale(20, 900);
  await query(`INSERT INTO products (sku, title, price, cost) VALUES ('P1','Fridge',500,200),('P2','Stove',400,100)`);
  await query(`INSERT INTO invoices (number, email, status, total, due_date) VALUES ('INV-1','a@example.com','open',750,$1)`, [day(-5)]);
  const r = await ask('devils_advocate', { move: 'lot', amount: 20000 });
  assert(r.rows.some((x) => /\$750.* past due/.test(x)), r.rows.join(' | '));
  assert(r.rows.some((x) => /2 units already on sale/.test(x)), r.rows.join(' | '));
  assert(r.missing.includes('the bank balance'), JSON.stringify(r.missing));
}));

test('a job only one person ever does is named', () => db(async () => {
  for (let i = 0; i < 6; i += 1) {
    await query(`INSERT INTO unit_moves (sku, location, moved_by, moved_by_name) VALUES ($1,'V1','sam@example.com','Sam Roy')`, [`A${i}`]);
    await query(`INSERT INTO jobs (type, status, created_by, created_by_name) VALUES ('delivery','unscheduled',$1,$2)`, i % 2 ? ['sam@example.com', 'Sam'] : ['lee@example.com', 'Lee']);
  }
  const r = await ask('single_points');
  equal(r.rows, ['moving units in the warehouse: only Sam Roy (6 times)']);
}));

test('trainer adds the owner playbook when there is one', () => db(async () => {
  assert(/written no/.test((await ask('trainer', { role: 'sales' })).note));
  const { setPlaybook } = await import('../lib/playbook.js');
  await setPlaybook('Always offer the delivery before the customer asks.', { dept: 'sales' });
  const r = await ask('trainer', { role: 'sales rep' });
  assert(r.rows.some((x) => /offer the delivery/.test(x)) && r.rows.length <= 8, r.rows.join(' | '));
  assert((await ask('trainer', {})).error);
}));

test('workload: overloaded, room, and nothing recorded kept apart', () => db(async () => {
  await person('Busy Bee', 'bee@example.com');
  await person('Free Fred', 'fred@example.com');
  await person('Quiet Quinn', 'quinn@example.com');
  const id = async (email) => (await query('SELECT id FROM employees WHERE email = $1', [email])).rows[0].id;
  const shift = async (email, d, hours) => query('INSERT INTO staff_shifts (employee_id, started_at, ended_at, rate) VALUES ($1,$2,$3,20)',
    [await id(email), `${day(-d)}T12:00:00Z`, new Date(Date.parse(`${day(-d)}T12:00:00Z`) + hours * 3600_000).toISOString()]);
  for (let d = 1; d <= 5; d += 1) await shift('bee@example.com', d, 10);
  await shift('fred@example.com', 2, 8);
  const r = await ask('workload');
  assert(/Overloaded: Busy Bee\./.test(r.headline) && /Room: Free Fred/.test(r.headline), r.headline);
  assert(/Quiet Quinn/.test(r.nothingRecorded) && /not the same/.test(r.nothingRecorded));
  assert(!r.rows.some((x) => /Quinn/.test(x)));
  equal((await PLANS_CO.overload_check({})).length, 1);
}));

test('huddle, then the agreed actions become tasks once', () => db(async () => {
  await person('Sam Roy', 'sam@example.com');
  const h = await ask('huddle');
  assert(h.rows.length <= 8 && /Today: 0 stops/.test(h.rows.join(' ')), h.rows.join(' | '));
  const input = { action: 'huddle_actions', actions: [{ who: 'Sam', title: 'Photograph the new fridges' }, { who: 'Nobody Here', title: 'x' }] };
  assert(/make 2 tasks/.test(await readBackCO('company_record', input)));
  const r = await record(input);
  assert(r.ok && r.done.length === 1 && r.notDone.length === 1, JSON.stringify(r));
  assert((await record(input)).error);
  equal(Number((await query('SELECT count(*)::int AS n FROM manager_tasks')).rows[0].n), 1);
}));

test('what-ifs state their sums and assumptions', () => db(async () => {
  await person('Tia Tech', 'tia@example.com', { rate: 25, role: 'Technician' });
  for (let i = 1; i <= 10; i += 1) await sale(i * 3, 1000, 600);
  const p = await ask('what_if_business', { scenario: 'raise_prices' });
  assert(/Raising prices 5%/.test(p.headline) && p.assumptions.length >= 2, p.headline);
  assert(p.rows.some((x) => /11% fewer units/.test(x)), p.rows.join(' | '));
  const t = await ask('what_if_business', { scenario: 'hire_tech' });
  assert(/\$4,333/.test(t.headline) && t.rows.some((x) => /11 EXTRA units/.test(x)), `${t.headline} ${t.rows.join(' | ')}`);
  const v = await ask('what_if_business', { scenario: 'second_truck', daily_cost: 400, days_per_month: 20 });
  assert(/\$8,000/.test(v.headline), v.headline);
}));

test('his usual answer is described, never acted on', () => db(async () => {
  const req = (i, status, total) => query(
    `INSERT INTO invoice_approval_requests (status, requested_by, requested_name, payload, payload_hash, reason, total, decided_at)
     VALUES ($1,'ro@example.com','Ro','{}',$2,'low price',$3,now())`, [status, `h${i}`, total]);
  await req(1, 'approved', 500);
  assert(/too few/.test((await ask('your_calls', { who: 'Ro' })).headline));
  await req(2, 'approved', 550); await req(3, 'approved', 480); await req(4, 'rejected', 5000);
  const r = await ask('your_calls', { who: 'Ro', amount: 500 });
  equal(r.suggestion, 'approve');
  assert(/3 yes, 0 no/.test(r.headline) && /do nothing/.test(r.note), r.headline);
  const a = await ask('your_calls', { kind: 'action', who: 'set list price' });
  equal(a.suggestion, null);
}));

test('earns keep counts actions and claims no savings', () => db(async () => {
  const { logAction } = await import('../lib/manager-actions.js');
  await logAction({ kind: 'chase_quotes', summary: 'raised follow-ups' });
  const { ensureTaskSchema } = await import('../lib/manager-chase.js');
  await ensureTaskSchema();
  await query(`INSERT INTO manager_tasks (title, owner_name, due_on, status, done_at) VALUES ('x','Sam',$1,'done',now())`, [today]);
  await query(`INSERT INTO manager_payments (msg_id, amount_cents, status, resolved_at) VALUES ('m1', 25000, 'paid', now())`);
  const r = await ask('earns_keep');
  const text = r.rows.join(' | ');
  assert(/1 thing done on my own/.test(text) && /1 task set, 1 marked done/.test(text) && /1 e-transfer marked paid by me \(\$250/.test(text), text);
  assert(/not claiming/.test(r.note));
  assert(/nothing recorded/.test((await ask('earns_keep', { month: '2020-01' })).headline));
}));
