// The owner's desk: what truly needs him, his yes/no answers in one sitting, the
// promises he made, meeting preparation, a company journal, cover while he is
// away, habits that cost money, a handbook for a manager he hires, and what the
// Manager should stop doing.
//
// Two tools: owner_desk only READS; owner_record writes down what he said (and
// can email HIM the handbook or handover) after his yes.
//
// NOTHING HERE DECIDES ANYTHING. The decision queue only names the existing gated
// tool for each answer; every one still gets its own read-back and its own yes.
// There is no bulk approve. A handover is a note: it grants nobody any access.
//
// Do NOT import manager-auto* or manager-tools* statically: they merge these in.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { torontoToday, money, supplierKey, SERVICE_EMAIL } from './constants';
import { SALE } from './exec-sql';
import { findStaff } from './staff-texts';
import { openTasks } from './manager-chase';
import { openPromises, addPromise, ensureCompanySchema } from './manager-brain-company';
import { getPlaybook } from './playbook';
import { CHARTER_DEPT, RULES_DEPT, TEAM_RULES_DEPT, DEFAULT_CHARTER, TEAM_CHARTER } from './manager-charter-text';

const TZ = `AT TIME ZONE 'America/Toronto'`;
const n = (v) => Number(v) || 0;
const clean = (v, max = 300) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const fold = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`));
const addDays = (iso, d) => new Date(Date.parse(`${iso}T12:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);
const plural = (k, w, many) => `${k} ${k === 1 ? w : (many || `${w}s`)}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const answer = (headline, rows = [], extra = {}, max = 8) => {
  const more = rows.length - max;
  return { headline, rows: rows.slice(0, max), ...(more > 0 ? { moreRows: more } : {}), ...extra };
};
const attempt = async (missing, label, fn, fallback = null) => {
  try { return await fn(); } catch (e) {
    console.error(`owner desk read failed: ${label}`, e?.message || e);
    if (missing && !missing.includes(label)) missing.push(label);
    return fallback;
  }
};
const all = async (sql, p) => (await query(sql, p)).rows;
const one = async (sql, p) => (await query(sql, p)).rows[0];

// His own logins: the environment's admin list and the owner's mailbox.
const ownerEmails = () => [...new Set([...String(process.env.ADMIN_EMAILS || '').split(','), SERVICE_EMAIL]
  .map((e) => e.trim().toLowerCase()).filter(Boolean))];

// Not memoised (a fresh test database would be skipped). Mirrors migration 0114.
export async function ensureOwnerSchema() {
  if (!hasDb()) return;
  await query(`
    CREATE TABLE IF NOT EXISTS manager_journal (
      id serial PRIMARY KEY, on_date date NOT NULL, entry text NOT NULL,
      recorded_by text, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_handovers (
      id serial PRIMARY KEY, starts_on date NOT NULL, ends_on date NOT NULL,
      covers jsonb NOT NULL DEFAULT '[]'::jsonb, note text, recorded_by text,
      created_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz);
  `);
}

async function decisionLog() {
  const { ensureEliteSchema } = await import('./elite');
  await ensureEliteSchema();
  return all(`SELECT id, decision, expect, status, outcome, check_on::text AS check_on, (created_at ${TZ})::date::text AS day
                FROM manager_decisions ORDER BY created_at DESC, id DESC LIMIT 200`);
}

// ── 33. Answers only he can give ────────────────────────────────────────────
// Each carries the EXISTING gated tool for yes and for no. Order: a customer or
// money waiting first, marketing last.
export async function waitingDecisions() {
  const missing = [];
  const list = [];
  const add = (key, since, ask, yes, no) => list.push({ key, since, ask, yes, no });

  for (const r of await attempt(missing, 'invoice approvals', () => all(
    `SELECT id, requested_name, requested_by, customer, total::float AS total, requested_at AS since
       FROM invoice_approval_requests WHERE status = 'pending' ORDER BY requested_at, id LIMIT 50`), [])) {
    add(`approval:${r.id}`, r.since, `${r.requested_name || r.requested_by} wants to sell to ${r.customer || 'a customer'} for ${money(r.total || 0)} under your limit.`,
      { tool: 'decide_approval', input: { approval_id: r.id, decision: 'approve' } },
      { tool: 'decide_approval', input: { approval_id: r.id, decision: 'reject' } });
  }
  for (const r of await attempt(missing, 'money at the door', () => all(
    `SELECT id, by_name, amount::float AS amount, invoice_number, collected_at AS since FROM job_collections WHERE status = 'pending' ORDER BY collected_at LIMIT 50`), [])) {
    add(`door:${r.id}`, r.since, `${r.by_name || 'A driver'} reported ${money(r.amount)}${r.invoice_number ? ` for ${r.invoice_number}` : ''}. Did it arrive?`,
      { tool: 'confirm_door_money', input: { collection_id: r.id } },
      { tool: 'reject_door_money', input: { collection_id: r.id } });
  }
  for (const r of await attempt(missing, 'e-transfers to review', () => all(
    `SELECT id, sender, amount_cents, invoice_number, created_at AS since FROM manager_payments
      WHERE resolved_at IS NULL AND status LIKE 'flag%' AND invoice_number IS NOT NULL ORDER BY id LIMIT 50`), [])) {
    add(`etransfer:${r.id}`, r.since, `Is the ${money(n(r.amount_cents) / 100)} from ${r.sender || 'an unknown sender'} the payment for ${r.invoice_number}?`,
      { tool: 'match_flagged_payment', input: { payment_id: r.id, number: r.invoice_number } }, null);
  }
  for (const r of await attempt(missing, 'stock fill requests', () => all(
    `SELECT array_agg(id ORDER BY id) AS ids, COALESCE(invoice,'') AS invoice, max(vendor) AS vendor, count(*)::int AS k, min(requested_at) AS since
       FROM stock_fill_requests WHERE status = 'pending' GROUP BY 2 ORDER BY min(requested_at) LIMIT 30`), [])) {
    add(`fill:${r.ids.join('-')}`, r.since, `Fill ${plural(r.k, 'unit')} from ${r.vendor || 'a supplier'} invoice ${r.invoice || '(no number)'} onto the tracker?`,
      { tool: 'approve_fill_requests', input: { ids: r.ids } },
      { tool: 'reject_fill_requests', input: { ids: r.ids } });
  }
  for (const r of await attempt(missing, 'reseller applications', () => all(
    `SELECT id, name, email, member_requested_at AS since FROM users WHERE member_status = 'pending' ORDER BY member_requested_at NULLS LAST LIMIT 30`), [])) {
    add(`reseller:${r.id}`, r.since, `${r.name || r.email} applied to be a reseller.`,
      { tool: 'decide_reseller', input: { user_id: r.id, decision: 'approve' } },
      { tool: 'decide_reseller', input: { user_id: r.id, decision: 'reject' } });
  }
  for (const r of await attempt(missing, 'affiliate applications', () => all(
    `SELECT id, name, email, created_at AS since FROM affiliates WHERE status = 'pending' ORDER BY created_at LIMIT 30`), [])) {
    add(`affiliate:${r.id}`, r.since, `${r.name} applied to be an affiliate.`,
      { tool: 'decide_affiliate', input: { who: r.email, decision: 'approve' } },
      { tool: 'decide_affiliate', input: { who: r.email, decision: 'reject' } });
  }
  for (const r of await attempt(missing, 'marketing posts', () => all(
    `SELECT id, brand, channel, title, created_at AS since FROM marketing_posts WHERE status = 'pending' ORDER BY created_at LIMIT 30`), [])) {
    add(`post:${r.id}`, r.since, `${r.channel} post for ${r.brand}: ${r.title}.`,
      { tool: 'decide_marketing_post', input: { post_id: r.id, decision: 'approve' } },
      { tool: 'decide_marketing_post', input: { post_id: r.id, decision: 'reject' } });
  }
  return { list, missing };
}

const SITTING = 6; // about twenty seconds each
const ONE_AT_A_TIME = 'Ask ONE at a time. For each answer call that tool: it reads the change back and waits for his yes. Never take one yes for several, and skip any he does not answer.';

async function decisionsReport() {
  const { list, missing } = await waitingDecisions();
  const now = list.slice(0, SITTING);
  return {
    headline: list.length
      ? `${plural(list.length, 'answer')} waiting for you${list.length > SITTING ? `; the first ${SITTING} are about two minutes` : ''}.`
      : 'Nothing is waiting for your yes or no.',
    rows: now.map((d, i) => `${i + 1}. ${d.ask}`),
    ...(list.length > SITTING ? { moreRows: list.length - SITTING } : {}),
    ...(now.length ? { queue: now.map((d, i) => ({ n: i + 1, yes: d.yes, ...(d.no ? { no: d.no } : {}) })), how: ONE_AT_A_TIME } : {}),
    missing
  };
}

// ── 34. Promises he made ────────────────────────────────────────────────────
const SELF = ['owner', 'theowner', 'me', 'i', 'you', 'boss'];

export async function myPromises({ today = torontoToday() } = {}) {
  const missing = [];
  const emails = ownerEmails();
  const names = new Set(SELF);
  for (const r of await attempt(missing, 'your login names', () => all(
    `SELECT name FROM users WHERE lower(email) = ANY($1::text[]) UNION SELECT name FROM employees WHERE lower(email) = ANY($1::text[])`, [emails]), [])) {
    if (r.name) names.add(fold(r.name));
  }
  const mine = (email, name) => emails.includes(String(email || '').toLowerCase()) || names.has(fold(name));
  const items = [];
  const when = (late, due) => (late > 0 ? `${plural(late, 'day')} late` : late === 0 ? 'due today' : `due ${due}`);
  for (const p of await attempt(missing, 'promises', () => openPromises({ today }), [])) {
    if (mine(p.who_email, p.who)) items.push({ key: `p${p.id}:${p.due_on}`, late: p.days_late, line: `Promise ${p.id}: ${p.what}, ${when(p.days_late, p.due_on)}` });
  }
  for (const t of await attempt(missing, 'tasks', () => openTasks({ today }), [])) {
    if (mine(t.owner_email, t.owner_name)) items.push({ key: `t${t.id}:${t.due_on}`, late: n(t.days_late), line: `Task ${t.id}: ${t.title}, ${when(n(t.days_late), t.due_on)}` });
  }
  for (const f of await attempt(missing, 'follow-ups', () => all(
    `SELECT id, title, due_on::text AS due_on, ($1::date - due_on)::int AS late FROM customer_tasks
      WHERE done_at IS NULL AND lower(owner_email) = ANY($2::text[]) ORDER BY due_on LIMIT 50`, [today, emails]), [])) {
    items.push({ key: `f${f.id}:${f.due_on}`, late: n(f.late), line: `Follow-up: ${f.title}, ${when(n(f.late), f.due_on)}` });
  }
  for (const d of await attempt(missing, 'the decision log', decisionLog, [])) {
    if (d.status !== 'open' || d.check_on > today) continue;
    const late = Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${d.check_on}T12:00:00Z`)) / 86400_000);
    items.push({ key: `d${d.id}:${d.check_on}`, late, line: `You said you would check decision ${d.id} (${d.decision}), ${when(late, d.check_on)}` });
  }
  items.sort((a, b) => b.late - a.late);
  return { items, missing };
}

async function promisesMade({ today }) {
  const { items, missing } = await myPromises({ today });
  const late = items.filter((i) => i.late > 0).length;
  return answer(
    !items.length ? 'I have no open promise of yours written down.' : late ? `${plural(late, 'thing')} you promised ${late === 1 ? 'is' : 'are'} late.` : `${plural(items.length, 'open promise')} of yours, none late.`,
    items.map((i) => i.line),
    { missing, note: 'Only what was written down. Say "I promised ... by ..." and I will keep it.' });
}

// ── 37. Cover while he is away ──────────────────────────────────────────────
export const AREAS = ['approvals', 'money', 'deliveries', 'sales', 'warehouse', 'tech', 'suppliers', 'marketing', 'customers', 'other'];
const NEEDS_ADMIN = new Set(['approvals', 'money', 'suppliers']);
const NO_ACCESS = 'This is only a note of who covers what. It gives nobody any new login, permission or approval right.';

export async function currentHandover({ today = torontoToday() } = {}) {
  await ensureOwnerSchema();
  return one(`SELECT id, starts_on::text AS starts_on, ends_on::text AS ends_on, covers, note FROM manager_handovers
               WHERE ended_at IS NULL AND ends_on >= $1::date ORDER BY id DESC LIMIT 1`, [today]);
}

async function adminAlready(email) {
  const e = String(email || '').toLowerCase();
  if (!e) return false;
  if (ownerEmails().includes(e)) return true;
  const row = await attempt(null, 'staff access', () => one(
    `SELECT 1 FROM staff_access WHERE lower(email) = $1 AND role = 'admin' AND revoked_at IS NULL`, [e]));
  return !!row;
}

export async function handoverSheet({ today = torontoToday() } = {}) {
  const plan = await currentHandover({ today });
  if (!plan) return null;
  const missing = [];
  const rows = [];
  for (const c of plan.covers) {
    const cannot = NEEDS_ADMIN.has(c.area) && !(await adminAlready(c.email));
    rows.push(`${c.area}: ${c.who}${cannot ? ' (is not an admin, so can watch and ring you but cannot approve or pay)' : ''}`);
  }
  const uncovered = AREAS.filter((a) => a !== 'other' && !plan.covers.some((c) => c.area === a));
  const due = [];
  const mine = await attempt(missing, 'your promises', () => myPromises({ today }), { items: [] });
  due.push(...mine.items.filter((i) => i.late >= 0).map((i) => i.line));
  for (const p of await attempt(missing, 'promises', () => openPromises({ today }), [])) {
    if (p.due_on >= plan.starts_on && p.due_on <= plan.ends_on) due.push(`${p.who} is due to ${p.what} on ${p.due_on}`);
  }
  for (const b of await attempt(missing, 'supplier bills', () => all(
    `SELECT i.vendor, i.total::float AS total, (i.invoice_date + (s.terms_days || ' days')::interval)::date::text AS due_on
       FROM purchase_invoices i JOIN suppliers s ON s.id = i.supplier_id
      WHERE i.paid_at IS NULL AND s.terms_days IS NOT NULL AND (i.invoice_date + (s.terms_days || ' days')::interval)::date <= $1::date
      ORDER BY 3 LIMIT 20`, [plan.ends_on]), [])) {
    due.push(`${b.vendor} bill ${money(b.total || 0)} due ${b.due_on}`);
  }
  const waiting = await waitingDecisions();
  if (waiting.list.length) due.push(`${plural(waiting.list.length, 'yes or no answer')} waiting now; clear them before you go`);
  return { plan, rows, uncovered, due, missing: [...new Set([...missing, ...waiting.missing])] };
}

async function handover({ today }) {
  const s = await handoverSheet({ today });
  if (!s) return answer('No time away is written down. Tell me the dates and who covers what.', [], { areas: AREAS.join(', '), note: NO_ACCESS });
  return answer(
    `Away ${s.plan.starts_on} to ${s.plan.ends_on}.${s.uncovered.length ? ` Nobody named for ${s.uncovered.join(', ')}.` : ' Every area has a name.'}`,
    s.rows,
    { dueWhileAway: s.due.slice(0, 15), missing: s.missing, note: NO_ACCESS }, 10);
}

// ── 32. Only what truly needs him ───────────────────────────────────────────
// Three at most, most urgent first. A longer list is a list nobody acts on.
const NEEDS_MAX = 3;
async function needsYou({ today }) {
  const missing = [];
  const rows = [];
  const failed = await attempt(missing, 'failed deliveries', () => all(
    `SELECT job_number, customer_name FROM jobs WHERE status = 'failed' AND job_date = $1::date ORDER BY id LIMIT 10`, [today]), []);
  if (failed.length) rows.push(`Failed today: ${failed.map((f) => `${f.job_number || ''} ${f.customer_name || ''}`.trim()).join('; ')}.`);
  const waiting = await waitingDecisions();
  missing.push(...waiting.missing);
  if (waiting.list.length) rows.push(`${plural(waiting.list.length, 'yes or no answer')} only you can give. First: ${waiting.list[0].ask}`);
  const owed = await attempt(missing, 'unpaid deliveries', async () => (await import('./manager-five')).deliveredUnpaid(), []);
  if (owed.length) rows.push(`Delivered and not paid: ${money(owed.reduce((a, r) => a + r.balance, 0))} on ${plural(owed.length, 'order')}. Biggest: ${owed[0].name || owed[0].number}, ${money(owed[0].balance)}.`);
  const mine = await myPromises({ today });
  missing.push(...mine.missing);
  const due = mine.items.filter((i) => i.late >= 0);
  if (due.length) rows.push(`Yours, due or late: ${due.slice(0, 3).map((i) => i.line).join('; ')}${due.length > 3 ? `; ${due.length - 3} more` : ''}.`);
  const bills = await attempt(missing, 'supplier bills', () => one(
    `SELECT count(*)::int AS k, COALESCE(sum(i.total),0)::float AS v FROM purchase_invoices i JOIN suppliers s ON s.id = i.supplier_id
      WHERE i.paid_at IS NULL AND s.terms_days IS NOT NULL AND (i.invoice_date + (s.terms_days || ' days')::interval)::date < $1::date - 30`, [today]));
  if (bills?.k) rows.push(`${plural(bills.k, 'supplier bill')} more than 30 days past due, ${money(bills.v)}.`);
  const away = await attempt(null, 'handover', () => currentHandover({ today }));
  const blind = [...new Set(missing)];
  const top = rows.slice(0, NEEDS_MAX);
  return answer(
    top.length ? `${plural(top.length, 'thing')} need${top.length === 1 ? 's' : ''} you${rows.length > top.length ? `, and ${rows.length - top.length} less urgent after that` : ''}.`
      : blind.length ? 'Nothing I could read needs you, but some records did not open.' : 'Nothing needs you right now.',
    top,
    {
      missing: blind,
      ...(away && away.starts_on <= today ? { away: `You are marked away until ${away.ends_on}: ${away.covers.map((c) => `${c.who} has ${c.area}`).join(', ')}.` } : {}),
      note: 'Say only these. Do not add other news.'
    });
}

// ── 35. Before a supplier or bank meeting ───────────────────────────────────
async function journalAbout(word) {
  await ensureOwnerSchema();
  return all(`SELECT on_date::text AS day, entry FROM manager_journal WHERE entry ILIKE '%' || $1 || '%' ORDER BY on_date DESC, id DESC LIMIT 5`, [word]);
}

async function supplierPrep(name, today, missing) {
  const key = supplierKey(name);
  const s = await attempt(missing, 'the supplier list', async () => (await import('./suppliers')).resolveSupplier(name));
  const key2 = s ? supplierKey(s.name) : key;
  const MATCH = `(i.supplier_id = $1 OR regexp_replace(lower(COALESCE(i.vendor,'')), '[^a-z0-9]', '', 'g') = ANY($2::text[]))`;
  const args = [s?.id || 0, [key, key2]];
  const rows = [];
  const spend = await attempt(missing, 'their invoices', () => one(
    `SELECT count(*)::int AS k, COALESCE(sum(i.subtotal),0)::float AS v,
            COALESCE(sum(i.subtotal) FILTER (WHERE i.invoice_date > $3::date - 90),0)::float AS recent,
            COALESCE(sum(i.subtotal) FILTER (WHERE i.invoice_date <= $3::date - 90 AND i.invoice_date > $3::date - 180),0)::float AS before,
            count(*) FILTER (WHERE i.paid_at IS NULL)::int AS unpaid, COALESCE(sum(i.total) FILTER (WHERE i.paid_at IS NULL),0)::float AS owing
       FROM purchase_invoices i WHERE ${MATCH}`, [...args, today]));
  const consigned = await attempt(missing, 'drop-off units', () => one(
    `SELECT count(*) FILTER (WHERE paid_on IS NULL)::int AS k, COALESCE(sum(cost) FILTER (WHERE paid_on IS NULL),0)::float AS v
       FROM consignment_units WHERE regexp_replace(lower(COALESCE(vendor,'')), '[^a-z0-9]', '', 'g') = ANY($1::text[])`, [[key, key2]]));
  const orders = await attempt(missing, 'purchase orders', () => all(
    `SELECT order_number, ordered_on::text AS ordered_on, expected_on::text AS expected_on, (expected_on < $3::date) AS late
       FROM purchase_orders i WHERE ${MATCH} AND cancelled_at IS NULL
        AND EXISTS (SELECT 1 FROM purchase_order_lines l WHERE l.po_id = i.id AND l.qty > COALESCE((SELECT sum(r.qty) FROM purchase_order_receipts r WHERE r.line_id = l.id),0))
      ORDER BY ordered_on LIMIT 10`, [...args, today]), []);
  if (!s && !spend?.k && !consigned?.k) return { unknown: true };
  if (s) {
    rows.push(`Contact: ${s.contact_name || 'not recorded'}. Terms: ${s.terms_days == null ? 'never recorded' : `${s.terms_days} days`}.`);
  }
  if (spend?.k) {
    rows.push(`Bought before tax: ${money(spend.recent)} in the last 90 days, ${money(spend.before)} in the 90 before. ${plural(spend.k, 'invoice')}, ${money(spend.v)} in all.`);
    rows.push(spend.unpaid ? `Not marked paid: ${plural(spend.unpaid, 'invoice')}, ${money(spend.owing)}.` : 'Nothing of theirs is marked unpaid.');
  }
  if (consigned?.k) rows.push(`Drop-off units not settled: ${consigned.k}, agreed cost ${money(consigned.v)} (some may not have sold yet).`);
  if (orders.length) rows.push(`Open orders: ${orders.map((o) => `${o.order_number || 'no number'} from ${o.ordered_on}${o.late ? `, late since ${o.expected_on}` : ''}`).join('; ')}.`);
  const label = s?.name || name;
  for (const j of await attempt(missing, 'the journal', () => journalAbout(label), [])) rows.push(`Journal ${j.day}: ${j.entry}`);
  for (const p of await attempt(missing, 'promises', () => openPromises({ today }), [])) {
    if (fold(`${p.who} ${p.what}`).includes(key2)) rows.push(`Open promise: ${p.who} to ${p.what} by ${p.due_on}.`);
  }
  return { label, rows };
}

async function bankPrep(today, missing) {
  const rows = [];
  const months = await attempt(missing, 'sales', () => all(
    `SELECT to_char(date_trunc('month', o.created_at ${TZ}), 'YYYY-MM') AS m,
            COALESCE(sum(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)),0)::float AS v
       FROM orders o WHERE ${SALE('o')} AND (o.created_at ${TZ})::date >= (date_trunc('month', $1::date) - interval '3 months')::date
      GROUP BY 1 ORDER BY 1`, [today]), []);
  if (months.length) rows.push(`Sales before tax by month: ${months.map((m) => `${m.m} ${money(m.v)}${m.m === today.slice(0, 7) ? ' so far' : ''}`).join(', ')}.`);
  const pnl = await attempt(missing, 'profit and loss', async () => (await import('./daily-pnl')).dailyPnl({ from: addDays(today, -90), to: addDays(today, -1) }));
  if (pnl) rows.push(`Last 90 days after recorded costs: ${pnl.totals.net < 0 ? 'a loss of ' : ''}${money(Math.abs(pnl.totals.net))}.`);
  const roll = await attempt(null, 'bank', async () => (await import('./bankroll')).bankrollSummary(today));
  if (roll?.bankKnown) rows.push(`In the bank by my records: ${money(n(roll.total))}.`); else missing.push('the bank balance');
  const owed = await attempt(missing, 'money owed to us', () => one(
    `SELECT COALESCE(sum(x.owing),0)::float AS v, COALESCE(sum(x.owing) FILTER (WHERE x.due_date < $1::date),0)::float AS late FROM (
       SELECT i.due_date, i.total - COALESCE((SELECT sum(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0) AS owing
         FROM invoices i WHERE i.status IN ('open','partial')) x`, [today]));
  if (owed) rows.push(`Owed to us: ${money(owed.v)}, of which ${money(owed.late)} is past due.`);
  const bills = await attempt(missing, 'supplier bills', () => one('SELECT COALESCE(sum(total),0)::float AS v FROM purchase_invoices WHERE paid_at IS NULL'));
  if (bills) rows.push(`Supplier bills not marked paid: ${money(bills.v)}.`);
  const stock = await attempt(missing, 'stock', () => one('SELECT count(*)::int AS k, COALESCE(sum(cost),0)::float AS v, count(*) FILTER (WHERE cost IS NULL)::int AS blank FROM products WHERE active'));
  if (stock) rows.push(`Listed stock: ${plural(stock.k, 'unit')}, ${money(stock.v)} at cost${stock.blank ? ` (${stock.blank} with no cost)` : ''}. May include drop-offs we do not own.`);
  for (const x of pnl?.warnings || []) if (/no cost|cost list is empty/i.test(x)) missing.push(x);
  return { rows };
}

async function meetingPrep({ today, input }) {
  const missing = [];
  const who = clean(input.who, 80);
  const kind = input.meeting === 'bank' || (!input.meeting && /bank|lender|loan/i.test(who)) ? 'bank' : 'supplier';
  if (kind === 'bank') {
    const r = await bankPrep(today, missing);
    return answer('For the bank, from the records.', r.rows, {
      theyUsuallyAsk: ['What the money is for and how much', 'Statements from your accountant, and your latest filed return', 'Bank statements', 'HST and payroll filings up to date', 'Other loans and what they cost'],
      missing, note: 'These are the app\'s management figures, not accountant-prepared statements. Say so to the bank.'
    }, 10);
  }
  if (!who) return { error: 'Which supplier?' };
  const r = await supplierPrep(who, today, missing);
  if (r.unknown) return { error: `I have no supplier, invoice or drop-off under ${who}.` };
  return answer(`Before you meet ${r.label}.`, r.rows, { missing, note: 'Only what is recorded. Invoices not uploaded here do not show.' }, 10);
}

// ── 36. The company journal ─────────────────────────────────────────────────
const STOP_WORDS = new Set(['the', 'and', 'for', 'did', 'what', 'when', 'why', 'was', 'were', 'with', 'about', 'that', 'this', 'our', 'have', 'has', 'how', 'who', 'happened', 'say', 'said', 'journal']);
const wordsOf = (q) => clean(q, 200).toLowerCase().split(/[^a-z0-9-]+/).filter((w) => w.length >= 3 && !STOP_WORDS.has(w)).slice(0, 8);

export async function searchJournal({ q = '', from = null, to = null } = {}) {
  await ensureOwnerSchema();
  await ensureCompanySchema();
  const missing = [];
  const lo = isDay(from) ? from : '2000-01-01';
  const hi = isDay(to) ? to : '2999-12-31';
  const found = [];
  for (const r of await all(`SELECT on_date::text AS day, entry FROM manager_journal WHERE on_date BETWEEN $1::date AND $2::date ORDER BY on_date DESC, id DESC LIMIT 2000`, [lo, hi])) {
    found.push({ day: r.day, line: `${r.day}: ${r.entry}` });
  }
  for (const d of await attempt(missing, 'the decision log', decisionLog, [])) {
    if (d.day >= lo && d.day <= hi) found.push({ day: d.day, line: `${d.day} decision: ${d.decision}${d.expect ? ` (expected ${d.expect})` : ''}${d.status !== 'open' ? `. Turned out: ${String(d.status).replace(/_/g, ' ')}${d.outcome ? `, ${d.outcome}` : ''}` : ''}` });
  }
  for (const p of await attempt(missing, 'promises', () => all(
    `SELECT who, what, status, note, (created_at ${TZ})::date::text AS day FROM manager_promises WHERE (created_at ${TZ})::date BETWEEN $1::date AND $2::date ORDER BY id DESC LIMIT 500`, [lo, hi]), [])) {
    found.push({ day: p.day, line: `${p.day} promise: ${p.who} to ${p.what}, ${p.status}${p.note ? ` (${p.note})` : ''}` });
  }
  const words = wordsOf(q);
  const scored = found.map((f) => ({ ...f, score: words.filter((w) => f.line.toLowerCase().includes(w)).length }))
    .filter((f) => !words.length || f.score > 0)
    .sort((a, b) => b.score - a.score || b.day.localeCompare(a.day));
  return { found: scored, missing, words };
}

async function journalReport({ input }) {
  const { found, missing, words } = await searchJournal({ q: input.q, from: input.from, to: input.to });
  return answer(
    found.length ? `${plural(found.length, 'entry', 'entries')}${words.length ? ' that match' : ', newest first'}.` : words.length ? 'Nothing written down matches that.' : 'The journal is empty.',
    found.map((f) => f.line),
    { missing, note: 'Answer from these lines only. If they do not answer it, say it was not written down.' }, 12);
}

// ── 38. Habits that cost money ──────────────────────────────────────────────
const HABIT_DAYS = 90;
const HABIT_MIN = 3;

export async function costlyHabits({ today = torontoToday() } = {}) {
  const missing = [];
  const rows = [];
  const emails = ownerEmails();
  const since = addDays(today, -HABIT_DAYS);

  const disc = await attempt(missing, 'discounts', () => one(
    `SELECT count(DISTINCT i.id) FILTER (WHERE lower(i.created_by) = ANY($2::text[]) AND d.v > 0)::int AS mine_k,
            count(DISTINCT i.id) FILTER (WHERE lower(i.created_by) = ANY($2::text[]))::int AS mine_all,
            COALESCE(sum(d.v) FILTER (WHERE lower(i.created_by) = ANY($2::text[])),0)::float AS mine_v,
            count(DISTINCT i.id) FILTER (WHERE lower(i.created_by) <> ALL($2::text[]) AND d.v > 0)::int AS other_k,
            count(DISTINCT i.id) FILTER (WHERE lower(i.created_by) <> ALL($2::text[]))::int AS other_all
       FROM invoices i LEFT JOIN LATERAL (SELECT COALESCE(sum(-ii.amount),0) AS v FROM invoice_items ii WHERE ii.invoice_id = i.id AND ii.kind = 'discount') d ON true
      WHERE COALESCE(i.channel,'manual') <> 'web' AND i.status NOT IN ('void','refunded') AND i.created_by IS NOT NULL AND (i.created_at ${TZ})::date >= $1::date`, [since, emails]));
  if (disc?.mine_k >= HABIT_MIN) {
    rows.push(`Discounts on invoices raised from your login: ${money(disc.mine_v)} on ${disc.mine_k} of ${disc.mine_all}.${disc.other_all ? ` Everybody else discounted ${disc.other_k} of ${disc.other_all}.` : ''}`);
  }

  const under = await attempt(missing, 'approved sales', () => all(
    `SELECT a.id, a.payload FROM invoice_approval_requests a WHERE a.status = 'approved' AND (a.decided_at ${TZ})::date >= $1::date LIMIT 500`, [since]), []);
  if (under.length >= HABIT_MIN) {
    const skus = [...new Set(under.flatMap((a) => (a.payload?.items || []).map((i) => i.sku).filter(Boolean)))];
    const costs = new Map((skus.length ? await attempt(missing, 'unit costs', () => all('SELECT sku, cost::float AS cost FROM products WHERE sku = ANY($1::text[])', [skus]), []) : []).map((r) => [r.sku, r.cost]));
    let k = 0; let short = 0;
    for (const a of under) {
      for (const i of a.payload?.items || []) {
        const cost = costs.get(i.sku);
        if (cost > 0 && n(i.amount) > 0 && n(i.amount) < cost) { k += 1; short += cost - n(i.amount); }
      }
    }
    rows.push(`You approved ${plural(under.length, 'sale')} under the limit.${k ? ` ${plural(k, 'unit')} on them went out under cost, ${money(short)} short.` : ' None that I can cost went out under cost.'}`);
  }

  const wait = await attempt(missing, 'approval times', () => one(
    `SELECT count(*)::int AS k, percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(epoch FROM (decided_at - requested_at)) / 3600)::float AS h
       FROM invoice_approval_requests WHERE status IN ('approved','rejected') AND (decided_at ${TZ})::date >= $1::date`, [since]));
  if (wait?.k >= HABIT_MIN && wait.h >= 4) rows.push(`A rep waits ${Math.round(wait.h)} hours for your answer, typically, over ${wait.k} requests. The records cannot show whether a sale was lost by it.`);

  const late = await attempt(missing, 'supplier payments', () => one(
    `SELECT count(*)::int AS k, COALESCE(sum(i.total),0)::float AS v,
            avg(i.paid_at - (i.invoice_date + s.terms_days))::float AS days
       FROM purchase_invoices i JOIN suppliers s ON s.id = i.supplier_id
      WHERE s.terms_days IS NOT NULL AND i.paid_at >= $1::date AND i.paid_at > i.invoice_date + s.terms_days`, [since]));
  if (late?.k >= HABIT_MIN) rows.push(`${plural(late.k, 'supplier bill')} (${money(late.v)}) paid after the agreed day, ${Math.round(late.days)} days over on average. I have no record of any penalty.`);

  const free = await attempt(missing, 'client stops', () => one(
    `SELECT count(*)::int AS k FROM jobs WHERE client_id IS NOT NULL AND status = 'done' AND type NOT IN ('service','pickup','return_to_base')
        AND charge_amount IS NULL AND invoice_id IS NULL AND job_date BETWEEN $1::date AND $2::date`, [since, addDays(today, -7)]));
  if (free?.k >= HABIT_MIN) rows.push(`${plural(free.k, 'finished client delivery', 'finished client deliveries')} older than a week have no price, so they cannot be billed.`);

  return { rows, missing };
}

async function habits({ today }) {
  const { rows, missing } = await costlyHabits({ today });
  return answer(
    rows.length ? `What the last ${HABIT_DAYS} days of records show.` : `I find no repeated pattern costing money in the last ${HABIT_DAYS} days, from what I can read.`,
    rows,
    { missing, note: 'Counts only. The records do not say why you did it, and some of it may be deliberate. State the figures; do not praise or scold.' });
}

// ── 39. A handbook for a manager he hires ───────────────────────────────────
const part = (title, body) => (String(body || '').trim() ? { title, body: String(body).trim().slice(0, 6000) } : null);

export async function buildHandbook({ today = torontoToday() } = {}) {
  await ensureOwnerSchema();
  const missing = [];
  const read = (dept) => attempt(missing, `playbook ${dept}`, () => getPlaybook({ dept, fresh: true }), '');
  const [charter, company, mine, team] = [await read(CHARTER_DEPT), await read('global'), await read(RULES_DEPT), await read(TEAM_RULES_DEPT)];
  const decided = (await attempt(missing, 'the decision log', decisionLog, []))
    .slice(0, 30).map((d) => `${d.day}: ${d.decision}${d.status !== 'open' ? ` -> ${String(d.status).replace(/_/g, ' ')}${d.outcome ? `, ${d.outcome}` : ''}` : ''}`);
  const approvals = await attempt(missing, 'approvals', () => all(
    `SELECT status, decision_note, total::float AS total FROM invoice_approval_requests WHERE status IN ('approved','rejected') ORDER BY decided_at DESC LIMIT 200`), []);
  const yes = approvals.filter((a) => a.status === 'approved').length;
  const howHeDecides = approvals.length
    ? [`Sales under the limit: ${yes} approved, ${approvals.length - yes} rejected.`, ...approvals.filter((a) => a.decision_note).slice(0, 10).map((a) => `${a.status} ${money(a.total || 0)}: ${a.decision_note}`)].join('\n')
    : '';
  const journal = (await attempt(missing, 'the journal', () => all(
    'SELECT on_date::text AS day, entry FROM manager_journal ORDER BY on_date DESC, id DESC LIMIT 30'), [])).map((j) => `${j.day}: ${j.entry}`);
  const sections = [
    part('The job', charter || DEFAULT_CHARTER),
    part('Rules for everyone', TEAM_CHARTER),
    part('Company playbook', company),
    part('Rules given by correction (owner only)', mine),
    part('Rules given to the team', team),
    part('How approvals have been answered', howHeDecides),
    part('Decisions and how they turned out', decided.join('\n')),
    part('From the company journal', journal.join('\n'))
  ].filter(Boolean);
  const empty = [!company && 'the company playbook', !mine && !team && 'rules of your own', !decided.length && 'the decision log', !journal.length && 'the journal'].filter(Boolean);
  const text = [`How we run things (built ${today})`, ...sections.map((s) => `\n== ${s.title} ==\n${s.body}`)].join('\n');
  return { sections, text, empty, missing };
}

const PRIVATE = 'It can contain rules about money and about people. Read it before you hand it to anybody.';

async function handbook({ today }) {
  const h = await buildHandbook({ today });
  return answer(`Handbook in ${plural(h.sections.length, 'section')}.`, h.sections.map((s) => s.title),
    {
      text: h.text.slice(0, 20000), missing: h.missing,
      ...(h.empty.length ? { thin: `Nothing yet in ${h.empty.join(', ')}.` } : {}),
      note: `${PRIVATE} Do not read it all aloud; offer to email it to him.`
    }, 10);
}

// ── 40. What the Manager should stop doing ──────────────────────────────────
const KEEP = new Set(['owner_alert', 'phone_line']);

export async function stopCandidates({ today = torontoToday() } = {}) {
  const missing = [];
  const out = [];
  const state = await attempt(missing, 'the job switches', async () => (await import('./manager-auto')).autoState(), {});
  const sends = await attempt(missing, 'automatic messages', () => all(
    `SELECT job, count(*)::int AS k, count(DISTINCT body)::int AS different FROM manager_auto_sends
      WHERE status = 'sent' AND (at ${TZ})::date > $1::date - 30 GROUP BY job`, [today]), []);
  for (const s of sends) {
    const j = state[s.job];
    if (!j?.on || KEEP.has(s.job) || j.audience === 'customer' || s.job.startsWith('you_')) continue;
    const same = s.k - s.different;
    if (same >= 3) out.push({ key: `same:${s.job}`, line: `"${j.label}" sent ${s.k} messages in 30 days and ${same} repeated an earlier one word for word.`, off: s.job });
    else if (s.k >= 12) out.push({ key: `loud:${s.job}`, line: `"${j.label}" sent ${s.k} messages in 30 days. If you do not read them, switch it off.`, off: s.job });
  }
  const calls = await attempt(missing, 'calls', () => one(
    `SELECT count(*)::int AS k, count(answered_at)::int AS answered FROM manager_calls
      WHERE trigger IN ('cron','scheduled','morning','alert') AND (started_at ${TZ})::date > $1::date - 30`, [today]));
  if (calls?.k >= 5 && calls.answered * 2 < calls.k) out.push({ key: 'calls', line: `I rang you ${calls.k} times on my own in 30 days and ${calls.answered} were answered.` });
  const chased = await attempt(missing, 'chased tasks', () => all(
    `SELECT id, owner_name, title, chases FROM manager_tasks WHERE status = 'open' AND due_on < $1::date - 7 ORDER BY chases DESC LIMIT 20`, [today]), []);
  const stuck = chased.filter((t) => t.chases >= 1);
  if (stuck.length >= 2) out.push({ key: 'chasing', line: `Texting is not closing ${plural(stuck.length, 'task')} over a week late (for example ${stuck[0].owner_name}: ${stuck[0].title}). Drop them or take them up yourself.` });
  const posts = await attempt(missing, 'marketing drafts', () => one(
    `SELECT count(*)::int AS k FROM marketing_posts WHERE status = 'pending' AND (created_at ${TZ})::date < $1::date - 14`, [today]));
  if (posts?.k >= 3) out.push({ key: 'posts', line: `${plural(posts.k, 'marketing draft')} have waited over two weeks for an answer. Stop making them until these are answered.` });
  const unchecked = (await attempt(missing, 'the decision log', decisionLog, [])).filter((d) => d.status === 'open' && d.check_on < addDays(today, -14));
  if (unchecked.length >= 3) out.push({ key: 'decisions', line: `${plural(unchecked.length, 'logged decision')} were never checked. Either close them or stop asking me to log them.` });
  return { list: out, missing };
}

async function stopDoing({ today }) {
  const { list, missing } = await stopCandidates({ today });
  const offs = list.filter((c) => c.off).map((c) => ({ job: c.off, tool: 'set_auto_job', input: { job: c.off, state: 'off' } }));
  return answer(
    list.length ? `${plural(list.length, 'thing')} I could stop doing.` : 'Nothing I do shows as wasted, from what I can see.',
    list.map((c) => c.line),
    { ...(offs.length ? { switchOff: offs } : {}), missing, note: 'I cannot tell whether you read an email. These are suggestions; nothing is switched off without your yes.' });
}

// ── Writing down ────────────────────────────────────────────────────────────
async function journalAdd(input, { today, by }) {
  const entry = clean(input.entry, 1000);
  if (!entry) return { error: 'What should the journal say?' };
  const day = isDay(input.day) ? input.day : today;
  if (day > today) return { error: 'The journal is for what has happened. For something coming, make it a promise.' };
  await ensureOwnerSchema();
  const dup = await one('SELECT id FROM manager_journal WHERE on_date = $1::date AND lower(entry) = lower($2)', [day, entry]);
  if (dup) return { error: 'That is already in the journal.' };
  await query('INSERT INTO manager_journal (on_date, entry, recorded_by) VALUES ($1::date,$2,$3)', [day, entry, by]);
  return { ok: true, said: `written in the journal for ${day}` };
}

const coverList = (input) => (Array.isArray(input.covers) ? input.covers : []).slice(0, 20)
  .map((c) => ({ area: AREAS.includes(c?.area) ? c.area : 'other', who: clean(c?.who, 80) })).filter((c) => c.who);

async function awayPlan(input, { today, by }) {
  const from = isDay(input.from) ? input.from : today;
  if (!isDay(input.to) || input.to < from || input.to < today) return { error: 'Which day are you back?' };
  const wanted = coverList(input);
  if (!wanted.length) return { error: 'Who covers what?' };
  const covers = [];
  for (const c of wanted) {
    const { matches } = await findStaff(c.who);
    const exact = matches.filter((m) => fold(m.name) === fold(c.who));
    const set = exact.length ? exact : matches;
    if (!set.length) return { error: `I have no staff member or driver called ${c.who}.` };
    if (new Set(set.map((m) => fold(m.name))).size > 1) return { error: `Which one: ${set.map((m) => m.name).join(', ')}?` };
    covers.push({ area: c.area, who: set[0].name, email: set[0].email || null });
  }
  await ensureOwnerSchema();
  await query('UPDATE manager_handovers SET ended_at = now() WHERE ended_at IS NULL');
  await query('INSERT INTO manager_handovers (starts_on, ends_on, covers, note, recorded_by) VALUES ($1::date,$2::date,$3::jsonb,$4,$5)',
    [from, input.to, JSON.stringify(covers), clean(input.note, 500) || null, by]);
  return { ok: true, said: `cover written down for ${from} to ${input.to}: ${covers.map((c) => `${c.who} has ${c.area}`).join(', ')}. Nobody was told and nobody got new access` };
}

async function awayEnd() {
  await ensureOwnerSchema();
  const rows = await all('UPDATE manager_handovers SET ended_at = now() WHERE ended_at IS NULL RETURNING id');
  return rows.length ? { ok: true, said: 'the cover plan is closed' } : { error: 'No cover plan is open.' };
}

// To his own mailbox and nowhere else.
async function mailHim(subject, text, mail) {
  const send = mail || (await import('./email')).sendEmail;
  const r = await send({ to: SERVICE_EMAIL, subject, html: `<div style="white-space:pre-wrap">${esc(text)}</div>` });
  return r?.ok ? { ok: true, said: `${subject} is in your email` } : { error: 'The email did not go.' };
}

const ACTIONS = {
  journal_add: journalAdd,
  my_promise: (i, c) => addPromise({ who: 'Owner', what: i.what, due_on: i.due_on }, { today: c.today, by: c.by }),
  away_plan: awayPlan,
  away_end: awayEnd,
  email_handbook: async (i, c) => mailHim('How we run things', `${PRIVATE}\n\n${(await buildHandbook({ today: c.today })).text}`, c.mail),
  email_handover: async (i, c) => {
    const s = await handoverSheet({ today: c.today });
    if (!s) return { error: 'No time away is written down.' };
    const text = [`Away ${s.plan.starts_on} to ${s.plan.ends_on}`, '', ...s.rows, ...(s.uncovered.length ? [`Nobody named for: ${s.uncovered.join(', ')}`] : []),
      '', 'Due while away:', ...(s.due.length ? s.due : ['nothing recorded']), ...(s.plan.note ? ['', s.plan.note] : []), '', NO_ACCESS].join('\n');
    return mailHim('Cover while you are away', text, c.mail);
  }
};

// ── The two tools ───────────────────────────────────────────────────────────
const REPORTS = {
  needs_me: needsYou, decisions: decisionsReport, my_promises: promisesMade, meeting_prep: meetingPrep, journal: journalReport,
  handover, costly_habits: habits, handbook, stop_doing: stopDoing
};

const str = (description) => ({ type: 'string', description });
const pick = (values, description) => ({ type: 'string', enum: values, description });

export const TOOLS_YOU = [
  {
    name: 'owner_desk',
    description: 'Read only, for him. needs_me (only what truly needs him); decisions (his yes/no answers, about two minutes, one at a time); my_promises; meeting_prep (supplier or bank); journal (questions about what happened); handover; costly_habits; handbook (for a manager he hires); stop_doing.',
    input_schema: {
      type: 'object',
      properties: {
        report: pick(Object.keys(REPORTS), 'Which one.'),
        meeting: pick(['supplier', 'bank'], 'meeting_prep.'),
        who: str('meeting_prep: the supplier.'),
        q: str('journal: what he is asking about.'),
        from: str('journal: YYYY-MM-DD.'),
        to: str('journal: YYYY-MM-DD.')
      },
      required: ['report']
    }
  },
  {
    name: 'owner_record',
    description: 'journal_add (something that happened, his words); my_promise (something HE promised, with a day); away_plan (who covers what; grants no access, tells nobody); away_end; email_handbook and email_handover (to him only). After his yes.',
    input_schema: {
      type: 'object',
      properties: {
        action: pick(Object.keys(ACTIONS), 'What to do.'),
        entry: str('journal_add.'),
        day: str('journal_add: YYYY-MM-DD it happened. Default today.'),
        what: str('my_promise.'),
        due_on: str('my_promise: YYYY-MM-DD.'),
        from: str('away_plan: first day away. Default today.'),
        to: str('away_plan: last day away.'),
        covers: { type: 'array', description: 'away_plan.', items: { type: 'object', properties: { who: str('Staff name.'), area: pick(AREAS, 'What they look after.') }, required: ['who', 'area'] } },
        note: str('away_plan.')
      },
      required: ['action']
    }
  }
];
export const NAMES_YOU = new Set(TOOLS_YOU.map((t) => t.name));
export const GATED_YOU = new Set(['owner_record']);

export async function readBackYOU(name, input = {}) {
  if (name !== 'owner_record') return name;
  switch (input.action) {
    case 'journal_add': return `write in the journal${input.day ? ` for ${input.day}` : ''}: ${clean(input.entry, 300)}`;
    case 'my_promise': return `write down that you will ${clean(input.what, 250).replace(/^(will|to)\s+/i, '') || 'do something'} by ${input.due_on || 'a day you have not given'}`;
    case 'away_plan': return `note that you are away until ${input.to || 'a day you have not given'}, with ${coverList(input).map((c) => `${c.who} on ${c.area}`).join(', ') || 'nobody named'}. This gives nobody new access`;
    case 'away_end': return 'close the cover plan';
    case 'email_handbook': return 'email the handbook to you';
    case 'email_handover': return 'email the cover sheet to you';
    default: return 'write something down';
  }
}

export async function runToolYOU(name, input = {}, ctx = {}, said = async () => {}) {
  if (!NAMES_YOU.has(name)) return { error: 'Unknown tool.' };
  if (!hasDb()) return { error: 'I cannot reach the records right now.' };
  const today = torontoToday(ctx.now || new Date());
  try {
    if (name === 'owner_desk') {
      const report = Object.hasOwn(REPORTS, input.report) ? REPORTS[input.report] : null;
      return report ? await report({ today, input }) : { error: 'Which one do you want?' };
    }
    const act = Object.hasOwn(ACTIONS, input.action) ? ACTIONS[input.action] : null;
    if (!act) return { error: 'What should I write down?' };
    if (ctx.dry) return { ok: true, said: `would ${await readBackYOU(name, input)}` };
    const r = await act(input, { today, by: ctx.caller || 'Owner', mail: ctx.mail });
    if (r.ok) await said(ctx.callId, ctx.dept, input.action, r.said, {});
    return r;
  } catch (e) {
    console.error(`${name} failed`, e?.message || e);
    return { error: 'I could not work that out from the records.' };
  }
}

// ── Automatic jobs. All OFF until he asks. Plans only read. ─────────────────
export const JOBS_YOU = {
  you_promises: { label: 'Morning: things you promised that are due or late', audience: 'owner', defaultOn: false, hours: [8, 12], cap: 1 },
  you_decisions: { label: 'Once a day: yes or no answers that have waited over a day', audience: 'owner', defaultOn: false, hours: [9, 13], cap: 1 },
  you_stop_review: { label: 'Monday: things I should stop doing', audience: 'owner', defaultOn: false, hours: [9, 13], cap: 1, weekday: 'Mon' }
};

const mark = (key) => createHash('sha1').update(String(key)).digest('base64url').slice(0, 10);

// Each problem is mailed once: the ref lists the problems in the message.
async function mailOnce(job, problems, subject, intro) {
  if (!problems.length) return [];
  let done = new Set();
  try {
    done = new Set((await all('SELECT ref FROM manager_auto_sends WHERE job = $1', [job])).flatMap((r) => String(r.ref).split('.')));
  } catch (e) {
    if (!/does not exist/i.test(e?.message || '')) throw e;
  }
  const take = problems.filter((p) => !done.has(mark(p.key))).slice(0, 40);
  if (!take.length) return [];
  const title = subject(take.length);
  return [{
    ref: take.map((p) => mark(p.key)).join('.'), channel: 'email', to: SERVICE_EMAIL, subject: title, label: title,
    body: take.map((p) => p.line).join('\n'),
    html: `<p>${esc(intro)}</p><ul>${take.map((p) => `<li>${esc(p.line)}</li>`).join('')}</ul>`
  }];
}

export const PLANS_YOU = {
  you_promises: async ({ now = new Date() } = {}) => {
    const { items } = await myPromises({ today: torontoToday(now) });
    return mailOnce('you_promises', items.filter((i) => i.late >= 0), (k) => `${plural(k, 'thing')} you promised`, 'Due today or late.');
  },
  you_decisions: async ({ now = new Date() } = {}) => {
    const { list } = await waitingDecisions();
    const old = list.filter((d) => d.since && now.getTime() - new Date(d.since).getTime() > 86400_000);
    return mailOnce('you_decisions', old.map((d) => ({ key: d.key, line: d.ask })), (k) => `${plural(k, 'answer')} waiting for you`,
      'Waiting more than a day. Ring me and say "my decisions".');
  },
  you_stop_review: async ({ now = new Date() } = {}) => {
    const { list } = await stopCandidates({ today: torontoToday(now) });
    return mailOnce('you_stop_review', list, (k) => `${plural(k, 'thing')} I could stop doing`, 'Nothing is switched off unless you say so.');
  }
};
