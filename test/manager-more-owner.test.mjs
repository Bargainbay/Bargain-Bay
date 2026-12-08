// What needs him, his answers one at a time, his promises, meeting preparation,
// the journal, cover while away, habits, the handbook and what to stop.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { ensureTaskSchema } from '../lib/manager-chase.js';
import { ensureCompanySchema } from '../lib/manager-brain-company.js';
import { setPlaybook } from '../lib/playbook.js';
import { torontoToday, SERVICE_EMAIL } from '../lib/constants.js';
import {
  TOOLS_YOU, NAMES_YOU, GATED_YOU, JOBS_YOU, PLANS_YOU, runToolYOU, readBackYOU, ensureOwnerSchema
} from '../lib/manager-more-owner.js';

suite('manager — the owner\'s desk');

const today = torontoToday();
const day = (d) => new Date(Date.parse(`${today}T12:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);
const log = [];
const said = async (...a) => { log.push(a); };
const mails = [];
const mail = async (m) => { mails.push(m); return { ok: true }; };
const ask = (report, extra = {}) => runToolYOU('owner_desk', { report, ...extra }, { callId: 1 }, said);
const record = (input, extra = {}) => runToolYOU('owner_record', input, { callId: 1, mail, ...extra }, said);
const one = async (sql, p) => (await query(sql, p)).rows[0];
const count = async (t) => (await one(`SELECT count(*)::int AS n FROM ${t}`)).n;

async function db(fn) {
  const realFetch = globalThis.fetch;
  const admins = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = 'boss@example.com';
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    await ensureTaskSchema();
    await ensureCompanySchema();
    await ensureOwnerSchema();
    log.length = 0; mails.length = 0;
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    if (admins === undefined) delete process.env.ADMIN_EMAILS; else process.env.ADMIN_EMAILS = admins;
    done();
  }
}

const person = (name, email) => query('INSERT INTO employees (name, email, hourly_rate, phone) VALUES ($1,$2,20,$3)', [name, email, '4165550111']);
const approval = (status, extra = {}) => one(
  `INSERT INTO invoice_approval_requests (requested_by, requested_name, payload, payload_hash, reason, customer, total, status, requested_at, decided_at, decision_note)
   VALUES ('rep@example.com','Rita',$1::jsonb,$2,'under',$3,$4,$5, now() - interval '3 days', $6, $7) RETURNING id`,
  [JSON.stringify({ items: extra.items || [] }), `h${Math.random()}`, extra.customer || 'Ann', extra.total || 500, status, status === 'pending' ? null : new Date(), extra.note || null]);

test('two tools, the writing one gated, every job off with a plan', () => {
  equal(TOOLS_YOU.map((t) => t.name), ['owner_desk', 'owner_record']);
  equal([...NAMES_YOU], ['owner_desk', 'owner_record']);
  equal([...GATED_YOU], ['owner_record']);
  for (const [k, j] of Object.entries(JOBS_YOU)) {
    assert(PLANS_YOU[k], k);
    equal(j.defaultOn, false, k);
    equal(j.audience, 'owner', k);
  }
});

test('with nothing on record it says nothing needs him, and every report answers', () => db(async () => {
  equal((await ask('needs_me')).headline, 'Nothing needs you right now.');
  for (const report of ['decisions', 'my_promises', 'journal', 'handover', 'costly_habits', 'handbook', 'stop_doing']) {
    const r = await ask(report);
    assert(r.headline && !r.error, `${report}: ${r.error}`);
    equal(r.missing || [], [], report);
  }
  const bank = await ask('meeting_prep', { meeting: 'bank' });
  assert(bank.headline && !bank.error);
  for (const k of Object.keys(PLANS_YOU)) equal(await PLANS_YOU[k]({}), [], k);
}));

test('the decision queue names one gated tool per answer and changes nothing', () => db(async () => {
  const a = await approval('pending');
  const b = await approval('pending', { customer: 'Bob' });
  await query(`INSERT INTO marketing_posts (brand, channel, title) VALUES ('Bargain Bay','reel','Fridges')`);
  const r = await ask('decisions');
  equal(r.queue.length, 3);
  equal(r.queue[0].yes, { tool: 'decide_approval', input: { approval_id: a.id, decision: 'approve' } });
  equal(r.queue[1].no, { tool: 'decide_approval', input: { approval_id: b.id, decision: 'reject' } });
  equal(r.queue[2].yes.tool, 'decide_marketing_post');
  assert(/ONE at a time/.test(r.how));
  equal((await one(`SELECT count(*)::int AS n FROM invoice_approval_requests WHERE status = 'pending'`)).n, 2);
  assert(/3 yes or no answers/.test((await ask('needs_me')).rows[0]));
  const [m] = await PLANS_YOU.you_decisions({ now: new Date(Date.now() + 2 * 86400_000) });
  equal(m.to, SERVICE_EMAIL);
}));

test('his promises are his, not the staff\'s', () => db(async () => {
  const made = await record({ action: 'my_promise', what: 'call the landlord', due_on: day(-2) });
  assert(made.ok, made.error);
  await query(`INSERT INTO manager_promises (who, what, due_on) VALUES ('Dina','count parts',$1::date)`, [day(-1)]);
  const r = await ask('my_promises');
  equal(r.rows.length, 1);
  assert(/call the landlord, 2 days late/.test(r.rows[0]), r.rows[0]);
  const [m] = await PLANS_YOU.you_promises({});
  assert(/landlord/.test(m.body) && !/count parts/.test(m.body));
}));

test('dry writes and sends nothing', () => db(async () => {
  await person('Dina', 'dina@example.com');
  for (const input of [
    { action: 'journal_add', entry: 'Signed the lease' }, { action: 'my_promise', what: 'pay', due_on: day(1) },
    { action: 'away_plan', to: day(5), covers: [{ who: 'Dina', area: 'sales' }] }, { action: 'email_handbook' }
  ]) {
    const r = await record(input, { dry: true });
    assert(r.ok && /^would /.test(r.said), input.action);
  }
  equal(await count('manager_journal'), 0);
  equal(await count('manager_promises'), 0);
  equal(await count('manager_handovers'), 0);
  equal(mails.length, 0);
  equal(log.length, 0);
}));

test('the journal can be asked about', () => db(async () => {
  assert((await record({ action: 'journal_add', entry: 'Signed a two year lease on the warehouse' })).ok);
  assert((await record({ action: 'journal_add', entry: 'Bought a lot of dishwashers from SecondShop' })).ok);
  assert((await record({ action: 'journal_add', entry: 'later', day: day(3) })).error);
  const r = await ask('journal', { q: 'what did we do about the lease?' });
  equal(r.rows.length, 1);
  assert(/two year lease/.test(r.rows[0]));
  equal((await ask('journal', { q: 'forklift' })).rows, []);
}));

test('cover is written down and grants nothing', () => db(async () => {
  await person('Dina', 'dina@example.com');
  const before = [await count('staff_access'), await count('employees'), await count('users')];
  assert((await record({ action: 'away_plan', to: day(5), covers: [{ who: 'Nobody Here', area: 'sales' }] })).error);
  const r = await record({ action: 'away_plan', to: day(5), covers: [{ who: 'Dina', area: 'approvals' }] });
  assert(r.ok, r.error);
  equal([await count('staff_access'), await count('employees'), await count('users')], before);
  equal(mails.length, 0);
  const h = await ask('handover');
  assert(/approvals: Dina \(is not an admin/.test(h.rows[0]), h.rows[0]);
  assert(/Nobody named for money/.test(h.headline), h.headline);
  assert((await record({ action: 'email_handover' })).ok);
  equal(mails.map((m) => m.to), [SERVICE_EMAIL]);
  assert((await record({ action: 'away_end' })).ok);
  assert(/No time away/.test((await ask('handover')).headline));
}));

test('supplier preparation reads their invoices', () => db(async () => {
  await query(`INSERT INTO suppliers (name, name_key, terms_days) VALUES ('Second Shop','secondshop',30)`);
  await query(`INSERT INTO purchase_invoices (vendor, invoice_number, invoice_date, subtotal, total) VALUES ('SecondShop','S1',$1::date,1000,1130)`, [day(-10)]);
  const r = await ask('meeting_prep', { who: 'second shop' });
  assert(!r.error, r.error);
  equal(r.missing, []);
  assert(r.rows.some((x) => /Terms: 30 days/.test(x)) && r.rows.some((x) => /1 invoice,/.test(x)), r.rows.join('|'));
  assert((await ask('meeting_prep', { who: 'Nobody Ltd' })).error);
}));

test('habits are counted from records, with the shortfall', () => db(async () => {
  await query(`INSERT INTO products (sku, make, model, category, title, condition, price, cost) VALUES ('A1','LG','X','Range','LG X','Refurbished',500,400)`);
  for (let i = 0; i < 3; i += 1) await approval('approved', { items: [{ sku: 'A1', amount: 300 }], note: 'ok for him' });
  const r = await ask('costly_habits');
  equal(r.missing, []);
  assert(r.rows.some((x) => /approved 3 sales .*3 units .*\$300\.00 short/.test(x)), r.rows.join('|'));
}));

test('the handbook carries his rules and journal, and goes only to him', () => db(async () => {
  await setPlaybook('Always ring back the same day.', { dept: 'manager_rules' });
  await record({ action: 'journal_add', entry: 'We stopped taking gas ranges without a hose' });
  const h = await ask('handbook');
  assert(/ring back the same day/.test(h.text) && /gas ranges/.test(h.text));
  assert((await record({ action: 'email_handbook' })).ok);
  equal(mails.map((m) => m.to), [SERVICE_EMAIL]);
}));

test('a job that repeats itself is suggested for stopping, not switched off', () => db(async () => {
  await query(`CREATE TABLE IF NOT EXISTS manager_auto_sends (job text NOT NULL, ref text NOT NULL, at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'claimed', sent_to text, body text, reason text, PRIMARY KEY (job, ref))`);
  // collect_check is on by default.
  for (let i = 0; i < 6; i += 1) await query(`INSERT INTO manager_auto_sends (job, ref, status, body) VALUES ('collect_check',$1,'sent','same words')`, [`r${i}`]);
  const r = await ask('stop_doing');
  equal(r.switchOff, [{ job: 'collect_check', tool: 'set_auto_job', input: { job: 'collect_check', state: 'off' } }]);
  equal(await count('settings'), 0);
}));

test('the read-back says what will happen', async () => {
  assert(/gives nobody new access/.test(await readBackYOU('owner_record', { action: 'away_plan', to: day(2), covers: [{ who: 'Dina', area: 'sales' }] })));
  assert(/you will call Bob/.test(await readBackYOU('owner_record', { action: 'my_promise', what: 'to call Bob', due_on: day(1) })));
});
