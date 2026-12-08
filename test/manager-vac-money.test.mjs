// The stand-in on money: supplier sign-off, chasing, plans inside his terms, the
// cash line, payroll and the bank watch. No network: mail is passed in.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { setSetting } from '../lib/settings.js';
import { ensureFinanceSchema } from '../lib/finance.js';
import { ensureBankActivitySchema } from '../lib/bank-activity.js';
import { torontoToday } from '../lib/constants.js';
import { runToolVM } from '../lib/manager-mandate.js';
import {
  TOOLS_VY, NAMES_VY, GATED_VY, JOBS_VY, PLANS_VY, runToolVY, readBackVY, precheckVY,
  ensureVacMoneySchema, spendingFrozen
} from '../lib/manager-vac-money.js';

suite('manager — standing in on money');

const today = torontoToday();
const ago = (d) => new Date(Date.parse(`${today}T12:00:00Z`) - d * 86400_000).toISOString().slice(0, 10);
const mails = [];
const log = [];
const said = async (...a) => { log.push(a); };
const mail = async (m) => { mails.push(m); return { ok: true }; };
const ctx = (extra = {}) => ({ caller: 'Owner', callId: 1, dept: 'gm', mail, ...extra });
const ask = (report, input = {}, extra = {}) => runToolVY('cover_money', { report, ...input }, ctx(extra), said);
const act = (action, input = {}, extra = {}) => runToolVY('cover_money_act', { action, ...input }, ctx(extra), said);
const one = async (sql, p) => (await query(sql, p)).rows[0];
const count = async (table) => (await one(`SELECT count(*)::int AS n FROM ${table}`)).n;

async function db(fn) {
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    await ensureFinanceSchema();
    await ensureBankActivitySchema();
    await ensureVacMoneySchema();
    mails.length = 0; log.length = 0;
    await fn();
  } finally { done(); }
}

const balance = (amount, hoursOld = 1) => setSetting('bank_balance_snapshot', {
  at: new Date(Date.now() - hoursOld * 3600_000).toISOString(), accounts: [{ type: 'depository', available: amount, current: amount }]
});
const vacation = (flags = {}) => runToolVM('vacation_set', { action: 'start', to: ago(-10), ...flags }, { caller: 'Owner' });

async function invoice(number, { total = 1000, days = 10, status = 'open', email = 'ann@shop.ca', paid = 0 } = {}) {
  const { id } = await one(
    `INSERT INTO invoices (number, email, name, status, total, subtotal, hst, due_date) VALUES ($1,$2,'Ann Lee',$3,$4,$4,0,$5::date) RETURNING id`,
    [number, email, status, total, ago(days)]);
  if (paid) await query(`INSERT INTO invoice_payments (invoice_id, amount, method) VALUES ($1,$2,'cash')`, [id, paid]);
  return id;
}
async function bill(supplier, number, total, daysAgo, terms = 30) {
  const s = await one(`SELECT id FROM suppliers WHERE name = $1`, [supplier])
    || await one(`INSERT INTO suppliers (name, name_key, terms_days) VALUES ($1,$2,$3) RETURNING id`, [supplier, supplier.toLowerCase(), terms]);
  await query('INSERT INTO purchase_invoices (vendor, invoice_number, invoice_date, total, supplier_id) VALUES ($1,$2,$3::date,$4,$5)',
    [supplier, number, ago(daysAgo), total, s.id]);
}
const line = (id, who, amount, days, extra = '') => query(
  `INSERT INTO expenses (incurred_on, vendor, amount, source, ext_id, bank_desc) VALUES ($1::date,$2,$3,'plaid',$4,$5)`,
  [ago(days), who, amount, `plaid:${id}`, extra]);

test('shape: one read, one gated write, jobs off by default, no clash', () => {
  equal(TOOLS_VY.map((t) => t.name), ['cover_money', 'cover_money_act']);
  assert(NAMES_VY.has('cover_money') && GATED_VY.has('cover_money_act') && !GATED_VY.has('cover_money'));
  assert(Object.values(JOBS_VY).every((j) => j.defaultOn === (j.audience !== 'customer')));
  equal(Object.keys(PLANS_VY), Object.keys(JOBS_VY));
});

test('anybody but the owner is refused, reading or writing', () => db(async () => {
  for (const caller of ['staff:Sam', undefined]) {
    const r = await runToolVY('cover_money', { report: 'payroll' }, { caller }, said);
    assert(/only for the owner/.test(r.error), r.error);
    const w = await runToolVY('cover_money_act', { action: 'set_cash_line', line: 5 }, { caller }, said);
    assert(/only for the owner/.test(w.error));
  }
}));

test('supplier week: oldest first, what does not fit waits, sign-off pays nothing', () => db(async () => {
  await bill('Alpha', 'A-1', 800, 90);
  await bill('Beta', 'B-1', 700, 40);
  await bill('Gamma', 'G-1', 100, 5);
  await balance(2000);
  await act('set_cash_line', { line: 1000 });
  const r = await ask('supplier_week');
  assert(/pay \$800/.test(r.headline), r.headline);
  assert(/Alpha A-1/.test(r.rows[0]));
  assert(r.rows.some((x) => /Waits.*Beta/.test(x)), JSON.stringify(r.rows));
  assert(!r.rows.some((x) => /G-1/.test(x)), 'not due for weeks');
  const dry = await act('sign_off_week', {}, { dry: true });
  assert(/^I would/.test(dry.said));
  equal(await count('manager_vy_runs'), 0);
  await act('sign_off_week');
  equal(Number((await one('SELECT total FROM manager_vy_runs')).total), 800);
  equal((await one('SELECT count(*)::int AS n FROM purchase_invoices WHERE paid_at IS NOT NULL')).n, 0);
}));

test('cash line: no line approves nothing, under it spending is frozen, an old figure is said', () => db(async () => {
  await balance(500);
  assert(/no cash line/.test((await act('approve_spend', { amount: 10, what: 'tape' })).error));
  await act('set_cash_line', { line: 1000 });
  assert(await spendingFrozen());
  assert(/frozen/.test((await act('approve_spend', { amount: 10, what: 'tape' })).error));
  await act('tell_staff');
  equal(mails.length, 2);
  assert(mails.every((m) => !/\$\d/.test(m.html)), 'no figures to staff');
  await balance(5000, 100);
  const old = await ask('spend_check', { amount: 100 });
  assert(/too old/.test(old.headline), old.headline);
  await balance(5000);
  assert(/under your line/.test((await act('approve_spend', { amount: 4500, what: 'a lot' })).error));
  await act('approve_spend', { amount: 100, what: 'tape' });
  equal(await count('manager_vy_spends'), 1);
}));

test('reminders: once a week, firmer, never a held or part-refunded invoice', () => db(async () => {
  const id = await invoice('INV-1', { days: 10 });
  await invoice('INV-2', { status: 'void', email: 'v@shop.ca' });
  await invoice('INV-3', { status: 'paid', email: 'p@shop.ca' });
  const ref = await invoice('INV-4', { email: 'r@shop.ca' });
  await query('UPDATE invoices SET refund_total = 50 WHERE id = $1', [ref]);
  await invoice('INV-5', { email: 'h@shop.ca' });
  await act('hold_invoice', { invoice: 'INV-5', reason: 'says it arrived dented' });

  assert(/Payment reminder: INV-1/.test(await readBackVY('cover_money_act', { action: 'send_reminder', invoice: 'INV-1' }, ctx())));
  equal(mails.length, 0);
  await act('send_reminder', { invoice: 'INV-1' });
  equal(mails.length, 1);
  assert(/last 7 days/.test((await act('send_reminder', { invoice: 'INV-1' })).error));
  for (const n of ['INV-2', 'INV-3', 'INV-4', 'INV-5']) assert((await act('send_reminder', { invoice: n })).error, n);
  equal(mails.length, 1);
  await query(`UPDATE manager_vy_reminders SET at = now() - interval '8 days' WHERE invoice_id = $1`, [id]);
  await act('send_reminder', { invoice: 'INV-1' });
  assert(/^Second reminder/.test(mails[1].subject), mails[1].subject);
}));

test('the chase job is silent unless he is away and allowed it', () => db(async () => {
  await invoice('INV-1');
  equal(await PLANS_VY.vy_chase({}), []);
  await vacation();
  equal(await PLANS_VY.vy_chase({}), []);
  await runToolVM('vacation_set', { action: 'change', chase_invoices: true }, { caller: 'Owner' });
  const items = await PLANS_VY.vy_chase({ dry: true });
  equal(items.map((i) => i.to), ['ann@shop.ca']);
  equal(await count('manager_vy_reminders'), 0);
  equal(mails.length, 0);
}));

test('plans: none without his terms, only inside them, and then not chased', () => db(async () => {
  await invoice('INV-1', { total: 1000 });
  assert(/no plan is offered/.test((await ask('plan_offer', { invoice: 'INV-1' })).error));
  await act('set_plan_terms', { max_instalments: 4, min_deposit_pct: 25, max_weeks: 8 });
  const offer = await ask('plan_offer', { invoice: 'INV-1', deposit: 50, instalments: 12 });
  assert(/Outside your terms/.test(offer.headline), offer.headline);
  assert((await act('agree_plan', { invoice: 'INV-1', deposit: 50, instalments: 4 })).error);
  equal((await precheckVY('cover_money_act', { action: 'agree_plan', invoice: 'INV-1', deposit: 250, instalments: 3 }, ctx())), null);
  await act('agree_plan', { invoice: 'INV-1', deposit: 250, instalments: 3 });
  const plan = await one('SELECT parts FROM manager_vy_plans');
  equal(plan.parts.reduce((a, p) => a + p.amount, 0), 1000);
  equal(mails.length, 0);
  const late = await ask('late_invoices');
  assert(/keeping to it/.test(late.notChasing[0]), JSON.stringify(late));
}));

test('payroll: prepared from the clock, the odd ones named, nothing posted', () => db(async () => {
  const mon = new Date(`${today}T12:00:00Z`);
  mon.setUTCDate(mon.getUTCDate() - ((mon.getUTCDay() + 6) % 7) - 7);
  const day = mon.toISOString().slice(0, 10);
  const e = await one(`INSERT INTO employees (email, name, hourly_rate) VALUES ('a@x.ca','Ardy',20) RETURNING id`);
  await query(`INSERT INTO staff_shifts (employee_id, started_at, ended_at, rate) VALUES ($1, $2::timestamptz, $3::timestamptz, 20)`,
    [e.id, `${day}T13:00:00Z`, `${day}T21:00:00Z`]);
  const r = await ask('payroll');
  assert(/\$160/.test(r.headline), r.headline);
  assert(r.unusual.some((x) => /no pay in the four weeks/.test(x)), JSON.stringify(r.unusual));
  await act('email_payroll');
  equal(mails.length, 1);
  equal(await count('pay_ledger'), 0);
}));

test('bank watch: a new payee and an NSF fee; marked ones go quiet, a dead feed is said', () => db(async () => {
  for (let i = 0; i < 4; i += 1) await line(`h${i}`, 'Hydro One', 100, 30 + i * 30);
  await line('n1', 'Hydro One', 101, 1);
  await line('n2', 'Mystery Co', 900, 1);
  await line('n3', 'TD', 48, 1, 'NSF FEE');
  const r = await ask('bank_watch');
  equal(r.rows.length, 2);
  assert(/Mystery Co.*first time/.test(r.rows[0]), r.rows[0]);
  const id = /Line (e\d+)/.exec(r.rows[0])[1];
  await act('mark_expected', { id });
  equal((await ask('bank_watch')).rows.length, 1);
  const stale = await ask('bank_watch', {}, { now: new Date(Date.now() + 20 * 86400_000) });
  assert(/not an all clear/.test(stale.headline), stale.headline);
}));

test('every job is silent at home, and writes nothing when it speaks', () => db(async () => {
  await bill('Alpha', 'A-1', 800, 90);
  await balance(100);
  await act('set_cash_line', { line: 1000 });
  await line('n2', 'Mystery Co', 900, 1);
  for (const [key, plan] of Object.entries(PLANS_VY)) equal(await plan({ dry: true }), [], key);
  await vacation();
  assert((await PLANS_VY.vy_supplier_week({ dry: true })).length === 1);
  equal((await PLANS_VY.vy_cash_freeze({ dry: true })).length, 3);
  assert((await PLANS_VY.vy_bank_watch({ dry: true })).length === 1);
  equal(await count('manager_vy_runs'), 0);
  equal(mails.length, 0);
}));
