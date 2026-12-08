// The Manager standing in on money while the owner is away: the week's supplier
// payments for his sign-off, chasing late invoices a bit firmer each time,
// payment plans inside HIS terms, a spending freeze under HIS cash line, payroll
// prepared and checked, and the bank feed watched for what should not be there.
//
// TWO tools, both HIS line only (these are money figures). `cover_money` reads.
// `cover_money_act` writes after his yes.
//
// NOTHING HERE MOVES MONEY, marks a supplier or payroll paid, deletes, or grants
// access. A "sign-off" and an "approval" are lines in our own tables. The freeze
// cannot block a bank: it means I refuse to approve and I tell people.
//
// A customer is only ever emailed (a) on his yes to that one message, or (b) by
// the vy_chase job while vacation mode is on AND chase_invoices is allowed.
//
// Already existed and is reused, not rebuilt: pay_order / what_if (money_insight),
// set_payment_plan (reminders to us only), payment_reminder (its sends count here),
// hoursCheck, payrollWeek, payBalances, the cash floor in eliteConfig.
//
// Do NOT import manager-auto* from here: they merge JOBS_VY and PLANS_VY in.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { torontoToday, money as dollars, SERVICE_EMAIL, SALES_EMAIL, SALES_PHONE, dispatchDesk, isQuickSaleEmail } from './constants';
import { getSetting, setSetting } from './settings';
import { brandFor } from './brands';
import { linkToken } from './links';
import { bankFigure, chooseBank } from './bankroll';
import { dropOwnTransfers } from './elite-rules';
import { activeMandate, allowedTo } from './manager-mandate';

const REPORTS = ['supplier_week', 'late_invoices', 'plan_offer', 'spend_check', 'payroll', 'bank_watch'];
const ACTIONS = [
  'sign_off_week', 'email_week', 'send_reminder', 'hold_invoice', 'release_invoice', 'set_plan_terms', 'agree_plan', 'end_plan',
  'set_cash_line', 'approve_spend', 'tell_staff', 'email_payroll', 'mark_expected'
];
const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description = '') => ({ type: 'string', description });
const numb = (description = '') => ({ type: 'number', description });
const bool = (description = '') => ({ type: 'boolean', description });

export const TOOLS_VY = [
  {
    name: 'cover_money',
    description: 'HIS line only, read only. supplier_week (what to pay this week, in order), late_invoices (who is next to be reminded), plan_offer (a payment plan inside his terms), spend_check (is spending frozen, can this amount go), payroll (prepared and checked), bank_watch (money out that looks wrong).',
    input_schema: S({
      report: { type: 'string', enum: REPORTS },
      invoice: str('plan_offer: invoice number.'),
      deposit: numb('plan_offer: what the customer offers now.'), instalments: numb('plan_offer: how many payments after that.'),
      every_weeks: numb('plan_offer: weeks between payments.'),
      amount: numb('spend_check: the spend asked about.'), week: str('payroll: any day in the week, YYYY-MM-DD.'),
      days: numb('bank_watch: how far back.')
    }, ['report'])
  },
  {
    name: 'cover_money_act',
    description: 'HIS line only; read back first. sign_off_week (records his yes to the payment list, pays nothing), email_week, send_reminder (one invoice), hold_invoice (disputed: never chase), release_invoice, set_plan_terms, agree_plan, end_plan, set_cash_line, approve_spend, tell_staff (spending is frozen), email_payroll, mark_expected (a bank line is fine).',
    input_schema: S({
      action: { type: 'string', enum: ACTIONS },
      invoice: str('Invoice number.'), reason: str('hold_invoice: why.'),
      skip: { type: 'array', items: { type: 'string' }, description: 'sign_off_week: supplier invoice numbers to leave out.' },
      max_instalments: numb(), min_deposit_pct: numb(), max_weeks: numb(),
      deposit: numb(), instalments: numb(), every_weeks: numb(), send: bool('agree_plan: also email the customer the plan.'),
      line: numb('set_cash_line: dollars; 0 removes it.'), amount: numb('approve_spend'), what: str('approve_spend: what it is for.'),
      week: str('email_payroll: any day in the week.'), id: str('mark_expected: the line id from bank_watch.')
    }, ['action'])
  }
];
export const NAMES_VY = new Set(TOOLS_VY.map((t) => t.name));
export const GATED_VY = new Set(['cover_money_act']);

export const JOBS_VY = {
  vy_supplier_week: { label: 'Away: Monday, the supplier payments waiting for your sign-off', audience: 'owner', defaultOn: true, hours: [8, 12], cap: 1, weekday: 'Mon' },
  vy_chase: { label: 'Away: remind customers about late invoices, firmer each time', audience: 'customer', defaultOn: false, hours: [10, 18], cap: 10 },
  vy_cash_freeze: { label: 'Away: tell people when cash is under your line', audience: 'office', defaultOn: true, hours: [8, 18], cap: 3 },
  vy_payroll: { label: 'Away: Monday, payroll prepared and what looks unusual', audience: 'owner', defaultOn: true, hours: [8, 12], cap: 1, weekday: 'Mon' },
  vy_bank_watch: { label: 'Away: daily, money out of the bank that looks wrong', audience: 'owner', defaultOn: true, hours: [8, 20], cap: 1 }
};

// ── Small helpers ───────────────────────────────────────────────────────────
class Plain extends Error {}
const OWNER_ONLY = 'Money figures are only for the owner, on his own line.';
const n = (v) => Number(v) || 0;
const c2 = (v) => Math.round(n(v) * 100) / 100;
const money = (v) => (n(v) < 0 ? `-${dollars(-n(v))}` : dollars(n(v)));
const text = (v) => String(v ?? '').trim();
const fold = (v) => text(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const plural = (k, one, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const addDays = (iso, k) => new Date(Date.parse(`${iso}T12:00:00Z`) + k * 86400_000).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400_000);
const mondayOf = (iso) => addDays(iso, -((new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7));
const nowOf = (ctx) => ctx.now || new Date();
const todayOf = (ctx) => torontoToday(nowOf(ctx));
const optional = async (sql, params) => query(sql, params).catch((e) => { if (/does not exist/i.test(e?.message || '')) return { rows: [] }; throw e; });
const MAX_ROWS = 8;
const more = (list) => Math.max(0, list.length - MAX_ROWS);

// Not memoised: cheap, and the tests swap databases. Mirrors migration 0123.
export async function ensureVacMoneySchema() {
  await query(`
    CREATE TABLE IF NOT EXISTS manager_vy_runs (
      id serial PRIMARY KEY, week_of date NOT NULL, lines jsonb NOT NULL, total numeric NOT NULL,
      signed_by text NOT NULL, signed_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_vy_reminders (
      id serial PRIMARY KEY, invoice_id integer NOT NULL, step integer NOT NULL, sent_to text NOT NULL,
      at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'claimed');
    CREATE UNIQUE INDEX IF NOT EXISTS manager_vy_reminders_once ON manager_vy_reminders (invoice_id, step) WHERE status <> 'failed';
    CREATE TABLE IF NOT EXISTS manager_vy_holds (
      id serial PRIMARY KEY, invoice_id integer NOT NULL, reason text NOT NULL, by_name text,
      at timestamptz NOT NULL DEFAULT now(), released_at timestamptz);
    CREATE TABLE IF NOT EXISTS manager_vy_plans (
      id serial PRIMARY KEY, invoice_id integer NOT NULL, balance numeric NOT NULL, paid_before numeric NOT NULL,
      parts jsonb NOT NULL, agreed_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz);
    CREATE TABLE IF NOT EXISTS manager_vy_spends (
      id serial PRIMARY KEY, amount numeric NOT NULL, what text NOT NULL, balance numeric, line numeric,
      by_name text, at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_vy_bank_ok (
      key text PRIMARY KEY, note text, at timestamptz NOT NULL DEFAULT now());`);
}

async function sendMail(ctx, message) {
  const mail = ctx.mail || (await import('./email')).sendEmail;
  const r = await mail(message);
  if (!r?.ok) throw new Plain(`The email did not go (${r?.reason || r?.error || 'send failed'}).`);
}
const listMail = (to, subject, intro, lines, link) => ({
  to, subject,
  html: `<p>${esc(intro)}</p><ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>${link ? `<p><a href="${link}">Open it</a></p>` : ''}`
});

// ── The balance on record, and the freeze (17) ──────────────────────────────
const OLD_HOURS = 48;

async function cashLine() {
  const { eliteConfig } = await import('./elite');
  return Math.max(0, n((await eliteConfig()).cashFloor));
}

/** The bank figure we hold, never a fresh pull, never the till. */
async function bankOnRecord(now) {
  const snapshot = await getSetting('bank_balance_snapshot', null);
  const typed = (await optional(
    `SELECT amount, created_at, created_by FROM bankroll_entries WHERE kind = 'bank' AND voided_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1`)).rows[0];
  const bank = chooseBank(bankFigure(snapshot?.at ? snapshot : null), typed ? { amount: Number(typed.amount), at: typed.created_at, by: typed.created_by } : null);
  if (bank.available == null || !bank.at) return null;
  const hours = Math.max(0, Math.round((now.getTime() - new Date(bank.at).getTime()) / 3600_000));
  return { amount: c2(bank.available), hours, source: bank.source === 'typed' ? 'typed in by hand' : 'from the bank feed' };
}
const ageWords = (h) => (h < 1 ? 'less than an hour old' : h < 48 ? `${plural(h, 'hour')} old` : `${plural(Math.round(h / 24), 'day')} old`);
const balanceWords = (b) => (b ? `Bank ${money(b.amount)}, ${b.source}, ${ageWords(b.hours)}. The till is not in it.` : 'No bank balance is on record.');

export async function freezeState({ now = new Date() } = {}) {
  const line = await cashLine();
  const balance = await bankOnRecord(now);
  const status = !line ? 'no_line' : !balance ? 'unknown' : balance.amount < line ? 'frozen' : balance.hours > OLD_HOURS ? 'old' : 'ok';
  return { status, line, balance };
}
/** For anything else that spends: true only when we KNOW cash is under his line. */
export async function spendingFrozen(opts) {
  return (await freezeState(opts)).status === 'frozen';
}

function whyNot(f, amount) {
  if (f.status === 'no_line') return 'You have set no cash line, so I approve no spending. Tell me the line.';
  if (f.status === 'unknown') return 'There is no bank balance on record, so I approve nothing.';
  if (f.status === 'frozen') return `Spending is frozen: ${money(f.balance.amount)} in the bank is under your line of ${money(f.line)} (${ageWords(f.balance.hours)}).`;
  if (f.status === 'old') return `The bank balance is ${ageWords(f.balance.hours)}, too old to approve against.`;
  if (amount > 0 && c2(f.balance.amount - amount) < f.line) return `${money(amount)} would take the bank to ${money(f.balance.amount - amount)}, under your line of ${money(f.line)}.`;
  return null;
}

async function spendCheck(input, ctx) {
  const f = await freezeState({ now: nowOf(ctx) });
  const amount = c2(input.amount);
  const no = whyNot(f, amount);
  const recent = (await optional(`SELECT amount::float AS amount, what, (at AT TIME ZONE 'America/Toronto')::date::text AS day FROM manager_vy_spends ORDER BY id DESC LIMIT 5`)).rows;
  return {
    headline: no || (amount > 0 ? `${money(amount)} stays above your line of ${money(f.line)}. Say approve and I will write it down.` : `Not frozen: the bank is above your line of ${money(f.line)}.`),
    rows: [balanceWords(f.balance), ...recent.map((r) => `Approved ${r.day}: ${money(r.amount)} for ${r.what}.`)],
    note: 'I cannot block the bank or a card. Frozen means I refuse to approve and I tell people. Yeses already given are not taken off the balance until the bank shows them.'
  };
}

const staffNotice = () => [SALES_EMAIL, dispatchDesk()].map((to) => ({
  to, subject: 'Spending is on hold',
  html: '<p>Please do not buy, order or promise any spending until the owner says otherwise. Fuel and anything needed to finish a booked job: ask first.</p><p>Sent by the Manager on the owner\'s standing instruction.</p>'
}));

// ── 14. The week's supplier payments ────────────────────────────────────────
const HELD_DEFAULT = ['PS-INV117078']; // same list and setting as the supplier-bill alert

async function supplierBills(today) {
  const { ensureApplySchema } = await import('./payment-apply');
  await ensureApplySchema();
  // Read here rather than through payablesAging: that answers an empty list when it fails, and ignores part payments.
  const { rows } = await query(
    `SELECT i.id, COALESCE(s.name, i.vendor, 'unnamed supplier') AS supplier, i.invoice_number,
            CASE WHEN s.terms_days IS NULL THEN NULL ELSE (i.invoice_date + s.terms_days)::text END AS due,
            CASE WHEN s.terms_days IS NULL THEN NULL ELSE ($1::date - (i.invoice_date + s.terms_days))::int END AS days_over,
            (COALESCE(NULLIF(i.total,0), COALESCE(i.subtotal,0) + COALESCE(i.tax,0))
              - COALESCE((SELECT SUM(a.amount) FROM supplier_payment_applications a WHERE a.purchase_invoice_id = i.id), 0))::float AS owing
       FROM purchase_invoices i LEFT JOIN suppliers s ON s.id = i.supplier_id WHERE i.paid_at IS NULL`, [today]);
  const held = await getSetting('manager_money_held_bills', HELD_DEFAULT);
  const skip = new Set((Array.isArray(held) ? held : HELD_DEFAULT).map(fold));
  const all = rows.map((r) => ({ id: r.id, supplier: r.supplier, number: r.invoice_number || '(no number)', due: r.due, over: r.days_over, owing: c2(r.owing), held: skip.has(fold(r.invoice_number)) }))
    .filter((b) => b.owing > 0.5);
  return all;
}

export async function supplierWeek(ctx = {}) {
  const today = todayOf(ctx);
  const all = await supplierBills(today);
  const open = all.filter((b) => !b.held);
  const rank = (b) => (b.over > 30 ? 0 : b.over > 0 ? 1 : 2);
  const due = open.filter((b) => b.over != null && b.over > -7).sort((a, b) => rank(a) - rank(b) || b.over - a.over || b.owing - a.owing);
  const f = await freezeState({ now: nowOf(ctx) });
  // What can go without crossing his line. With no balance on record nothing is claimed to fit.
  let room = f.balance ? Math.max(0, c2(f.balance.amount - f.line)) : null;
  const pay = [];
  const wait = [];
  for (const b of due) {
    if (room != null && b.owing > room) { wait.push(b); continue; }
    if (room != null) room = c2(room - b.owing);
    pay.push(b);
  }
  const signed = (await optional(`SELECT total::float AS total, (signed_at AT TIME ZONE 'America/Toronto')::date::text AS day FROM manager_vy_runs WHERE week_of = $1::date ORDER BY id DESC LIMIT 1`, [mondayOf(today)])).rows[0] || null;
  return {
    week: mondayOf(today), freeze: f, pay, wait, signed,
    noTerms: open.filter((b) => b.over == null), later: open.filter((b) => b.over != null && b.over <= -7), held: all.filter((b) => b.held)
  };
}
const billWords = (b) => `${b.supplier} ${b.number}: ${money(b.owing)}, ${b.over > 0 ? `${plural(b.over, 'day')} past due` : b.over === 0 ? 'due today' : `due ${b.due}`}`;
const sumOwing = (l) => c2(l.reduce((a, b) => a + b.owing, 0));
function weekLines(w) {
  return [
    ...w.pay.map((b, i) => `${i + 1}. ${billWords(b)}.`),
    ...w.wait.map((b) => `Waits, the cash does not carry it: ${billWords(b)}.`),
    w.noTerms.length ? `No terms on record, so no due date, your call: ${w.noTerms.map((b) => `${b.supplier} ${b.number} ${money(b.owing)}`).join('; ')}.` : null,
    w.held.length ? `Held on purpose, left out: ${w.held.map((b) => `${b.number} ${money(b.owing)}`).join(', ')}.` : null,
    balanceWords(w.freeze.balance),
    w.freeze.line ? `Your line is ${money(w.freeze.line)}.` : 'You have set no cash line, so this goes down to zero in the bank.'
  ].filter(Boolean);
}
const weekHeadline = (w) => (w.freeze.status === 'frozen'
  ? `Spending is frozen. ${money(sumOwing([...w.pay, ...w.wait]))} is due this week; I would pay none of it without you.`
  : w.pay.length || w.wait.length
    ? `This week: pay ${money(sumOwing(w.pay))} on ${plural(w.pay.length, 'bill')}${w.wait.length ? `, ${money(sumOwing(w.wait))} does not fit` : ''}.${w.freeze.balance ? '' : ' I have no bank balance to check it against.'}`
    : 'No supplier bill with terms is due this week.');

async function supplierWeekReport(input, ctx) {
  const w = await supplierWeek(ctx);
  const lines = weekLines(w);
  return {
    headline: weekHeadline(w), rows: lines.slice(0, MAX_ROWS + 3), more: Math.max(0, lines.length - MAX_ROWS - 3),
    signedOff: w.signed ? `You signed off ${money(w.signed.total)} on ${w.signed.day}.` : 'Not signed off yet.',
    note: 'Only uploaded supplier invoices are counted. Signing off pays nothing and marks nothing paid: a person sends the money.'
  };
}

// ── 15. Late invoices, firmer each time ─────────────────────────────────────
const GAP_DAYS = 7;
const MAX_REMINDERS = 3;
const GRACE_DAYS = 3;
const realEmail = (e) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(text(e)) && !/@drivers\.|noemail|no-email|@example\.|@bargainbay\.ca$/i.test(e) && !isQuickSaleEmail(e);

async function invoiceByNumber(number) {
  const key = fold(number);
  if (!key) throw new Plain('Which invoice?');
  const { rows } = await query(
    `SELECT i.id, i.number, i.name, i.email, i.status, i.total::float AS total,
            COALESCE((SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id), 0)::float AS paid
       FROM invoices i WHERE lower(regexp_replace(i.number, '[^A-Za-z0-9]', '', 'g')) = ANY($1::text[])`, [[key, `inv${key}`]]);
  if (!rows.length) throw new Plain(`I find no invoice ${text(number)}.`);
  return { ...rows[0], balance: c2(rows[0].total - rows[0].paid) };
}

async function reminderHistory() {
  const mine = (await optional(`SELECT invoice_id, at FROM manager_vy_reminders WHERE status <> 'failed'`)).rows;
  // The older payment_reminder job and this module's own scheduled sends both live here.
  const auto = (await optional(
    `SELECT split_part(ref, ':', 1) AS invoice_id, at FROM manager_auto_sends
      WHERE job IN ('payment_reminder','vy_chase') AND status <> 'failed' AND split_part(ref, ':', 1) ~ '^[0-9]+$'`)).rows;
  const by = new Map();
  for (const r of [...mine, ...auto]) {
    const id = Number(r.invoice_id);
    const at = new Date(r.at).getTime();
    const cur = by.get(id) || { count: 0, last: 0 };
    by.set(id, { count: cur.count + 1, last: Math.max(cur.last, at) });
  }
  return by;
}

const planState = (plan, paid, today) => {
  const due = (plan.parts || []).filter((p) => dayDiff(p.date, today) > GRACE_DAYS).reduce((a, p) => a + n(p.amount), 0);
  const since = c2(paid - n(plan.paid_before));
  return { behind: c2(due - since), kept: since + 0.01 >= due };
};

function reminderMessage(r, step) {
  const B = brandFor(r.brand);
  const link = `${B.url()}/invoice/${encodeURIComponent(r.number)}?t=${linkToken('invoice', r.number)}`;
  const owing = r.behind > 0
    ? `your payment plan on invoice ${r.number} is ${money(r.behind)} behind (${money(r.balance)} still owing in total).`
    : `invoice ${r.number} has ${money(r.balance)} still owing. It was due ${r.due}, ${plural(r.days, 'day')} ago.`;
  const lead = step === 1 ? 'A friendly reminder that' : step === 2 ? 'This is our second reminder:' : 'This is our final written reminder:';
  const ask = step === 1 ? 'Please pay when you get a moment.'
    : step === 2 ? 'Please pay within 7 days, or reply and tell us the day you will.'
      : `Please pay within 3 days, or call us on ${SALES_PHONE} today. After this somebody will follow up with you directly.`;
  const body = `${lead} ${owing} ${ask}`;
  return {
    subject: `${step === 1 ? 'Payment reminder' : step === 2 ? 'Second reminder' : 'Final reminder'}: ${r.number}, ${money(r.balance)} owing`,
    body, brand: r.brand || undefined,
    html: `<p>Hi ${esc(text(r.name).split(/\s+/)[0] || 'there')},</p><p>${esc(body)}</p><p><a href="${link}">View the invoice and how to pay</a></p><p>Already paid? Thank you, and please reply so we can match it.</p>`
  };
}

/** Every overdue invoice: the ones that may be reminded now, and why the others may not. */
export async function lateInvoices(ctx = {}) {
  const today = todayOf(ctx);
  const now = nowOf(ctx).getTime();
  const { rows } = await query(
    `SELECT i.id, i.number, i.name, i.email, i.status, COALESCE(i.brand,'bargain_bay') AS brand, i.due_date::text AS due,
            ($1::date - i.due_date)::int AS days, COALESCE(i.refund_total,0)::float AS refunded, i.order_id, o.status AS order_status,
            i.total::float AS total, COALESCE((SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id), 0)::float AS paid
       FROM invoices i LEFT JOIN orders o ON o.id = i.order_id
      WHERE i.status IN ('open','partial') AND COALESCE(i.channel,'manual') <> 'web' AND (i.due_date IS NULL OR i.due_date < $1::date)
      ORDER BY i.due_date, i.id`, [today]);
  const ids = rows.map((r) => r.id);
  const orders = rows.map((r) => r.order_id).filter(Boolean);
  const holds = new Map((await optional('SELECT invoice_id, reason FROM manager_vy_holds WHERE released_at IS NULL AND invoice_id = ANY($1::int[])', [ids])).rows.map((r) => [r.invoice_id, r.reason]));
  const plans = new Map((await optional('SELECT invoice_id, paid_before::float AS paid_before, parts FROM manager_vy_plans WHERE ended_at IS NULL AND invoice_id = ANY($1::int[])', [ids])).rows.map((r) => [r.invoice_id, r]));
  const written = (await optional(`SELECT title FROM customer_tasks WHERE done_at IS NULL AND title LIKE 'Payment plan %'`)).rows.map((r) => r.title);
  // A failure in any of these three stops the whole run: not knowing is not permission to chase.
  const tickets = new Set((await optional(`SELECT order_id FROM service_tickets WHERE order_id = ANY($1::int[]) AND status NOT IN ('resolved','cancelled','closed')`, [orders])).rows.map((r) => r.order_id));
  const stops = new Set((await optional(`SELECT order_id FROM jobs WHERE order_id = ANY($1::int[]) AND status NOT IN ('done','failed','cancelled')`, [orders])).rows.map((r) => r.order_id));
  const door = new Set((await optional(`SELECT j.order_id FROM job_collections c JOIN jobs j ON j.id = c.job_id WHERE c.status = 'pending' AND j.order_id = ANY($1::int[])`, [orders])).rows.map((r) => r.order_id));
  const deposits = new Set((await optional(`SELECT amount_cents FROM bank_deposits WHERE status = 'new'`)).rows.map((r) => Number(r.amount_cents)));
  const history = await reminderHistory();

  const ready = [];
  const waiting = [];
  for (const row of rows) {
    const r = { ...row, balance: c2(row.total - row.paid), behind: 0 };
    if (r.balance < 1) continue;
    const no = (why) => waiting.push({ ...r, why });
    const plan = plans.get(r.id);
    const h = history.get(r.id) || { count: 0, last: 0 };
    if (holds.has(r.id)) { no(`on hold: ${holds.get(r.id)}`); continue; }
    if (r.refunded > 0) { no('part of it was refunded, so it may be disputed'); continue; }
    if (tickets.has(r.order_id)) { no('a service call is open on it, so it may be disputed'); continue; }
    if (!r.due) { no('no due date on record'); continue; }
    if (door.has(r.order_id)) { no('the driver reports money not yet confirmed'); continue; }
    if (deposits.has(Math.round(r.balance * 100))) { no('a bank deposit for exactly this is waiting to be matched'); continue; }
    if (stops.has(r.order_id) || (r.status === 'partial' && r.order_status && r.order_status !== 'delivered')) { no('the balance is due on a delivery still to happen'); continue; }
    if (plan) {
      const p = planState(plan, r.paid, today);
      if (p.kept) { no('on a payment plan and keeping to it'); continue; }
      r.behind = p.behind;
    } else if (written.some((t) => t.startsWith(`Payment plan ${r.number}:`))) { no('a payment plan is written down for it'); continue; }
    if (r.days < GRACE_DAYS) { no('only just due'); continue; }
    if (h.count >= MAX_REMINDERS) { no(`reminded ${h.count} times already: a person needs to ring`); continue; }
    if (h.last && (now - h.last) < GAP_DAYS * 86400_000) { no('reminded in the last 7 days'); continue; }
    if (!realEmail(r.email)) { no('no email address on record'); continue; }
    ready.push({ ...r, step: h.count + 1 });
  }
  return { ready, waiting };
}

async function lateReport(input, ctx) {
  const l = await lateInvoices(ctx);
  const owed = c2([...l.ready, ...l.waiting].reduce((a, r) => a + r.balance, 0));
  const on = await allowedTo('chase_invoices', nowOf(ctx));
  return {
    headline: !l.ready.length && !l.waiting.length ? 'No invoice is overdue.'
      : `${money(owed)} overdue. ${plural(l.ready.length, 'reminder')} can go now, ${l.waiting.length} cannot.`,
    rows: l.ready.slice(0, MAX_ROWS).map((r) => `${r.number} ${r.name || ''}: ${money(r.balance)}, ${r.days} days over, reminder ${r.step} of ${MAX_REMINDERS}.`),
    more: more(l.ready),
    notChasing: l.waiting.slice(0, MAX_ROWS).map((r) => `${r.number} ${money(r.balance)}: ${r.why}.`), notChasingTotal: l.waiting.length,
    note: `${on ? 'While you are away I send these on schedule, if the job is switched on.' : 'Nothing goes by itself: say send for one.'} At most one a week and ${MAX_REMINDERS} in all. Storefront checkouts are not in this. A dispute nobody wrote down I cannot know about: tell me and I hold it.`
  };
}

// ── 16. Payment plans inside his terms ──────────────────────────────────────
const TERMS_KEY = 'manager_vy_plan_terms';
async function planTerms() {
  const t = await getSetting(TERMS_KEY, null);
  return t && n(t.max_instalments) >= 1 && n(t.max_weeks) >= 1 && t.min_deposit_pct != null ? t : null;
}
const termWords = (t) => `at least ${t.min_deposit_pct}% now, no more than ${plural(t.max_instalments, 'payment')} after that, finished within ${plural(t.max_weeks, 'week')}`;

async function shapePlan(input, ctx) {
  const terms = await planTerms();
  if (!terms) throw new Plain('You have set no payment plan terms, so no plan is offered. Tell me the smallest deposit, the most payments and the most weeks.');
  const inv = await invoiceByNumber(input.invoice);
  if (!['open', 'partial'].includes(inv.status) || !(inv.balance >= 1)) throw new Plain(`${inv.number} is ${inv.status} with nothing to plan.`);
  const minDeposit = Math.ceil(inv.balance * n(terms.min_deposit_pct)) / 100;
  const deposit = input.deposit != null ? c2(input.deposit) : minDeposit;
  const rest = c2(inv.balance - deposit);
  const count = rest <= 0 ? 0 : Math.max(1, Math.round(n(input.instalments)) || Math.min(n(terms.max_instalments), n(terms.max_weeks)));
  const every = Math.max(1, Math.round(n(input.every_weeks)) || Math.max(1, Math.min(2, Math.floor(n(terms.max_weeks) / Math.max(1, count)))));
  const breaks = [];
  if (deposit + 0.005 < minDeposit) breaks.push(`the deposit must be at least ${money(minDeposit)}`);
  if (deposit > inv.balance + 0.005) breaks.push(`that deposit is more than the ${money(inv.balance)} owing`);
  if (count > n(terms.max_instalments)) breaks.push(`no more than ${plural(terms.max_instalments, 'payment')}`);
  if (count * every > n(terms.max_weeks)) breaks.push(`it must finish within ${plural(terms.max_weeks, 'week')}`);
  const today = todayOf(ctx);
  const each = count ? Math.floor((rest / count) * 100) / 100 : 0;
  const parts = [
    ...(deposit > 0 ? [{ date: today, amount: deposit }] : []),
    ...Array.from({ length: count }, (_, i) => ({ date: addDays(today, (i + 1) * every * 7), amount: i === count - 1 ? c2(rest - each * (count - 1)) : each }))
  ];
  return { terms, inv, deposit, count, every, each, parts, breaks, minDeposit };
}
const planWords = (p) => `${money(p.deposit)} now${p.count ? `, then ${plural(p.count, 'payment')} of ${money(p.each)} every ${p.every === 1 ? 'week' : `${p.every} weeks`}, last on ${p.parts.at(-1).date}` : ''}`;

async function planOffer(input, ctx) {
  const p = await shapePlan(input, ctx);
  let counter = null;
  if (p.breaks.length) {
    // The closest thing inside his terms.
    const count = Math.max(1, Math.min(n(p.terms.max_instalments), n(p.terms.max_weeks), p.count || n(p.terms.max_instalments)));
    counter = await shapePlan({ invoice: input.invoice, deposit: Math.min(p.inv.balance, Math.max(p.minDeposit, p.deposit)), instalments: count, every_weeks: Math.max(1, Math.min(p.every, Math.floor(n(p.terms.max_weeks) / count))) }, ctx);
  }
  return {
    headline: counter
      ? `Outside your terms: ${p.breaks.join('; ')}. I would offer ${planWords(counter)}.`
      : `Inside your terms: ${planWords(p)}.`,
    rows: [`${p.inv.number} ${p.inv.name || ''}: ${money(p.inv.balance)} owing.`, `Your terms: ${termWords(p.terms)}.`, ...(counter || p).parts.slice(0, MAX_ROWS).map((x) => `${x.date}: ${money(x.amount)}`)],
    note: 'Nothing is agreed, written or sent. Say agree and I record it.'
  };
}

// ── 18. Payroll prepared ────────────────────────────────────────────────────
const OVERTIME_HOURS = 44; // Ontario weekly threshold

export async function payrollSheet(ctx = {}, week) {
  const today = todayOf(ctx);
  const start = /^\d{4}-\d{2}-\d{2}$/.test(text(week)) ? mondayOf(text(week)) : addDays(mondayOf(today), -7);
  const { payrollWeek } = await import('./payroll-week');
  const w = await payrollWeek(start);
  const before = [];
  for (let k = 1; k <= 4; k += 1) before.push(await payrollWeek(addDays(start, -7 * k)));
  const flags = [];
  const missing = [];
  for (const p of w.people) {
    const past = before.map((b) => b.people.find((x) => fold(x.name) === fold(p.name))?.total || 0).filter((v) => v > 0);
    const usual = past.length ? past.reduce((a, v) => a + v, 0) / past.length : 0;
    if (p.open) flags.push(`${p.name}: ${plural(p.open, 'shift')} never clocked out, so the figure is short.`);
    if (p.tooLong) flags.push(`${p.name}: ${plural(p.tooLong, 'very long shift')} left out until somebody confirms it.`);
    if (p.noRate) flags.push(`${p.name}: no hourly rate, so ${plural(p.noRate, 'shift')} comes to nothing.`);
    if (p.overlap) flags.push(`${p.name}: on two clocks at once, counted once.`);
    if (p.hours > OVERTIME_HOURS) flags.push(`${p.name}: ${p.hours} hours, over ${OVERTIME_HOURS}. This figure is straight time, so check overtime.`);
    if (!past.length && p.total > 0) flags.push(`${p.name}: no pay in the four weeks before.`);
    else if (past.length >= 2 && p.total >= usual * 1.3 && p.total - usual >= 150) flags.push(`${p.name}: ${money(p.total)} against a usual ${money(usual)}.`);
    else if (past.length >= 2 && p.total <= usual * 0.5 && usual - p.total >= 150) flags.push(`${p.name}: only ${money(p.total)} against a usual ${money(usual)}.`);
    if (p.stale) flags.push(`${p.name}: ${money(p.posted)} is already on the owed list but the clock now says ${money(p.total)}.`);
  }
  for (const b of before[0].people) {
    if (b.total > 0 && !w.people.some((p) => fold(p.name) === fold(b.name))) flags.push(`${b.name}: paid the week before, nothing this week.`);
  }
  let balances = [];
  try {
    const { payBalances } = await import('./pay-ledger');
    balances = (await payBalances()).people.filter((p) => Math.abs(n(p.balance)) >= 1);
    for (const p of balances.filter((x) => x.balance < 0)) flags.push(`${p.person}: paid ${money(-p.balance)} more than owed so far. Check before sending more.`);
  } catch (e) { missing.push(`what is already owed or overpaid (${e?.message || 'unreadable'})`); }
  try {
    const { hoursCheck } = await import('./manager-third-team');
    const h = await hoursCheck({ week: start, today });
    for (const line of h.flags) if (/stop|clocking/.test(line)) flags.push(line);
  } catch (e) { missing.push(`hours against stops (${e?.message || 'unreadable'})`); }
  return { week: w.week, people: w.people, total: c2(w.people.reduce((a, p) => a + p.total, 0)), flags, missing, balances, unfinished: w.week.end >= today };
}
const payLines = (s) => s.people.map((p) => `${p.name}: ${money(p.total)} (${p.hours} hours${p.piece ? `, ${money(p.piece)} piece work` : ''})`);
const payHeadline = (s) => (s.people.length
  ? `Payroll ${s.week.start} to ${s.week.end}: ${money(s.total)} for ${plural(s.people.length, 'person', 'people')}, ${plural(s.flags.length, 'thing')} unusual.`
  : `No hours are on record for ${s.week.start} to ${s.week.end}.`);

async function payrollReportVY(input, ctx) {
  const s = await payrollSheet(ctx, input.week);
  return {
    headline: payHeadline(s), unusual: s.flags.slice(0, MAX_ROWS + 4), moreUnusual: Math.max(0, s.flags.length - MAX_ROWS - 4),
    rows: payLines(s).slice(0, MAX_ROWS), more: more(s.people), missing: s.missing,
    note: `${s.unfinished ? 'That week is not over. ' : ''}Gross, from the clock: no tax or deductions, and commission and per-stop pay are not in it. Nothing was posted or marked paid.`
  };
}

// ── 19. The bank, watched ───────────────────────────────────────────────────
const FEE = /\bnsf\b|non.?sufficient|overdraft|\bod (fee|interest)|returned item|late (payment )?fee|interest charge/i;
const ATM = /\batm\b|cash withdrawal/i;
const NEW_PAYEE_MIN = 200;
const LARGE = 5000;
const payeeKey = (who) => fold(who).replace(/\d+/g, '');

export async function bankWatch(ctx = {}, days = 3) {
  const today = todayOf(ctx);
  const back = Math.min(Math.max(Math.round(n(days)) || 3, 1), 30);
  const from = addDays(today, -back);
  const history = addDays(today, -180);
  await (await import('./finance')).ensureFinanceSchema();
  await (await import('./bank-activity')).ensureBankActivitySchema();
  const costs = (await query(
    `SELECT 'e' || id AS key, incurred_on::text AS date, -(amount + COALESCE(tax,0))::float AS amount, COALESCE(category,'') AS category,
            COALESCE(account_label,'') AS account, COALESCE(NULLIF(payee_override,''), NULLIF(payee,''), vendor, '') AS who,
            COALESCE(bank_desc,'') AS descr, false AS pending
       FROM expenses WHERE source = 'plaid' AND incurred_on >= $1::date`, [history])).rows;
  const other = (await query(
    `SELECT 'a' || id AS key, activity_date::text AS date, amount::float AS amount, COALESCE(category,'') AS category,
            COALESCE(account_label,'') AS account, COALESCE(NULLIF(who_override,''), NULLIF(counterparty,''), name, '') AS who,
            COALESCE(description,'') AS descr, pending
       FROM bank_activity WHERE activity_date >= $1::date`, [history])).rows;
  const all = [...costs, ...other];
  const newest = all.reduce((m, r) => (r.date > m ? r.date : m), '');
  const out = dropOwnTransfers(all).filter((r) => r.amount < 0).map((r) => ({ ...r, out: c2(-r.amount) }));
  const fine = new Set((await optional('SELECT key FROM manager_vy_bank_ok')).rows.map((r) => r.key));
  const fresh = out.filter((r) => r.date >= from);
  const flags = [];
  for (const r of fresh) {
    if (fine.has(r.key)) continue;
    const name = payeeKey(r.who);
    const before = out.filter((x) => x.date < from && name && payeeKey(x.who) === name);
    const twins = fresh.filter((x) => x.key !== r.key && x.date === r.date && name && payeeKey(x.who) === name && x.out === r.out);
    const reasons = [];
    if (FEE.test(`${r.who} ${r.descr} ${r.category}`)) reasons.push('a penalty or overdraft charge');
    if (ATM.test(`${r.who} ${r.descr}`) && r.out >= 300) reasons.push('a large cash withdrawal');
    if (!name && r.out >= NEW_PAYEE_MIN) reasons.push('no payee name');
    else if (name && !before.length && r.out >= NEW_PAYEE_MIN) reasons.push('first time we have paid them in six months');
    else if (before.length >= 3) {
      const top = Math.max(...before.map((x) => x.out));
      if (r.out > top * 2 && r.out - top >= NEW_PAYEE_MIN) reasons.push(`far more than the most paid to them before, ${money(top)}`);
    }
    if (twins.length && r.out >= 50) reasons.push('the same amount to them twice that day');
    if (r.out >= LARGE && !reasons.length && !before.some((x) => x.out >= r.out * 0.8)) reasons.push('a very large payment');
    if (reasons.length) flags.push({ key: r.key, date: r.date, out: r.out, who: r.who || 'unnamed', pending: r.pending, why: reasons.join('; ') });
  }
  flags.sort((a, b) => b.out - a.out);
  const lag = newest ? dayDiff(newest, today) : null;
  const items = await getSetting('plaid_items', null);
  const reauth = Array.isArray(items) && items.some((i) => i.needsReauth);
  const stale = !newest ? 'There are no bank lines at all, so this is not an all clear.'
    : reauth ? `The bank needs signing in again. Newest line is ${newest}, so this is not an all clear.`
      : lag > 4 ? `The newest bank line is ${newest}, ${lag} days ago. The feed may be down, so this is not an all clear.` : null;
  return { flags, looked: fresh.length, from, newest: newest || null, stale };
}
const flagWords = (f) => `${f.date} ${money(f.out)} to ${f.who}${f.pending ? ' (pending)' : ''}: ${f.why}.`;

async function bankReport(input, ctx) {
  const b = await bankWatch(ctx, input.days);
  return {
    headline: `${b.flags.length ? `${plural(b.flags.length, 'payment')} out of the bank worth a look.` : `Nothing odd in ${plural(b.looked, 'payment')} since ${b.from}.`}${b.stale ? ` ${b.stale}` : ''}`,
    rows: b.flags.slice(0, MAX_ROWS).map((f) => `${flagWords(f)} Line ${f.key}.`), more: more(b.flags),
    note: `Newest bank line ${b.newest || 'none'}. These are patterns, not proof of anything wrong. I change nothing.`
  };
}

// ── The writes: each plans first (read only), then runs ─────────────────────
const by = (ctx) => ctx.caller || 'Owner';

async function actSignOff(input, ctx) {
  const w = await supplierWeek(ctx);
  if (w.freeze.status === 'frozen') throw new Plain(`${whyNot(w.freeze, 0)} Change the line if you want these paid.`);
  const skip = new Set((input.skip || []).map(fold));
  const lines = w.pay.filter((b) => !skip.has(fold(b.number)));
  if (!lines.length) throw new Plain('There is nothing on this week\'s list to sign off.');
  const total = sumOwing(lines);
  return {
    verb: `write down your sign-off for ${money(total)} on ${plural(lines.length, 'supplier bill')}: ${lines.map((b) => `${b.supplier} ${b.number} ${money(b.owing)}`).join('; ')}. ${balanceWords(w.freeze.balance)} It pays nothing and marks nothing paid`,
    run: async () => {
      await query('INSERT INTO manager_vy_runs (week_of, lines, total, signed_by) VALUES ($1::date,$2::jsonb,$3,$4)',
        [w.week, JSON.stringify(lines.map((b) => ({ id: b.id, supplier: b.supplier, number: b.number, amount: b.owing }))), total, by(ctx)]);
      return { line: `signed off ${money(total)} of supplier bills for the week of ${w.week}. Somebody still has to send the money`, detail: { total, bills: lines.length } };
    }
  };
}

async function actEmailWeek(input, ctx) {
  const w = await supplierWeek(ctx);
  return {
    verb: 'email you this week\'s supplier payment list. Nothing goes to any supplier',
    run: async () => {
      await sendMail(ctx, listMail(SERVICE_EMAIL, `Supplier payments for your sign-off, week of ${w.week}`, weekHeadline(w), weekLines(w)));
      return { line: 'emailed you the supplier payment list' };
    }
  };
}

async function actReminder(input, ctx) {
  const inv = await invoiceByNumber(input.invoice);
  const l = await lateInvoices(ctx);
  const r = l.ready.find((x) => x.id === inv.id);
  if (!r) {
    const w = l.waiting.find((x) => x.id === inv.id);
    throw new Plain(`I will not remind ${inv.number}: ${w?.why || (['open', 'partial'].includes(inv.status) ? 'it is not overdue' : `it is ${inv.status}`)}.`);
  }
  const m = reminderMessage(r, r.step);
  return {
    verb: `email ${r.name || r.email} at ${r.email}, subject "${m.subject}", saying: ${m.body}`,
    run: async () => {
      const claim = await query(
        'INSERT INTO manager_vy_reminders (invoice_id, step, sent_to, at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id',
        [r.id, r.step, r.email, nowOf(ctx).toISOString()]);
      if (!claim.rows.length) throw new Plain('That reminder is already being sent.');
      try { await sendMail(ctx, { to: r.email, subject: m.subject, html: m.html, ...(m.brand ? { brand: m.brand } : {}) }); }
      catch (e) {
        await query(`UPDATE manager_vy_reminders SET status = 'failed' WHERE id = $1`, [claim.rows[0].id]);
        throw e;
      }
      await query(`UPDATE manager_vy_reminders SET status = 'sent' WHERE id = $1`, [claim.rows[0].id]);
      return { line: `sent reminder ${r.step} for ${r.number}, ${money(r.balance)}`, detail: { invoice: r.number, step: r.step } };
    }
  };
}

async function actHold(input) {
  const inv = await invoiceByNumber(input.invoice);
  const reason = text(input.reason).slice(0, 200);
  if (!reason) throw new Plain('Why should it be held?');
  return {
    verb: `stop all reminders on ${inv.number} (${inv.name || 'no name'}): ${reason}. This includes this module's reminders, not the older payment reminder job`,
    run: async () => {
      await query('INSERT INTO manager_vy_holds (invoice_id, reason, by_name) VALUES ($1,$2,$3)', [inv.id, reason, 'Owner']);
      return { line: `held ${inv.number}: no reminders until you release it`, detail: { invoice: inv.number } };
    }
  };
}

async function actRelease(input) {
  const inv = await invoiceByNumber(input.invoice);
  const open = (await optional('SELECT id FROM manager_vy_holds WHERE invoice_id = $1 AND released_at IS NULL', [inv.id])).rows;
  if (!open.length) throw new Plain(`${inv.number} is not on hold.`);
  return {
    verb: `release the hold on ${inv.number}, so it can be reminded again`,
    run: async () => {
      await query('UPDATE manager_vy_holds SET released_at = now() WHERE invoice_id = $1 AND released_at IS NULL', [inv.id]);
      return { line: `released the hold on ${inv.number}`, detail: { invoice: inv.number } };
    }
  };
}

async function actTerms(input) {
  const t = { max_instalments: Math.round(n(input.max_instalments)), min_deposit_pct: Number(input.min_deposit_pct), max_weeks: Math.round(n(input.max_weeks)) };
  if (input.max_instalments === 0) {
    return { verb: 'remove your payment plan terms, so no plan is offered', run: async () => { await setSetting(TERMS_KEY, null); return { line: 'removed the payment plan terms' }; } };
  }
  if (!(t.max_instalments >= 1 && t.max_instalments <= 52 && t.max_weeks >= 1 && t.max_weeks <= 104 && input.min_deposit_pct != null && t.min_deposit_pct >= 0 && t.min_deposit_pct <= 100)) {
    throw new Plain('I need all three: the smallest deposit as a percent, the most payments and the most weeks.');
  }
  return {
    verb: `set your payment plan terms: ${termWords(t)}`,
    run: async () => { await setSetting(TERMS_KEY, t); return { line: `payment plan terms set: ${termWords(t)}`, detail: t }; }
  };
}

async function actAgree(input, ctx) {
  if (input.deposit == null || input.instalments == null) throw new Plain('How much now, and how many payments after that?');
  const p = await shapePlan(input, ctx);
  if (p.breaks.length) throw new Plain(`Outside your terms: ${p.breaks.join('; ')}.`);
  const old = (await optional('SELECT id FROM manager_vy_plans WHERE invoice_id = $1 AND ended_at IS NULL', [p.inv.id])).rows;
  if (old.length) throw new Plain(`${p.inv.number} already has a plan. End it first.`);
  const written = (await optional('SELECT 1 FROM customer_tasks WHERE done_at IS NULL AND title LIKE $1 LIMIT 1', [`Payment plan ${p.inv.number}:%`])).rows;
  if (written.length) throw new Plain(`${p.inv.number} already has a plan written as follow-ups. Close those first.`);
  const send = input.send === true;
  if (send && !realEmail(p.inv.email)) throw new Plain(`${p.inv.number} has no email address, so I cannot send it.`);
  const body = `Here is the payment plan for invoice ${p.inv.number}, ${money(p.inv.balance)} owing: ${p.parts.map((x) => `${money(x.amount)} by ${x.date}`).join(', ')}. Please reply to confirm.`;
  return {
    verb: `record a payment plan on ${p.inv.number} (${p.inv.name || 'no name'}): ${planWords(p)}${send ? `, and email ${p.inv.email} this: ${body}` : '. Nothing is sent'}`,
    run: async () => {
      await query('INSERT INTO manager_vy_plans (invoice_id, balance, paid_before, parts) VALUES ($1,$2,$3,$4::jsonb)',
        [p.inv.id, p.inv.balance, p.inv.paid, JSON.stringify(p.parts)]);
      let mailed = '';
      if (send) {
        try {
          await sendMail(ctx, { to: p.inv.email, subject: `Payment plan for ${p.inv.number}`, html: `<p>Hi ${esc(text(p.inv.name).split(/\s+/)[0] || 'there')},</p><p>${esc(body)}</p>` });
          mailed = ' and emailed it to them';
        } catch (e) { mailed = `, but ${e.message.toLowerCase()}`; }
      }
      return { line: `recorded the plan on ${p.inv.number}${mailed}. Nothing is charged automatically`, detail: { invoice: p.inv.number, parts: p.parts } };
    }
  };
}

async function actEndPlan(input) {
  const inv = await invoiceByNumber(input.invoice);
  const open = (await optional('SELECT id FROM manager_vy_plans WHERE invoice_id = $1 AND ended_at IS NULL', [inv.id])).rows;
  if (!open.length) throw new Plain(`${inv.number} has no plan of mine.`);
  return {
    verb: `end the payment plan on ${inv.number}, so the whole balance is due again`,
    run: async () => {
      await query('UPDATE manager_vy_plans SET ended_at = now() WHERE invoice_id = $1 AND ended_at IS NULL', [inv.id]);
      return { line: `ended the plan on ${inv.number}`, detail: { invoice: inv.number } };
    }
  };
}

async function actLine(input, ctx) {
  const line = Number(input.line);
  if (!(line >= 0) || input.line == null || input.line === '') throw new Plain('What is the line, in dollars?');
  const balance = await bankOnRecord(nowOf(ctx));
  return {
    verb: line
      ? `set your cash line at ${money(line)}, the same figure the cash forecast uses. Under it I approve no spending.${balance && balance.amount < line ? ` The bank is under it now (${money(balance.amount)}, ${ageWords(balance.hours)}).` : ''}`
      : 'remove your cash line. I then approve no spending at all',
    run: async () => {
      const { saveEliteConfig } = await import('./elite');
      await saveEliteConfig({ cashFloor: line });
      return { line: line ? `cash line set at ${money(line)}` : 'cash line removed', detail: { line } };
    }
  };
}

async function actSpend(input, ctx) {
  const amount = c2(input.amount);
  const what = text(input.what).slice(0, 200);
  if (!(amount > 0) || !what) throw new Plain('How much, and for what?');
  const f = await freezeState({ now: nowOf(ctx) });
  const no = whyNot(f, amount);
  if (no) throw new Plain(no);
  return {
    verb: `approve ${money(amount)} for ${what}. ${balanceWords(f.balance)} It buys and sends nothing`,
    run: async () => {
      await query('INSERT INTO manager_vy_spends (amount, what, balance, line, by_name) VALUES ($1,$2,$3,$4,$5)', [amount, what, f.balance.amount, f.line, by(ctx)]);
      return { line: `approved ${money(amount)} for ${what}. A person still pays it`, detail: { amount, what } };
    }
  };
}

async function actTell(input, ctx) {
  const f = await freezeState({ now: nowOf(ctx) });
  if (f.status !== 'frozen') throw new Plain('Spending is not frozen, so there is nothing to tell them.');
  const notes = staffNotice();
  return {
    verb: `email ${notes.map((x) => x.to).join(' and ')} that spending is on hold. No figures are in it`,
    run: async () => {
      for (const note of notes) await sendMail(ctx, note);
      return { line: 'told sales and dispatch that spending is on hold' };
    }
  };
}

async function actEmailPayroll(input, ctx) {
  const s = await payrollSheet(ctx, input.week);
  if (!s.people.length) throw new Plain(payHeadline(s));
  return {
    verb: `email you the payroll for ${s.week.start} to ${s.week.end}, ${money(s.total)}. Nothing is paid or marked paid`,
    run: async () => {
      await sendMail(ctx, listMail(SERVICE_EMAIL, payHeadline(s), 'Prepared from the clock. Check the unusual ones first.', [...s.flags.map((f) => `CHECK: ${f}`), ...payLines(s)]));
      return { line: 'emailed you the payroll sheet' };
    }
  };
}

async function actExpected(input) {
  const m = /^([ea])(\d+)$/.exec(text(input.id).toLowerCase());
  if (!m) throw new Plain('Which line? Give me the line id from the bank check.');
  const table = m[1] === 'e' ? 'expenses' : 'bank_activity';
  const { rows } = await optional(`SELECT 1 FROM ${table} WHERE id = $1`, [Number(m[2])]);
  if (!rows.length) throw new Plain('I find no such bank line.');
  return {
    verb: `stop flagging bank line ${m[0]}, because you expected it. The line itself is not changed`,
    run: async () => {
      await query('INSERT INTO manager_vy_bank_ok (key, note) VALUES ($1,$2) ON CONFLICT (key) DO NOTHING', [m[0], 'owner']);
      return { line: `noted that bank line ${m[0]} was expected` };
    }
  };
}

// ── Scheduled jobs. All OFF, and all silent unless vacation mode is on. ─────
const mark = (key) => createHash('sha1').update(String(key)).digest('base64url').slice(0, 10);
const away = (ctx) => activeMandate(nowOf(ctx));
const jobMail = (ref, to, subject, lines, intro) => ({
  ref, channel: 'email', to, subject, label: subject, body: lines.join('\n'), html: listMail(to, subject, intro, lines).html
});

async function supplierJob(ctx = {}) {
  if (!(await away(ctx))) return [];
  const w = await supplierWeek(ctx);
  if (w.signed || (!w.pay.length && !w.wait.length)) return [];
  return [jobMail(w.week, SERVICE_EMAIL, `Supplier payments for your sign-off, week of ${w.week}`, weekLines(w), `${weekHeadline(w)} Nothing is paid until you sign off and somebody sends it.`)];
}

async function chaseJob(ctx = {}) {
  // The ordinary reminder job knows nothing of holds or plans: never run both.
  if ((await getSetting('manager_auto', null))?.payment_reminder?.on) return [];
  if (!(await allowedTo('chase_invoices', nowOf(ctx)))) return [];
  const l = await lateInvoices(ctx);
  // Bargain Bay customers only. Business clients are chased on his yes.
  return l.ready.filter((r) => r.brand === 'bargain_bay').map((r) => {
    const m = reminderMessage(r, r.step);
    return { ref: `${r.id}:${r.step}`, channel: 'email', to: r.email, brand: m.brand, subject: m.subject, html: m.html, body: m.body, label: `${r.number} reminder ${r.step}` };
  });
}

async function freezeJob(ctx = {}) {
  if (!(await away(ctx))) return [];
  const f = await freezeState({ now: nowOf(ctx) });
  if (f.status !== 'frozen') return [];
  const week = mondayOf(todayOf(ctx));
  return [
    jobMail(`${week}:owner`, SERVICE_EMAIL, 'Cash is under your line', [balanceWords(f.balance), `Your line is ${money(f.line)}.`], 'I am approving no spending and I have asked sales and dispatch to hold theirs.'),
    ...staffNotice().map((x, i) => ({ ref: `${week}:staff${i}`, channel: 'email', to: x.to, subject: x.subject, label: x.subject, body: 'Spending is on hold.', html: x.html }))
  ];
}

async function payrollJob(ctx = {}) {
  if (!(await away(ctx))) return [];
  const s = await payrollSheet(ctx);
  if (!s.people.length) return [];
  return [jobMail(s.week.start, SERVICE_EMAIL, payHeadline(s), [...s.flags.map((f) => `CHECK: ${f}`), ...payLines(s), ...s.missing.map((m) => `Could not check: ${m}`)], 'Nothing is paid or marked paid.')];
}

async function bankJob(ctx = {}) {
  if (!(await away(ctx))) return [];
  const b = await bankWatch(ctx, 4);
  const said = new Set((await optional(`SELECT ref FROM manager_auto_sends WHERE job = 'vy_bank_watch'`)).rows.flatMap((r) => String(r.ref).split('.')));
  const problems = [
    ...b.flags.map((f) => ({ key: f.key, line: flagWords(f) })),
    ...(b.stale ? [{ key: `stale:${mondayOf(todayOf(ctx))}`, line: b.stale }] : [])
  ].filter((p) => !said.has(mark(p.key))).slice(0, 40);
  if (!problems.length) return [];
  return [jobMail(problems.map((p) => mark(p.key)).join('.'), SERVICE_EMAIL, `Bank: ${plural(problems.length, 'thing')} to look at`, problems.map((p) => p.line), 'Patterns worth a look, not proof of anything wrong.')];
}

export const PLANS_VY = { vy_supplier_week: supplierJob, vy_chase: chaseJob, vy_cash_freeze: freezeJob, vy_payroll: payrollJob, vy_bank_watch: bankJob };

// ── Doors ───────────────────────────────────────────────────────────────────
const RUN = { supplier_week: supplierWeekReport, late_invoices: lateReport, plan_offer: planOffer, spend_check: spendCheck, payroll: payrollReportVY, bank_watch: bankReport };
const PLAN = {
  sign_off_week: actSignOff, email_week: actEmailWeek, send_reminder: actReminder, hold_invoice: actHold, release_invoice: actRelease,
  set_plan_terms: actTerms, agree_plan: actAgree, end_plan: actEndPlan, set_cash_line: actLine, approve_spend: actSpend,
  tell_staff: actTell, email_payroll: actEmailPayroll, mark_expected: actExpected
};

const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('cover_money failed', e?.message || e);
  return { error: `I could not work that out from the records (${e?.message || 'unknown error'}).` };
};

async function planAction(input, ctx) {
  if (ctx.caller !== 'Owner') throw new Plain(OWNER_ONLY);
  if (!hasDb()) throw new Plain('I cannot reach the records right now.');
  const plan = Object.hasOwn(PLAN, input.action) ? PLAN[input.action] : null;
  if (!plan) throw new Plain(`Which one? ${ACTIONS.join(', ')}.`);
  if (!ctx.dry) await ensureVacMoneySchema();
  return plan(input, ctx);
}

export async function precheckVY(name, input = {}, ctx = {}) {
  if (!GATED_VY.has(name)) return null;
  try { await planAction(input, { caller: 'Owner', ...ctx }); return null; } catch (e) { return failed(e); }
}

export async function readBackVY(name, input = {}, ctx = {}) {
  if (!GATED_VY.has(name)) return name;
  try { return (await planAction(input, { caller: 'Owner', ...ctx })).verb; }
  catch (e) { return `nothing yet, because: ${failed(e).error}`; }
}

export async function runToolVY(name, input = {}, ctx = {}, said = async () => {}) {
  try {
    if (!NAMES_VY.has(name)) return { error: 'Unknown tool.' };
    if (ctx.caller !== 'Owner') return { error: OWNER_ONLY };
    if (!hasDb()) return { error: 'I cannot reach the records right now.' };
    if (name === 'cover_money') {
      const report = Object.hasOwn(RUN, input.report) ? RUN[input.report] : null;
      if (!report) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      return { report: input.report, ...(await report(input, ctx)) };
    }
    const plan = await planAction(input, ctx);
    if (ctx.dry) return { ok: true, said: `I would ${plan.verb}` };
    const r = await plan.run();
    await said(ctx.callId, ctx.dept, name, r.line, r.detail || { action: input.action });
    return { ok: true, said: r.line };
  } catch (e) { return failed(e); }
}
