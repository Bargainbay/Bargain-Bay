// Money and tasks flowing: ask for missing costs, match e-transfers for one yes,
// catch under-cost quotes, warn before a balance is due, and keep the task list
// honest (one owner, one date, no duplicates, no dead ones).
//
// TWO tools. `flow_look` only reads. `flow_do` writes, after the owner's yes.
//
// Rules that must hold:
//   · Money only moves through confirmDeposit, the same function the Payments in
//     screen uses, and only on deposits ranked "sure", named by number in the yes.
//   · Cost is returned to the owner's line only.
//   · Multani Homes is owner-only: never on a staff list, staff email or staff task.
//   · Scheduled jobs email staff or the owner. Never a customer. All start off.
//
// Do NOT import manager-auto* or manager-tools.js from here: they merge these in.
import { query, hasDb } from './db';
import { ensureJobSchema, balancesForOrders } from './jobs';
import { ensureShiftSchema } from './shifts';
import { ensureFinanceSchema } from './finance';
import { ensureTaskSchema, closeTask, HANDOFF_BY } from './manager-chase';
import { findStaff, staffByEmail } from './staff-texts';
import { completeTask } from './crm';
import { depositQueue, confirmDeposit } from './deposit-match';
import { needsPersonLines } from './cost-audit';
import { consignedSkus, preTaxCostSql } from './consignment';
import { notMoneyOnlySql } from './supplier-payments';
import { cashAtTheDoor } from './cash-at-the-door';
import { keep, kept } from './manager-hundred-store';
import { torontoToday, money, round2, phoneKey, formatPhone, SERVICE_EMAIL, SALES_EMAIL } from './constants';

const PUSH = 'h-flow_push';
const WHY = 'h-flow_why';
const BY = 'manager@bargainbay.ca';
const LIST = 12;

const REPORTS = ['no_cost', 'deposits', 'under_cost', 'due_tomorrow', 'cash_today', 'double_charges', 'fuel_by_van', 'hst_missing',
  'duplicates', 'done_already', 'unowned', 'off_tasks', 'top_three', 'dead', 'call_list', 'stuck', 'day_end'];
const ACTIONS = ['confirm_deposits', 'merge_tasks', 'close_done', 'own_task', 'move_off', 'push_task', 'drop_dead', 'note_why'];
const OWNER_REPORTS = new Set(['no_cost', 'deposits', 'under_cost', 'double_charges', 'hst_missing']);

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description = '') => ({ type: 'string', description });

export const TOOLS = [
  {
    name: 'flow_look',
    description: 'Read only, money and tasks: no_cost (sold without a cost), deposits (e-transfers ready for one yes), under_cost (quotes, or one sku at a price), due_tomorrow, cash_today (to collect on stops), double_charges (bank), fuel_by_van, hst_missing, duplicates / done_already / unowned / off_tasks / dead tasks, top_three (who), call_list (one call per customer), stuck, day_end.',
    input_schema: S({ report: { type: 'string', enum: REPORTS }, who: str('top_three: staff name.'), sku: str('under_cost: one unit.'), price: { type: 'number', description: 'under_cost: price before tax.' } }, ['report'])
  },
  {
    name: 'flow_do',
    description: 'After a yes: confirm_deposits (ids from flow_look deposits), merge_tasks, close_done, own_task (give one owner and date), move_off (tasks of people off today to who), push_task (new date, asks why the second time), drop_dead, note_why (why a task is not done).',
    input_schema: S({
      action: { type: 'string', enum: ACTIONS },
      ids: { type: 'array', items: { type: 'number' }, description: 'confirm_deposits: deposit numbers.' },
      id: { type: 'number', description: 'own_task, push_task, note_why: task number.' },
      list: { type: 'string', enum: ['task', 'followup'], description: 'own_task: staff task (default) or customer follow-up.' },
      who: str('Staff name.'), date: str('YYYY-MM-DD.'), reason: str('Their own words.')
    }, ['action'])
  }
];
export const NAMES = new Set(TOOLS.map((t) => t.name));
export const GATED = new Set(['flow_do']);

export const JOBS = {
  'h-flow_nocost': { label: 'Ask for the cost of a unit sold without one', audience: 'owner', defaultOn: false, hours: [8, 21], cap: 5 },
  'h-flow_deposits': { label: 'Morning: e-transfers ready to confirm with one yes', audience: 'owner', defaultOn: false, hours: [8, 11], cap: 1 },
  'h-flow_under_cost': { label: 'An open quote priced under cost', audience: 'owner', defaultOn: false, hours: [8, 21], cap: 1 },
  'h-flow_due_tomorrow': { label: 'Rep reminder: a balance is due tomorrow', audience: 'office', defaultOn: false, hours: [9, 16], cap: 25 },
  'h-flow_double_charges': { label: 'Two identical bank charges in one week', audience: 'owner', defaultOn: false, hours: [9, 12], cap: 1 },
  'h-flow_fuel': { label: 'Friday: fuel receipts totalled per van', audience: 'owner', defaultOn: false, hours: [15, 19], cap: 1, weekday: 'Fri' },
  'h-flow_hst': { label: 'HST answers missing before month end', audience: 'owner', defaultOn: false, hours: [9, 12], cap: 1 },
  'h-flow_top_three': { label: 'Each person\'s top three once they have clocked in', audience: 'office', defaultOn: false, hours: [7, 14], cap: 20 },
  'h-flow_stuck': { label: 'Only what is stuck', audience: 'owner', defaultOn: false, hours: [9, 12], cap: 1 },
  'h-flow_day_end': { label: 'End of day: done, not done and why', audience: 'owner', defaultOn: false, hours: [18, 22], cap: 1 }
};

class Plain extends Error {}
const text = (v) => String(v ?? '').trim();
const lower = (v) => text(v).toLowerCase();
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const nowOf = (ctx) => ctx.now || new Date();
const todayOf = (ctx) => torontoToday(nowOf(ctx));
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(text(d)) && !Number.isNaN(Date.parse(`${text(d)}T12:00:00Z`));
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const isOwner = (ctx) => ctx.caller === 'Owner';
const hidden = (s, ctx) => !isOwner(ctx) && /multani/i.test(String(s || ''));
const TZ = `AT TIME ZONE 'America/Toronto'`;
const out = (say, rows = [], extra = {}) => ({ say, rows: rows.slice(0, LIST), more: Math.max(0, rows.length - LIST), ...extra });
const all = async (sql, p) => (await query(sql, p)).rows;

async function ready() {
  await ensureJobSchema();
  await ensureShiftSchema();
  await ensureFinanceSchema();
  await ensureTaskSchema();
}

// ── 1. Sold without a cost ──────────────────────────────────────────────────
// Only the lines the tracker cannot fill: nobody is asked what the sheet knows.
async function noCostLines(ctx) {
  return (await needsPersonLines(ctx.read ? { read: ctx.read } : {})).lines;
}
const costLine = (l) => `${l.invoice} ${l.customer}: ${l.description || l.sku} (${l.sku}), sold ${money(l.sold)} on ${l.day}`;

async function noCost(input, ctx) {
  const lines = await noCostLines(ctx);
  return out(lines.length ? `${plural(lines.length, 'sold unit')} with no cost anywhere. What did each one cost?` : 'Every sold unit has a cost, or the tracker can fill it.',
    lines.map(costLine), { note: 'Type the cost on the invoices page. Use 0 only if it really cost nothing.' });
}

// ── 2. E-transfers, one yes ─────────────────────────────────────────────────
async function sureDeposits() {
  const queue = await depositQueue({ status: 'new', limit: 300 });
  const taken = new Set();
  const sure = [];
  for (const d of queue) {
    const s = (d.suggestions || [])[0];
    if (!s || s.confidence !== 'sure' || taken.has(`${s.kind}:${s.id}`)) continue;
    taken.add(`${s.kind}:${s.id}`);
    sure.push({ id: d.id, amount: round2(d.amountCents / 100), sender: d.sender || 'no name', day: d.receivedOn, kind: s.kind, targetId: s.id, ref: s.ref, name: s.name, why: s.why });
  }
  return { sure, waiting: queue.length };
}
const depositLine = (d) => `#${d.id}: ${money(d.amount)} from ${d.sender} on ${d.day} ${d.kind === 'payment' ? 'is the payment already entered on' : 'pays'} ${d.ref} ${d.name || ''} (${d.why.join(', ')})`;

async function deposits() {
  const { sure, waiting } = await sureDeposits();
  const sum = round2(sure.reduce((a, d) => a + d.amount, 0));
  return out(sure.length ? `${plural(sure.length, 'e-transfer')}, ${money(sum)}, are certain matches. Say yes to confirm them all.`
    : `No e-transfer is a certain match. ${waiting} waiting for a person.`,
  sure.map(depositLine), { ids: sure.map((d) => d.id), waiting });
}

// ── 3. Under cost before it is invoiced ─────────────────────────────────────
async function quotesUnderCost(today) {
  const consigned = [...(await consignedSkus())];
  const COST = preTaxCostSql('qi.sku', 'COALESCE(qi.cost, p.cost)', '$2');
  return all(
    `SELECT q.number, q.name, qi.description, qi.sku, qi.amount::float AS price, round((${COST})::numeric, 2)::float AS cost
       FROM quotes q
       JOIN quote_items qi ON qi.quote_id = q.id LEFT JOIN products p ON p.sku = qi.sku
      WHERE q.status = 'open' AND (q.expires_at IS NULL OR q.expires_at >= $1::date)
        AND COALESCE(qi.cost, p.cost) IS NOT NULL AND qi.amount < (${COST}) - 1
      ORDER BY q.number`, [today, consigned]);
}
const underLine = (r) => `${r.number} ${r.name || ''}: ${r.description || r.sku} at ${money(r.price)}, cost ${money(r.cost)}`;

async function underCost(input, ctx) {
  const sku = text(input.sku);
  if (sku) {
    const consigned = [...(await consignedSkus())];
    const [u] = await all(`SELECT sku, round((${preTaxCostSql('p.sku', 'p.cost', '$2')})::numeric, 2)::float AS cost FROM products p WHERE upper(sku) = upper($1)`, [sku, consigned]);
    if (!u || u.cost == null) return out(`I have no cost on record for ${sku}, so I cannot say.`);
    const price = Number(input.price);
    if (!(price >= 0)) return out(`${u.sku} cost ${money(u.cost)}. At what price?`);
    return out(price < u.cost ? `Under cost: ${money(price)} against a cost of ${money(u.cost)}, ${money(u.cost - price)} short.` : `Not under cost: ${money(price)} against ${money(u.cost)}.`,
      [], { under: price < u.cost });
  }
  const rows = await quotesUnderCost(todayOf(ctx));
  return out(rows.length ? `${plural(rows.length, 'line')} on open quotes under cost.` : 'No open quote is under cost.',
    rows.map(underLine), { note: 'Quotes only. An invoice raised directly goes out at once, so ask me the sku and price first.' });
}

// ── 4. Due tomorrow ─────────────────────────────────────────────────────────
async function dueOn(day) {
  return (await all(
    `SELECT i.number, i.name, i.phone, i.created_by,
            (i.total - COALESCE((SELECT sum(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0))::float AS owing
       FROM invoices i
      WHERE i.status IN ('open','partial') AND i.due_date = $1::date
        AND COALESCE(i.channel,'manual') <> 'web' AND COALESCE(i.brand,'bargain_bay') <> 'rs_solutions'
      ORDER BY i.number`, [day])).filter((r) => r.owing > 0.005);
}
const dueLine = (r) => `${r.number} ${r.name || ''}: ${money(r.owing)} due${r.phone ? `, ${formatPhone(r.phone)}` : ''}`;

async function dueTomorrow(input, ctx) {
  const rows = (await dueOn(addDays(todayOf(ctx), 1))).filter((r) => !hidden(r.name, ctx));
  return out(rows.length ? `${plural(rows.length, 'balance')} due tomorrow, ${money(round2(rows.reduce((a, r) => a + r.owing, 0)))}.` : 'No balance is due tomorrow.', rows.map(dueLine));
}

// ── 6. Cash expected today ──────────────────────────────────────────────────
async function cashToday(input, ctx) {
  const day = todayOf(ctx);
  const stops = (await all(
    `SELECT j.job_number, j.order_id, j.customer_name, j.notes, j.collect_cash, j.collect_cash_note, COALESCE(u.name, u.email) AS driver
       FROM jobs j LEFT JOIN users u ON u.id = j.driver_id
      WHERE j.job_date = $1::date AND j.status NOT IN ('done','failed','cancelled') ORDER BY j.seq NULLS LAST, j.id`, [day]))
    .filter((s) => !hidden(s.customer_name, ctx));
  const balances = await balancesForOrders(stops.map((s) => s.order_id).filter(Boolean));
  let balance = 0; let cash = 0; let guessed = 0;
  const rows = [];
  for (const s of stops) {
    const b = balances.get(s.order_id)?.balanceDue || 0;
    const c = cashAtTheDoor({ collectCash: s.collect_cash, collectCashNote: s.collect_cash_note, notes: s.notes });
    if (!b && !c) continue;
    balance += b; cash += c?.typed ? c.amount : 0; guessed += c && !c.typed ? c.amount : 0;
    rows.push(`${s.job_number} ${s.customer_name || ''}, ${s.driver || 'NO DRIVER'}: ${[b && `${money(b)} balance`, c && `${money(c.amount)} cash at the door${c.typed ? '' : ' (read off the note, check it)'}`].filter(Boolean).join(' and ')}`);
  }
  return out(rows.length ? `${money(round2(balance + cash))} to collect today on open stops: ${money(round2(balance))} on invoices, ${money(round2(cash))} cash at the door.${guessed ? ` Another ${money(round2(guessed))} is only in the notes.` : ''}` : 'Nothing is down to be collected on today\'s open stops.',
    rows, { note: 'Balances can be paid by e-transfer, not only cash. Stops already finished are not in this.' });
}

// ── 7. The same charge twice ────────────────────────────────────────────────
export async function doubleCharges(today, days = 30) {
  await ready();
  await (await import('./bank-activity')).ensureBankActivitySchema();
  const rows = await all(
    `SELECT * FROM (
       SELECT 'e' || id AS key, incurred_on::text AS day, COALESCE(vendor,'') AS who, round((amount + COALESCE(tax,0))::numeric, 2)::float AS amount
         FROM expenses WHERE source = 'plaid' AND incurred_on >= $1::date
       UNION ALL
       SELECT 'b' || id, activity_date::text, COALESCE(who_override, counterparty, name, ''), round((-amount)::numeric, 2)::float
         FROM bank_activity WHERE amount < 0 AND pending = false AND activity_date >= $1::date
     ) x ORDER BY day, key`, [addDays(today, -days)]);
  const by = new Map();
  for (const r of rows) {
    const who = lower(r.who).replace(/[^a-z]/g, '');
    if (!who || !(r.amount > 0)) continue;
    const k = `${who}:${r.amount.toFixed(2)}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  const found = [];
  for (const list of by.values()) {
    for (let i = 1; i < list.length; i += 1) {
      const a = list[i - 1]; const b = list[i];
      if (Date.parse(b.day) - Date.parse(a.day) <= 7 * 86400_000) found.push({ key: `${a.key}-${b.key}`, who: b.who, amount: b.amount, first: a.day, second: b.day });
    }
  }
  return found;
}
const doubleLine = (d) => `${d.who}: ${money(d.amount)} on ${d.first} and ${d.first === d.second ? 'again the same day' : d.second}`;

async function doubles(input, ctx) {
  const list = await doubleCharges(todayOf(ctx));
  return out(list.length ? `${plural(list.length, 'pair')} of identical charges within a week, last 30 days.` : 'No two identical bank charges within a week, last 30 days.',
    list.map(doubleLine), { note: 'Two real purchases can look the same. Check the statement.' });
}

// ── 9. Fuel per van ─────────────────────────────────────────────────────────
async function fuelRows(today) {
  return all(
    `SELECT COALESCE(v.name, 'No van recorded') AS van, count(*)::int AS fills, COALESCE(sum(e.amount),0)::float AS total,
            count(*) FILTER (WHERE e.receipt_path IS NULL AND e.receipt_url IS NULL)::int AS missing,
            sum(e.litres)::float AS litres
       FROM dispatch_expenses e LEFT JOIN vehicles v ON v.id = e.vehicle_id
      WHERE e.kind = 'gas' AND e.expense_date BETWEEN $1::date - 6 AND $1::date
      GROUP BY 1 ORDER BY 3 DESC`, [today]);
}
const fuelLine = (r) => `${r.van}: ${money(r.total)} on ${plural(r.fills, 'fill')}${r.litres ? `, ${r.litres} L` : ''}${r.missing ? `, ${r.missing} with NO receipt photo` : ', all with receipts'}`;

async function fuelByVan(input, ctx) {
  const rows = await fuelRows(todayOf(ctx));
  return out(rows.length ? `${money(round2(rows.reduce((a, r) => a + r.total, 0)))} of fuel in the last 7 days, ${plural(rows.length, 'van')}.` : 'No fuel is recorded for the last 7 days.', rows.map(fuelLine));
}

// ── 10. HST not answered ────────────────────────────────────────────────────
async function hstRows(today) {
  return all(
    `SELECT incurred_on::text AS day, vendor, category, amount::float AS amount FROM expenses
      WHERE tax IS NULL AND incurred_on BETWEEN $1::date AND $2::date AND ${notMoneyOnlySql('expenses')}
      ORDER BY amount DESC, id`, [`${today.slice(0, 7)}-01`, today]);
}
const hstLine = (r) => `${r.day} ${r.vendor || 'no vendor'} ${money(r.amount)}${r.category ? ` (${r.category})` : ''}`;

async function hstMissing(input, ctx) {
  const rows = await hstRows(todayOf(ctx));
  return out(rows.length ? `${plural(rows.length, 'expense')} this month, ${money(round2(rows.reduce((a, r) => a + r.amount, 0)))}, with no HST answer.` : 'Every expense this month has its HST answer.',
    rows.map(hstLine), { note: 'Answer them on the Financial page.' });
}

// ── Tasks ───────────────────────────────────────────────────────────────────
const openStaffTasks = (today) => all(
  `SELECT id, title, owner_name, owner_email, created_by, due_on::text AS due_on, chases, ($1::date - due_on)::int AS late
     FROM manager_tasks WHERE status = 'open' ORDER BY due_on, id`, [today]);
const openFollowups = (today) => all(
  `SELECT t.id, t.title, t.owner_email, t.due_on::text AS due_on, ($1::date - t.due_on)::int AS late,
          c.name AS customer, c.email, c.phone
     FROM customer_tasks t JOIN customers c ON c.id = t.customer_id WHERE t.done_at IS NULL ORDER BY t.due_on NULLS FIRST, t.id`, [today]);

const INV = /\bINV-?\d+\b/gi;
const RS = /\bRS-\d+\b/gi;
const CHASE = /^(chase|collect|follow)/i;
const found = (title, re) => [...new Set((String(title).match(re) || []).map((x) => x.toUpperCase()))];

// 11: two open tasks to chase the same invoice. The overdue hand-off's own one is kept.
async function duplicateGroups(today) {
  const by = new Map();
  for (const t of await openStaffTasks(today)) {
    const inv = found(t.title, INV);
    if (inv.length !== 1 || !(CHASE.test(t.title) || /\bowes\b/i.test(t.title))) continue;
    if (!by.has(inv[0])) by.set(inv[0], []);
    by.get(inv[0]).push(t);
  }
  return [...by].filter(([, list]) => list.length > 1).map(([number, list]) => {
    const sorted = [...list].sort((a, b) => Number(b.created_by === HANDOFF_BY) - Number(a.created_by === HANDOFF_BY) || a.id - b.id);
    return { number, keep: sorted[0], extra: sorted.slice(1) };
  });
}
const dupLine = (g) => `${g.number}: keep task ${g.keep.id} (${g.keep.owner_name}), close ${g.extra.map((t) => `${t.id} (${t.owner_name})`).join(', ')}`;

// 12 and 17: what the invoice, stop and quote records say about each open task.
async function judged(today) {
  const tasks = await openStaffTasks(today);
  const followups = await openFollowups(today);
  const invNos = tasks.flatMap((t) => found(t.title, INV));
  const stopNos = tasks.flatMap((t) => found(t.title, RS));
  const invoices = new Map((await all('SELECT upper(number) AS n, status FROM invoices WHERE upper(number) = ANY($1::text[])', [invNos])).map((r) => [r.n, r.status]));
  const stops = new Map((await all('SELECT upper(job_number) AS n, status FROM jobs WHERE upper(job_number) = ANY($1::text[])', [stopNos])).map((r) => [r.n, r.status]));
  const quotes = (await all(`SELECT number, status FROM quotes WHERE status IN ('accepted','converted','void')`)).filter((q) => q.number);
  const done = []; const dead = [];
  for (const t of tasks) {
    const inv = found(t.title, INV); const rs = found(t.title, RS);
    if (inv.length && CHASE.test(t.title)) {
      if (inv.every((n) => invoices.get(n) === 'paid')) done.push({ list: 'task', ...t, why: `${inv.join(', ')} is paid` });
      else if (inv.every((n) => ['void', 'refunded'].includes(invoices.get(n)))) dead.push({ list: 'task', ...t, why: `${inv.join(', ')} is ${invoices.get(inv[0]) === 'void' ? 'void' : 'refunded'}, there is nothing to collect` });
    } else if (rs.length === 1 && !inv.length) {
      if (stops.get(rs[0]) === 'done' && /^(close|deliver|finish)/i.test(t.title)) done.push({ list: 'task', ...t, why: `${rs[0]} is marked done` });
      else if (stops.get(rs[0]) === 'cancelled') dead.push({ list: 'task', ...t, why: `${rs[0]} was cancelled` });
    }
  }
  for (const f of followups) {
    const q = quotes.find((x) => new RegExp(`quote ${x.number.replace(/[^\w-]/g, '')}(?![\\w-])`, 'i').test(f.title));
    if (!q) continue;
    if (q.status === 'void') dead.push({ list: 'followup', ...f, why: `quote ${q.number} is void` });
    else done.push({ list: 'followup', ...f, why: `quote ${q.number} was ${q.status}` });
  }
  return { done, dead };
}
const judgedLine = (t) => `${t.list === 'task' ? 'Task' : 'Follow-up'} ${t.id}, ${t.title}: ${t.why}`;

// 13
async function unownedRows(today) {
  return (await openFollowups(today)).filter((f) => !f.owner_email || !f.due_on);
}
const unownedLine = (f) => `Follow-up ${f.id}, ${f.title} (${f.customer || 'no name'}): ${[!f.owner_email && 'no owner', !f.due_on && 'no date'].filter(Boolean).join(' and ')}`;

// 14
const absent = (day) => all('SELECT who, lower(who_email) AS email FROM manager_absences WHERE day = $1::date', [day]);
const isOff = (list, t) => list.some((a) => (a.email && a.email === lower(t.owner_email)) || (t.owner_name && lower(a.who) === lower(t.owner_name)));
async function offTasks(today) {
  const off = await absent(today);
  return off.length ? (await openStaffTasks(today)).filter((t) => isOff(off, t)) : [];
}
const taskLine = (t) => `Task ${t.id}, ${t.title}: ${t.owner_name}, due ${t.due_on}`;

// 15
export async function topThree(email, today, ctx = {}) {
  const me = lower(email);
  const mine = [
    ...(await openStaffTasks(today)).filter((t) => lower(t.owner_email) === me).map((t) => ({ due: t.due_on, chases: t.chases, line: `Task ${t.id}: ${t.title}` })),
    ...(await openFollowups(today)).filter((f) => lower(f.owner_email) === me).map((f) => ({ due: f.due_on || '9999', chases: 0, line: `${f.title} (${f.customer || 'customer'})` }))
  ].filter((x) => !hidden(x.line, ctx));
  return mine.sort((a, b) => a.due.localeCompare(b.due) || b.chases - a.chases).slice(0, 3)
    .map((x) => `${x.line}${x.due < today ? ' (late)' : x.due === today ? ' (today)' : ''}`);
}

async function topReport(input, ctx) {
  if (!text(input.who)) throw new Plain('Whose top three?');
  const { matches } = await findStaff(input.who);
  if (matches.length !== 1 || !matches[0].email) throw new Plain(matches.length > 1 ? `Which one: ${matches.map((m) => m.name).join(', ')}?` : `I have no staff member called ${text(input.who)}.`);
  const rows = await topThree(matches[0].email, todayOf(ctx), ctx);
  return out(rows.length ? `${matches[0].name}'s top ${rows.length}.` : `${matches[0].name} has nothing open.`, rows);
}

// 18: everything about one customer, in one call.
export async function callList(today, ctx = {}) {
  const people = new Map();
  const add = (phone, email, name, why) => {
    const key = phoneKey(phone) || lower(email) || lower(name);
    if (!key || hidden(name, ctx)) return;
    // The same person may be known by phone on one record and email on another.
    let p = people.get(key) || [...people.values()].find((x) => (email && x.email === lower(email)) || (phoneKey(phone) && x.key === phoneKey(phone)));
    if (!p) { p = { key, name: name || email, email: lower(email), phone: phone || null, why: [] }; people.set(key, p); }
    p.phone = p.phone || phone || null;
    p.why.push(why);
  };
  for (const f of await openFollowups(today)) if (f.due_on && f.due_on <= today) add(f.phone, f.email, f.customer, f.title);
  const owing = await all(
    `SELECT i.number, i.name, i.email, i.phone, ($1::date - i.due_date)::int AS late,
            (i.total - COALESCE((SELECT sum(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0))::float AS owing
       FROM invoices i WHERE i.status IN ('open','partial') AND i.due_date <= $1::date
        AND COALESCE(i.channel,'manual') <> 'web' AND COALESCE(i.brand,'bargain_bay') <> 'rs_solutions'`, [today]);
  for (const i of owing) if (i.owing > 0.005) add(i.phone, i.email, i.name, `${i.number} owes ${money(i.owing)}${i.late ? `, ${i.late} days late` : ', due today'}`);
  const quotes = await all(
    `SELECT number, name, email, total::float AS total FROM quotes
      WHERE status = 'open' AND (expires_at IS NULL OR expires_at >= $1::date) AND (created_at ${TZ})::date <= $1::date - 2`, [today]);
  for (const q of quotes) add(null, q.email, q.name, `quote ${q.number} unanswered, ${money(q.total)}`);
  return [...people.values()].sort((a, b) => b.why.length - a.why.length);
}
const callLine = (p) => `${p.name}${p.phone ? `, ${formatPhone(p.phone)}` : ', no phone'}: ${p.why.join('; ')}`;

async function calls(input, ctx) {
  const list = await callList(todayOf(ctx), ctx);
  return out(list.length ? `${plural(list.length, 'customer')} to ring, one call each.` : 'Nobody needs a call today.', list.map(callLine));
}

// 16, 19, 20
const notes = async (kind) => new Map((await kept(kind)).map((r) => [r.ref, r.data]));

export async function stuckRows(today) {
  const pushes = await notes(PUSH);
  const off = await absent(today);
  const rows = [];
  for (const t of await openStaffTasks(today)) {
    const push = pushes.get(String(t.id));
    const why = [
      t.late >= 2 && `${t.late} days late`, t.chases >= 2 && 'chased twice today with no answer',
      push?.count >= 2 && `pushed ${push.count} times${push.reason ? ` (${push.reason})` : ''}`,
      t.late >= 0 && isOff(off, t) && 'owner is off'
    ].filter(Boolean);
    if (why.length) rows.push(`Task ${t.id}, ${t.title} (${t.owner_name}): ${why.join(', ')}`);
  }
  for (const f of await openFollowups(today)) {
    if (f.late >= 7 || (!f.owner_email && f.late > 0)) rows.push(`Follow-up ${f.id}, ${f.title} (${f.customer || 'no name'}): ${f.late} days late${f.owner_email ? '' : ', nobody has it'}`);
  }
  return rows;
}

async function stuck(input, ctx) {
  const rows = (await stuckRows(todayOf(ctx))).filter((r) => !hidden(r, ctx));
  return out(rows.length ? `${plural(rows.length, 'thing')} stuck. Everything else is moving or not yet due.` : 'Nothing is stuck.', rows);
}

export async function dayEnd(today) {
  const why = await notes(WHY);
  const pushes = await notes(PUSH);
  const off = await absent(today);
  const done = [
    ...(await all(`SELECT title, owner_name AS who FROM manager_tasks WHERE status = 'done' AND (done_at ${TZ})::date = $1::date ORDER BY done_at`, [today])),
    ...(await all(`SELECT title, done_by AS who FROM customer_tasks WHERE (done_at ${TZ})::date = $1::date ORDER BY done_at`, [today]))
  ].map((r) => `Done: ${r.title} (${r.who || 'no name'})`);
  const open = [];
  // A task pushed today counts as not done today even though its date moved.
  for (const t of await openStaffTasks(today)) {
    const push = pushes.get(String(t.id));
    if (t.late < 0 && push?.on !== today) continue;
    const said = why.get(String(t.id))?.reason || push?.reason;
    open.push(`Not done: ${t.title} (${t.owner_name}). ${said ? `Why: ${said}` : isOff(off, t) ? 'Why: off today' : 'No reason given'}`);
  }
  for (const f of await openFollowups(today)) {
    if (f.due_on && f.due_on <= today) open.push(`Not done: ${f.title} (${f.customer || 'customer'}). ${f.owner_email ? 'No reason given' : 'Why: nobody has it'}`);
  }
  return { done, open };
}

async function dayEndReport(input, ctx) {
  const d = await dayEnd(todayOf(ctx));
  return out(`${d.done.length} done, ${d.open.length} not done today.`, [...d.open, ...d.done].filter((r) => !hidden(r, ctx)));
}

const listReport = (rows, some, none, line, extra) => out(rows.length ? some(rows) : none, rows.map(line), extra);
const READ = {
  no_cost: noCost, deposits, under_cost: underCost, due_tomorrow: dueTomorrow, cash_today: cashToday, double_charges: doubles,
  fuel_by_van: fuelByVan, hst_missing: hstMissing,
  duplicates: async (i, ctx) => listReport(await duplicateGroups(todayOf(ctx)), (r) => `${plural(r.length, 'invoice has', 'invoices have')} more than one chase task.`, 'No invoice has two chase tasks.', dupLine),
  done_already: async (i, ctx) => listReport((await judged(todayOf(ctx))).done.filter((t) => !hidden(t.title, ctx)), (r) => `${plural(r.length, 'task')} already done according to the records.`, 'No open task is already done on the records.', judgedLine),
  unowned: async (i, ctx) => listReport((await unownedRows(todayOf(ctx))).filter((f) => !hidden(`${f.title} ${f.customer}`, ctx)), (r) => `${plural(r.length, 'follow-up')} missing an owner or a date. Staff tasks always have both.`, 'Every open task has one owner and one date.', unownedLine),
  off_tasks: async (i, ctx) => listReport((await offTasks(todayOf(ctx))).filter((t) => !hidden(t.title, ctx)), (r) => `${plural(r.length, 'task')} held by somebody off today.`, 'Nobody recorded off today is holding a task.', taskLine),
  top_three: topReport,
  dead: async (i, ctx) => listReport((await judged(todayOf(ctx))).dead.filter((t) => !hidden(t.title, ctx)), (r) => `${plural(r.length, 'task')} nobody can act on.`, 'I find no dead task.', judgedLine),
  call_list: calls, stuck, day_end: dayEndReport
};

// ── Actions ─────────────────────────────────────────────────────────────────
async function planDeposits(input) {
  const ids = [...new Set((Array.isArray(input.ids) ? input.ids : []).map(Number).filter(Number.isInteger))];
  if (!ids.length) throw new Plain('Which deposits? Ask me for the deposits report first.');
  const { sure } = await sureDeposits();
  const picks = ids.map((id) => sure.find((d) => d.id === id));
  const bad = ids.filter((id, n) => !picks[n]);
  if (bad.length) throw new Plain(`Deposit ${bad.join(', ')} is not a certain match any more. Read the list again.`);
  return {
    verb: `confirm ${plural(picks.length, 'e-transfer')}, ${money(round2(picks.reduce((a, d) => a + d.amount, 0)))}: ${picks.map((d) => `${money(d.amount)} on ${d.ref} ${d.name || ''}`.trim()).join('; ')}. Where this pays an invoice or order, it is recorded and the customer gets the usual receipt or confirmation`,
    run: async () => {
      const done = []; const failed = [];
      for (const d of picks) {
        try { await confirmDeposit(d.id, { kind: d.kind, id: d.targetId, by: BY }); done.push(d.ref); }
        catch (e) { failed.push(`${d.ref}: ${e.message}`); }
      }
      if (!done.length) throw new Plain(`None went through. ${failed.join('; ')}`);
      return { line: `confirmed ${done.join(', ')}${failed.length ? `. Not done: ${failed.join('; ')}` : ''}`, detail: { done, failed } };
    }
  };
}

async function planMerge(input, ctx) {
  const groups = await duplicateGroups(todayOf(ctx));
  if (!groups.length) throw new Plain('No invoice has two chase tasks.');
  return {
    verb: `merge the duplicates: ${groups.slice(0, 8).map(dupLine).join('; ')}${groups.length > 8 ? `; and ${groups.length - 8} more` : ''}`,
    run: async () => {
      let n = 0;
      for (const g of groups) {
        for (const t of g.extra) {
          // The hand-off never re-raises a dropped invoice, so its own duplicate is closed as done instead.
          await closeTask(t.id, { status: t.created_by === HANDOFF_BY ? 'done' : 'dropped', outcome: `Merged into task ${g.keep.id}` });
          n += 1;
        }
      }
      return { line: `merged ${plural(n, 'duplicate task')}`, detail: {} };
    }
  };
}

function planJudged(which, verbWord) {
  return async (input, ctx) => {
    const list = (await judged(todayOf(ctx)))[which];
    if (!list.length) throw new Plain(which === 'done' ? 'No open task is already done on the records.' : 'I find no dead task.');
    return {
      verb: `${verbWord} ${plural(list.length, 'task')}: ${list.slice(0, 8).map(judgedLine).join('; ')}${list.length > 8 ? `; and ${list.length - 8} more` : ''}`,
      run: async () => {
        for (const t of list) {
          if (t.list === 'followup') await completeTask(t.id, { by: BY, outcome: `${which === 'done' ? 'Done' : 'Dropped'}: ${t.why}` });
          else await closeTask(t.id, { status: which === 'done' ? 'done' : 'dropped', outcome: t.why });
        }
        return { line: `${which === 'done' ? 'closed' : 'dropped'} ${plural(list.length, 'task')}, with the reason on each`, detail: { ids: list.map((t) => `${t.list}:${t.id}`) } };
      }
    };
  };
}

async function person(who) {
  if (!text(who)) throw new Plain('Who should have it?');
  const { matches } = await findStaff(who);
  if (matches.length !== 1) throw new Plain(matches.length ? `Which one: ${matches.map((m) => m.name).join(', ')}?` : `I have no staff member called ${text(who)}.`);
  return matches[0];
}
const staffTask = async (id, today) => {
  const t = (await openStaffTasks(today)).find((x) => x.id === Number(id));
  if (!t) throw new Plain('There is no open task with that number.');
  return t;
};

async function planOwn(input, ctx) {
  const today = todayOf(ctx);
  const followup = input.list === 'followup';
  const t = followup ? (await openFollowups(today)).find((x) => x.id === Number(input.id)) : await staffTask(input.id, today);
  if (!t) throw new Plain('There is no open follow-up with that number.');
  const p = text(input.who) ? await person(input.who) : null;
  const date = text(input.date);
  if (date && (!isDay(date) || date < today)) throw new Plain('Which day? It cannot be in the past.');
  if (!p && !(followup ? t.owner_email : t.owner_name)) throw new Plain('Who should have it?');
  if (!date && !t.due_on) throw new Plain('By which day?');
  if (!p && !date) throw new Plain('Give me a person or a day.');
  if (p && followup && !p.email) throw new Plain(`${p.name} has no email, so I cannot put it on their list.`);
  if (p && /multani/i.test(`${t.title} ${t.customer || ''}`)) throw new Plain('Multani is yours only. It does not go to staff.');
  return {
    verb: `give ${followup ? 'follow-up' : 'task'} ${t.id}, ${t.title}, ${[p && `to ${p.name}`, date && `due ${date}`].filter(Boolean).join(', ')}`,
    run: async () => {
      if (followup) {
        await query('UPDATE customer_tasks SET owner_email = COALESCE($2, owner_email), due_on = COALESCE($3::date, due_on) WHERE id = $1 AND done_at IS NULL', [t.id, p?.email || null, date || null]);
      } else {
        await query(`UPDATE manager_tasks SET owner_name = COALESCE($2, owner_name), owner_email = CASE WHEN $2::text IS NULL THEN owner_email ELSE $3 END, due_on = COALESCE($4::date, due_on) WHERE id = $1 AND status = 'open'`,
          [t.id, p?.name || null, p?.email || null, date || null]);
      }
      return { line: `${followup ? 'follow-up' : 'task'} ${t.id} updated`, detail: { id: t.id } };
    }
  };
}

async function planMoveOff(input, ctx) {
  const today = todayOf(ctx);
  const tasks = await offTasks(today);
  const movable = tasks.filter((t) => !/multani/i.test(t.title));
  if (!movable.length) throw new Plain('Nobody off today is holding a task I can move.');
  const p = await person(input.who);
  if (isOff(await absent(today), { owner_name: p.name, owner_email: p.email })) throw new Plain(`${p.name} is off today too.`);
  return {
    verb: `move ${plural(movable.length, 'task')} from ${[...new Set(movable.map((t) => t.owner_name))].join(', ')} to ${p.name}: ${movable.slice(0, 6).map((t) => t.title).join('; ')}${movable.length < tasks.length ? '. Multani stays with you' : ''}`,
    run: async () => {
      for (const t of movable) {
        await query(`UPDATE manager_tasks SET owner_name = $2, owner_email = $3, chases = 0, chase_day = NULL, last_chased_at = NULL WHERE id = $1 AND status = 'open'`, [t.id, p.name, p.email || null]);
      }
      return { line: `${plural(movable.length, 'task')} moved to ${p.name}. Nobody was texted`, detail: { ids: movable.map((t) => t.id) } };
    }
  };
}

async function planPush(input, ctx) {
  const today = todayOf(ctx);
  const t = await staffTask(input.id, today);
  const date = text(input.date);
  if (!isDay(date) || date <= today || date <= t.due_on) throw new Plain(`To which later day? It is due ${t.due_on}.`);
  const had = (await notes(PUSH)).get(String(t.id)) || { count: 0 };
  const reason = text(input.reason).slice(0, 300) || had.reason || null;
  if (had.count >= 1 && !reason) throw new Plain(`Task ${t.id} has been pushed once already. Why is it moving again?`);
  return {
    verb: `push task ${t.id}, ${t.title}, from ${t.due_on} to ${date}${had.count ? `, push number ${had.count + 1}` : ''}${text(input.reason) ? `, because ${text(input.reason)}` : ''}`,
    run: async () => {
      await query(`UPDATE manager_tasks SET due_on = $2::date, chases = 0, chase_day = NULL WHERE id = $1 AND status = 'open'`, [t.id, date]);
      await keep(PUSH, t.id, { count: had.count + 1, reason, on: today }, ctx.caller);
      return { line: `task ${t.id} is now due ${date}`, detail: { id: t.id, pushes: had.count + 1 } };
    }
  };
}

async function planWhy(input, ctx) {
  const t = await staffTask(input.id, todayOf(ctx));
  const reason = text(input.reason).slice(0, 300);
  if (!reason) throw new Plain('What is the reason?');
  return {
    verb: `note on task ${t.id}, ${t.title}, that it is not done because ${reason}`,
    run: async () => { await keep(WHY, t.id, { reason }, ctx.caller); return { line: `noted on task ${t.id}`, detail: { id: t.id } }; }
  };
}

const PLAN = {
  confirm_deposits: planDeposits, merge_tasks: planMerge, close_done: planJudged('done', 'close'), own_task: planOwn,
  move_off: planMoveOff, push_task: planPush, drop_dead: planJudged('dead', 'drop'), note_why: planWhy
};

// ── Scheduled ───────────────────────────────────────────────────────────────
const item = (ref, to, subject, body) => ({ ref, channel: 'email', to, subject, label: subject, body, html: `<p>${esc(body).replace(/\n/g, '<br>')}</p>` });
const digest = (ref, rows, subject, foot = '', to = SERVICE_EMAIL) => (rows.length
  ? [item(ref, to, subject, [...rows.slice(0, 40), rows.length > 40 ? `and ${rows.length - 40} more` : null, foot || null].filter(Boolean).join('\n'))] : []);
const plan = (fn) => async (ctx = {}) => { await ready(); return fn(ctx, torontoToday(ctx.now || new Date())); };

export const PLANS = {
  'h-flow_nocost': plan(async (ctx, today) => {
    const by = new Map();
    for (const l of (await noCostLines(ctx)).filter((x) => x.day >= addDays(today, -14))) by.set(l.invoice, [...(by.get(l.invoice) || []), l]);
    return [...by].map(([number, lines]) => item(`inv:${number}`, SERVICE_EMAIL, `What did the unit on ${number} cost?`,
      `${lines.map(costLine).join('\n')}\nType the cost on the invoices page. Use 0 only if it really cost nothing.`));
  }),
  'h-flow_deposits': plan(async (ctx, today) => {
    const { sure } = await sureDeposits();
    return digest(today, sure.map(depositLine), `${plural(sure.length, 'e-transfer')} ready to confirm`, 'Nothing is recorded yet. Tell the Manager yes.');
  }),
  'h-flow_under_cost': plan(async (ctx, today) => {
    const rows = await quotesUnderCost(today);
    const ref = rows.map((r) => `${r.number}/${r.sku}/${r.price}`).join(',');
    return digest(ref, rows.map(underLine), 'Open quotes under cost', 'Not invoiced yet.');
  }),
  'h-flow_due_tomorrow': plan(async (ctx, today) => {
    const day = addDays(today, 1);
    const items = [];
    for (const r of await dueOn(day)) {
      if (/multani/i.test(r.name || '')) continue;
      const rep = r.created_by ? await staffByEmail(r.created_by) : null;
      items.push(item(`${r.number}:${day}`, rep?.email || SALES_EMAIL, `${r.number} is due tomorrow`, `${dueLine(r)}\nRing or email them today. Nothing has been sent to the customer.`));
    }
    return items;
  }),
  'h-flow_double_charges': plan(async (ctx, today) => {
    const list = await doubleCharges(today, 10);
    return digest(list.map((d) => d.key).join(','), list.map(doubleLine), 'Identical bank charges within a week');
  }),
  'h-flow_fuel': plan(async (ctx, today) => digest(today, (await fuelRows(today)).map(fuelLine), 'Fuel by van this week')),
  'h-flow_hst': plan(async (ctx, today) => {
    // The last four days of the month, once a day until answered.
    if (addDays(today, 4).slice(0, 7) === today.slice(0, 7)) return [];
    const rows = await hstRows(today);
    return digest(today, rows.map(hstLine), `${plural(rows.length, 'expense')} with no HST answer before month end`);
  }),
  'h-flow_top_three': plan(async (ctx, today) => {
    const people = await all(
      `SELECT DISTINCT lower(e.email) AS email, e.name FROM staff_shifts s JOIN employees e ON e.id = s.employee_id
        WHERE e.active = true AND (s.started_at ${TZ})::date = $1::date ORDER BY 2`, [today]);
    const items = [];
    for (const p of people) {
      const rows = await topThree(p.email, today);
      if (rows.length) items.push(item(`${today}:${p.email}`, p.email, 'Your top three today', rows.map((r, n) => `${n + 1}. ${r}`).join('\n')));
    }
    return items;
  }),
  'h-flow_stuck': plan(async (ctx, today) => digest(today, await stuckRows(today), 'Stuck')),
  'h-flow_day_end': plan(async (ctx, today) => {
    const d = await dayEnd(today);
    return digest(today, [...d.open, ...d.done], `Today: ${d.done.length} done, ${d.open.length} not done`, '');
  })
};

// ── Doors ───────────────────────────────────────────────────────────────────
const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('flow failed', e?.message || e);
  return { error: `I could not do that (${e?.message || 'unknown error'}).` };
};

async function planAction(input, ctx) {
  if (!isOwner(ctx)) throw new Plain('Only the owner, on his own line, can do that.');
  const p = Object.hasOwn(PLAN, input.action) ? PLAN[input.action] : null;
  if (!p) throw new Plain(`Which one? ${ACTIONS.join(', ')}.`);
  if (!hasDb()) throw new Plain('I cannot reach the records right now.');
  await ready();
  return p(input, ctx);
}

export async function precheck(name, input = {}, ctx = {}) {
  if (!GATED.has(name)) return null;
  try { await planAction(input, ctx); return null; } catch (e) { return failed(e); }
}

export async function readBack(name, input = {}, ctx = {}) {
  if (!GATED.has(name)) return name;
  try { return (await planAction(input, { caller: 'Owner', ...ctx })).verb; }
  catch (e) { return `nothing yet, because: ${failed(e).error}`; }
}

export async function run(name, input = {}, ctx = {}, said = async () => {}) {
  try {
    if (name === 'flow_look') {
      const report = Object.hasOwn(READ, input.report) ? READ[input.report] : null;
      if (!report) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      if (OWNER_REPORTS.has(input.report) && !isOwner(ctx)) return { error: 'Only the owner, on his own line, can hear that.' };
      if (!hasDb()) return { error: 'I cannot reach the records right now.' };
      await ready();
      return { report: input.report, ...(await report(input, ctx)) };
    }
    if (name === 'flow_do') {
      const p = await planAction(input, ctx);
      if (ctx.dry) return { ok: true, said: `I would ${p.verb}` };
      const r = await p.run();
      await said(ctx.callId, ctx.dept, name, r.line, r.detail);
      return { ok: true, said: r.line };
    }
    return { error: 'Unknown tool.' };
  } catch (e) { return failed(e); }
}

export const IDEAS = {
  1: { how: 'job', use: 'h-flow_nocost', note: 'Asks you by email about each recent sale with no cost that the tracker cannot fill, within the job run rather than the very second.' },
  2: { how: 'action', use: 'confirm_deposits', note: 'The morning job lists only certain matches and one yes confirms them through the Payments in function.' },
  3: { how: 'job', use: 'h-flow_under_cost', note: 'Open quotes are checked and any sku and price can be asked first; a directly raised invoice cannot be intercepted from here.' },
  4: { how: 'job', use: 'h-flow_due_tomorrow', note: 'Emails the rep who raised the invoice the day before the balance is due.' },
  5: { how: 'existing', use: 'customer_message', note: 'Its payment_link kind already sends the invoice page with how to pay; card payments are off.' },
  6: { how: 'report', use: 'cash_today', note: 'Adds up invoice balances and cash at the door on today\'s open stops.' },
  7: { how: 'job', use: 'h-flow_double_charges', note: 'Finds the same payee and amount twice within seven days in the bank feed.' },
  8: { how: 'existing', use: 'money_insight', note: 'Its pay_order report already lists each unpaid supplier bill with how late or when due.' },
  9: { how: 'job', use: 'h-flow_fuel', note: 'Friday total per van with the count of fills missing a receipt photo.' },
  10: { how: 'job', use: 'h-flow_hst', note: 'Lists this month\'s expenses with no HST answer in the last four days of the month.' },
  11: { how: 'action', use: 'merge_tasks', note: 'Keeps one chase task per invoice and closes the rest with a note.' },
  12: { how: 'action', use: 'close_done', note: 'One yes closes tasks the records show are done; the overdue hand-off already closes its own without asking.' },
  13: { how: 'action', use: 'own_task', note: 'Lists follow-ups with no owner or date and sets them; staff tasks already require both.' },
  14: { how: 'action', use: 'move_off', note: 'Moves every task of people recorded off today to the person you name.' },
  15: { how: 'job', use: 'h-flow_top_three', note: 'Emails each person who has clocked in their three most urgent items, on the next job run.' },
  16: { how: 'action', use: 'push_task', note: 'The second push is refused until a reason is given, counting only pushes made through this command.' },
  17: { how: 'action', use: 'drop_dead', note: 'Drops chase tasks on void or refunded invoices, cancelled stops and void quotes, with the reason.' },
  18: { how: 'report', use: 'call_list', note: 'One line per customer with every reason to ring them.' },
  19: { how: 'job', use: 'h-flow_stuck', note: 'Only late, unanswered, repeatedly pushed or ownerless items.' },
  20: { how: 'job', use: 'h-flow_day_end', note: 'Done, not done and the recorded reason, or says no reason was given.' }
};
