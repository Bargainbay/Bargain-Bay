// The Manager's view of the company: promises, how decisions turned out, the case
// against a move, one-person jobs, first-week scripts, workload, the morning
// huddle, business what-ifs, what the owner usually decides, and what the Manager
// itself did in a month.
//
// Two tools, not one per ability: company_insight only READS; company_record
// writes down what was said (a promise, its ending, the huddle's actions) and runs
// after a yes. Nothing here is ever sent to a customer.
//
// Every answer is `headline` + `rows` (8 at most). A source that cannot be read is
// named in `missing`, never shown as zero.
//
// Do NOT import manager-auto* or manager-tools* statically: they merge these in.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { torontoToday, money, SERVICE_EMAIL } from './constants';
import { SALE, preTaxProfitByRep } from './exec-sql';
import { findStaff, staffByEmail } from './staff-texts';
import { assignTask, openTasks, ensureTaskSchema } from './manager-chase';
import { getPlaybook } from './playbook';
import { TEAM_CHARTER } from './manager-charter-text';

const TZ = `AT TIME ZONE 'America/Toronto'`;
const MAX_ROWS = 8;
const n = (v) => Number(v) || 0;
const clean = (v, max = 300) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const addDays = (iso, d) => new Date(Date.parse(`${iso}T12:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);
const daysFrom = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400_000);
const plural = (k, w, many) => `${k} ${k === 1 ? w : (many || `${w}s`)}`;
const dollars = (v) => (v < 0 ? `minus ${money(-v)}` : money(v));
const answer = (headline, rows = [], extra = {}) => {
  const more = rows.length - MAX_ROWS;
  return { headline, rows: rows.slice(0, MAX_ROWS), ...(more > 0 ? { moreRows: more } : {}), ...extra };
};
const attempt = async (missing, label, fn, fallback = null) => {
  try { return await fn(); } catch (e) {
    console.error(`company read failed: ${label}`, e?.message || e);
    if (missing && !missing.includes(label)) missing.push(label);
    return fallback;
  }
};
const one = async (sql, p) => (await query(sql, p)).rows[0];
const all = async (sql, p) => (await query(sql, p)).rows;

// Not memoised (a fresh test database would be skipped). Mirrors migration 0105.
export async function ensureCompanySchema() {
  if (!hasDb()) return;
  await query(`
    CREATE TABLE IF NOT EXISTS manager_promises (
      id serial PRIMARY KEY, who text NOT NULL, who_email text, what text NOT NULL, due_on date NOT NULL,
      status text NOT NULL DEFAULT 'open', note text, recorded_by text,
      created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz);
    CREATE INDEX IF NOT EXISTS idx_manager_promises_open ON manager_promises (due_on) WHERE status = 'open';
  `);
}

// ── 31. Promises ────────────────────────────────────────────────────────────
export async function openPromises({ today = torontoToday() } = {}) {
  await ensureCompanySchema();
  return all(
    `SELECT id, who, who_email, what, due_on::text AS due_on, ($1::date - due_on)::int AS days_late
       FROM manager_promises WHERE status = 'open' ORDER BY due_on, id LIMIT 200`, [today]);
}

const promiseLine = (p) => `${p.id}: ${p.who} will ${p.what}, ${p.days_late > 0 ? `${plural(p.days_late, 'day')} overdue` : p.days_late === 0 ? 'due today' : `due ${p.due_on}`}`;

async function promisesReport({ today }) {
  const rows = await openPromises({ today });
  const late = rows.filter((p) => p.days_late > 0);
  const closed = await all(`SELECT status, count(*)::int AS k FROM manager_promises WHERE status IN ('kept','broken') AND closed_at > now() - interval '90 days' GROUP BY 1`);
  const k = (s) => closed.find((c) => c.status === s)?.k || 0;
  const headline = !rows.length ? 'No open promises are written down.'
    : late.length ? `${plural(late.length, 'promise')} overdue, ${rows.length - late.length} not yet due.`
      : `${plural(rows.length, 'open promise')}, none overdue.`;
  return answer(headline, rows.map(promiseLine), { ...(closed.length ? { last90Days: `${k('kept')} kept, ${k('broken')} broken` } : {}), note: 'Only promises somebody told me to write down are here.' });
}

const promiseInput = (i, today) => {
  const who = clean(i.who, 80);
  const what = clean(i.what, 250).replace(/^(will|to)\s+/i, '').replace(/[.!]+$/, '');
  if (!who) return { error: 'Who made the promise?' };
  if (!what) return { error: `What did ${who} promise?` };
  if (!isDay(i.due_on)) return { error: 'By which day?' };
  if (i.due_on < addDays(today, -60)) return { error: 'That day is more than two months ago. Which day did you mean?' };
  return { who, what, due: i.due_on };
};

export async function addPromise(input, { today = torontoToday(), by = 'Owner' } = {}) {
  const p = promiseInput(input, today);
  if (p.error) return p;
  await ensureCompanySchema();
  // A staff email is stored only when the name points at exactly one person.
  const { matches } = await findStaff(p.who);
  const staff = matches.length === 1 ? matches[0] : null;
  const who = staff?.name || p.who;
  const dup = await one(`SELECT id FROM manager_promises WHERE status = 'open' AND lower(who) = lower($1) AND lower(what) = lower($2)`, [who, p.what]);
  if (dup) return { error: `That is already written down as promise ${dup.id}.` };
  const row = await one(
    `INSERT INTO manager_promises (who, who_email, what, due_on, recorded_by) VALUES ($1,$2,$3,$4::date,$5) RETURNING id`,
    [who, staff?.email || null, p.what, p.due, by]);
  return { ok: true, id: row.id, said: `promise ${row.id} written down: ${who} will ${p.what} by ${p.due}` };
}

export async function closePromise({ promise_id: id, status = 'kept', note } = {}) {
  await ensureCompanySchema();
  const st = ['kept', 'broken', 'dropped'].includes(status) ? status : 'kept';
  const row = await one(
    `UPDATE manager_promises SET status = $2, note = $3, closed_at = now() WHERE id = $1 AND status = 'open' RETURNING id, who, what`,
    [Number(id) || 0, st, clean(note) || null]);
  return row ? { ok: true, id: row.id, said: `promise ${row.id} (${row.who}: ${row.what}) is marked ${st}` } : { error: 'There is no open promise with that number.' };
}

// ── 32. What the numbers did after a decision ───────────────────────────────
const MEASURES = [
  ['sales', 'Sales before tax', true], ['profit', 'Gross profit', true], ['orders', 'Orders'],
  ['stops', 'Delivery stops done'], ['failed', 'Failed stops'], ['leads', 'New leads'], ['quotes', 'Quotes written']
];

async function measure(from, to, missing) {
  const range = [from, to];
  const sales = await attempt(missing, 'sales', () => one(
    `SELECT COALESCE(sum(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)),0)::float AS v, count(*)::int AS k
       FROM orders o WHERE ${SALE('o')} AND (o.created_at ${TZ})::date BETWEEN $1::date AND $2::date`, range));
  const profit = await attempt(missing, 'profit', async () => (await preTaxProfitByRep(from, to)).reduce((a, r) => a + n(r.profit), 0));
  const stops = await attempt(missing, 'delivery stops', () => one(
    `SELECT count(*) FILTER (WHERE status = 'done')::int AS done, count(*) FILTER (WHERE status = 'failed')::int AS failed
       FROM jobs WHERE job_date BETWEEN $1::date AND $2::date`, range));
  const leads = await attempt(missing, 'leads', async () => (await one(`SELECT count(*)::int AS v FROM leads WHERE (created_at ${TZ})::date BETWEEN $1::date AND $2::date`, range)).v);
  const quotes = await attempt(missing, 'quotes', async () => (await one(`SELECT count(*)::int AS v FROM quotes WHERE (created_at ${TZ})::date BETWEEN $1::date AND $2::date`, range)).v);
  return { sales: sales?.v ?? null, orders: sales?.k ?? null, profit, stops: stops?.done ?? null, failed: stops?.failed ?? null, leads, quotes };
}

export async function compareAround(day, window = 30) {
  const missing = [];
  const before = await measure(addDays(day, -window), addDays(day, -1), missing);
  const after = await measure(addDays(day, 1), addDays(day, window), missing);
  const lines = MEASURES.map(([key, label, isMoney]) => {
    const a = before[key]; const b = after[key];
    return { key, label, isMoney: !!isMoney, before: a, after: b, change: a > 0 && b != null ? Math.round(((b - a) / a) * 100) : null };
  }).filter((l) => l.before != null && l.after != null && (l.before !== 0 || l.after !== 0));
  return { lines, missing };
}

const changeLine = (l) => {
  const f = (v) => (l.isMoney ? dollars(Math.round(v)) : String(v));
  return `${l.label}: ${f(l.before)} before, ${f(l.after)} after${l.change == null ? ' (nothing before to compare with)' : ` (${l.change >= 0 ? 'up' : 'down'} ${Math.abs(l.change)}%)`}`;
};

async function decisionRows() {
  const { ensureEliteSchema } = await import('./elite');
  await ensureEliteSchema();
  return all(`SELECT id, decision, expect, (created_at ${TZ})::date::text AS day FROM manager_decisions ORDER BY created_at DESC, id DESC LIMIT 200`);
}

async function decisionReview({ today, input }) {
  const list = await decisionRows();
  if (!list.length) return answer('No decisions are in the log, so there is nothing to review.');
  const ripe = list.filter((d) => daysFrom(d.day, today) > 30);
  const d = input.decision_id ? list.find((x) => x.id === Number(input.decision_id)) : ripe[0];
  if (input.decision_id && !d) return { error: 'There is no decision with that number.' };
  if (!d) return answer(`No decision is 30 days old yet. The oldest was logged on ${list[list.length - 1].day}.`);
  if (daysFrom(d.day, today) <= 30) return answer(`Decision ${d.id} was logged on ${d.day}. I can compare it after ${addDays(d.day, 31)}.`);
  const { lines, missing } = await compareAround(d.day);
  return answer(
    `Decision ${d.id}, ${d.day}: ${d.decision}.${d.expect ? ` You expected: ${d.expect}.` : ''} The 30 days after against the 30 days before.`,
    lines.map(changeLine),
    {
      missing,
      caution: 'This is what happened afterwards, not proof the decision caused it. Season, stock and other changes are mixed in.',
      otherDecisionsToReview: ripe.filter((x) => x.id !== d.id).slice(0, 5).map((x) => ({ id: x.id, decision: x.decision }))
    });
}

// ── Shared company figures ──────────────────────────────────────────────────
// How far back the records go, up to 90 days.
async function historyWindow(today) {
  const first = await one(`SELECT min((o.created_at ${TZ})::date)::text AS d FROM orders o WHERE ${SALE('o')}`);
  const days = first?.d ? Math.min(90, daysFrom(first.d, today)) : 0;
  return { days, from: addDays(today, -days), to: addDays(today, -1), perMonth: days ? 30.4 / days : 0 };
}

async function cashNow(today, missing) {
  const roll = await attempt(null, 'bank', async () => (await import('./bankroll')).bankrollSummary(today));
  if (!roll?.bankKnown) { missing.push('the bank balance'); return null; }
  return n(roll.total);
}

const overdueOwed = (today) => one(
  `SELECT COALESCE(sum(i.total - COALESCE((SELECT sum(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0)),0)::float AS v, count(*)::int AS k
     FROM invoices i WHERE i.status IN ('open','partial') AND i.due_date < $1::date`, [today]);

const unitSales = (from, to) => one(
  `SELECT count(*)::int AS units, COALESCE(sum(oi.price),0)::float AS revenue,
          count(*) FILTER (WHERE COALESCE(oi.cost, p.cost) IS NOT NULL)::int AS costed,
          COALESCE(sum(oi.price) FILTER (WHERE COALESCE(oi.cost, p.cost) IS NOT NULL),0)::float AS costed_revenue,
          COALESCE(sum(COALESCE(oi.cost, p.cost)),0)::float AS cost
     FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN products p ON p.sku = oi.sku
    WHERE ${SALE('o')} AND COALESCE(oi.kind,'unit') = 'unit' AND oi.vendor_id IS NULL
      AND (o.created_at ${TZ})::date BETWEEN $1::date AND $2::date`, [from, to]);

async function delivery(from, to) {
  const { profitReport } = await import('./dispatch-money');
  const r = await profitReport({ from, to, group: 'day' });
  const truckDays = r.buckets.reduce((a, b) => a + n(b.truckDays), 0);
  return { totals: r.totals, truckDays, drivingDays: r.buckets.filter((b) => b.truckDays > 0) };
}

// ── 33. Devil's advocate ────────────────────────────────────────────────────
async function devilsAdvocate({ today, input }) {
  const move = ['truck', 'lot', 'hire'].includes(input.move) ? input.move : null;
  if (!move) return { error: 'Which move: a truck, a big lot, or a hire?' };
  const amount = n(input.amount) > 0 ? n(input.amount) : null;
  const missing = [];
  const against = [];
  const w = await attempt(missing, 'sales history', () => historyWindow(today), { days: 0 });

  const cash = await cashNow(today, missing);
  if (cash != null && amount && amount > cash * 0.5) against.push(`It is ${money(amount)} and the bank holds ${money(cash)}, so it takes ${cash > 0 ? `${Math.round((amount / cash) * 100)}% of the cash` : 'money that is not there'}.`);
  const bills = await attempt(missing, 'supplier bills', () => one('SELECT count(*)::int AS k, COALESCE(sum(total),0)::float AS v FROM purchase_invoices WHERE paid_at IS NULL'));
  if (bills?.k) against.push(`${plural(bills.k, 'supplier bill')} not marked paid, ${money(bills.v)} in total.`);
  const owed = await attempt(missing, 'money owed to us', () => overdueOwed(today));
  if (owed?.v > 0) against.push(`${money(owed.v)} owed to us is past due on ${plural(owed.k, 'invoice')}.`);
  if (w.days >= 14) {
    const pnl = await attempt(missing, 'profit and loss', async () => (await import('./daily-pnl')).dailyPnl({ from: w.from, to: w.to }));
    if (pnl && pnl.totals.net <= 0) against.push(`The last ${w.days} days made ${dollars(pnl.totals.net)} after all recorded costs.`);
    else if (pnl && amount && amount > pnl.totals.net) against.push(`It is more than the ${money(pnl.totals.net)} the last ${w.days} days made after recorded costs.`);
    for (const x of pnl?.warnings || []) if (/no cost|cost list is empty/i.test(x)) missing.push(x);
  } else missing.push('at least two weeks of sales history');

  if (move === 'truck' && w.days) {
    const d = await attempt(missing, 'delivery figures', () => delivery(w.from, w.to));
    if (d) {
      const t = d.totals;
      if (t.profit <= 0) against.push(`Delivery itself made ${dollars(n(t.profit))} over ${w.days} days with the trucks you have.`);
      if (d.truckDays) against.push(`A truck was out on ${d.drivingDays.length} of ${w.days} days, ${plural(d.truckDays, 'truck day')} for ${plural(n(t.jobs), 'stop')} done: ${(n(t.jobs) / d.truckDays).toFixed(1)} stops per truck day.`);
      else missing.push('truck days (no driving shifts with a van recorded)');
      if (t.failed) against.push(`${plural(t.failed, 'stop')} failed in that time; another truck does not fix those.`);
      if (t.unpricedRevenue) missing.push(`${plural(t.unpricedRevenue, 'finished stop')} with no charge set`);
    }
  }
  if (move === 'lot') {
    const stock = await attempt(missing, 'stock', () => one('SELECT count(*)::int AS k, COALESCE(sum(cost),0)::float AS v, count(*) FILTER (WHERE cost IS NULL)::int AS uncosted FROM products WHERE active'));
    const sold = await attempt(missing, 'units sold', () => unitSales(addDays(today, -28), addDays(today, -1)));
    if (stock?.k) against.push(`${plural(stock.k, 'unit')} already on sale, ${money(stock.v)} of cost sitting in them.`);
    if (stock && sold) {
      if (!sold.units) against.push('No units sold in the last 28 days.');
      else against.push(`At ${(sold.units / 4).toFixed(1)} units a week, what is already listed is ${(stock.k / (sold.units / 4)).toFixed(1)} weeks of stock.`);
    }
    if (stock?.uncosted) missing.push(`cost on ${plural(stock.uncosted, 'listed unit')}`);
    missing.push('units bought but not yet listed');
  }
  if (move === 'hire') {
    const hours = await attempt(missing, 'hours', async () => (await import('./hours')).hoursReport({ from: addDays(today, -28), to: addDays(today, -1) }));
    if (hours?.people.length) {
      const light = hours.people.filter((p) => p.hours > 0 && p.hours / 4 < 30);
      if (light.length) against.push(`${plural(light.length, 'person', 'people')} clocked under 30 hours a week over the last four weeks: ${light.slice(0, 4).map((p) => p.person).join(', ')}.`);
      against.push(`Recorded wages were ${money(hours.totals.cost)} for ${Math.round(hours.totals.hours)} hours in those four weeks, before this hire.`);
    } else missing.push('clocked hours');
  }
  const label = { truck: 'buying a truck', lot: 'buying a big lot', hire: 'hiring' }[move];
  return answer(against.length ? `The case against ${label}${amount ? ` for ${money(amount)}` : ''}, from the records.` : `I found nothing in the records that argues against ${label}. That is not a reason to do it.`,
    against, { missing, ...(amount ? {} : { note: 'Give me the price and I will set it against the cash.' }) });
}

// ── 34. Jobs only one person ever does ──────────────────────────────────────
const MIN_TIMES = 5;
const robot = (a) => !a || /^(unknown|system)$|^(manager|voice-manager|sarah)@|\(AI\)/i.test(a);

async function singlePoints({ today }) {
  const since = addDays(today, -90);
  const missing = [];
  const found = [];
  let looked = 0;
  const look = async (label, sql, params = [since]) => {
    const rows = await attempt(missing, label, () => all(sql, params), []);
    const byJob = new Map();
    for (const r of rows) {
      if (robot(r.who)) continue;
      const job = r.job || label;
      if (!byJob.has(job)) byJob.set(job, new Map());
      const m = byJob.get(job);
      const key = String(r.who).trim().toLowerCase();
      m.set(key, { name: r.name || r.who, k: (m.get(key)?.k || 0) + n(r.k) });
    }
    for (const [job, m] of byJob) {
      const total = [...m.values()].reduce((a, x) => a + x.k, 0);
      if (total < MIN_TIMES) continue;
      looked += 1;
      if (m.size === 1) found.push({ job, name: [...m.values()][0].name, times: total });
    }
  };
  await look('raising invoices', `SELECT lower(created_by) AS who, max(created_by_name) AS name, count(*)::int AS k FROM invoices WHERE COALESCE(channel,'manual') <> 'web' AND (created_at ${TZ})::date >= $1::date GROUP BY 1`);
  await look('booking delivery stops', `SELECT lower(created_by) AS who, max(created_by_name) AS name, count(*)::int AS k FROM jobs WHERE (created_at ${TZ})::date >= $1::date GROUP BY 1`);
  await look('moving units in the warehouse', `SELECT lower(COALESCE(moved_by, moved_by_name)) AS who, max(moved_by_name) AS name, count(*)::int AS k FROM unit_moves WHERE (moved_at ${TZ})::date >= $1::date GROUP BY 1`);
  await look('booking parts in and out', `SELECT lower(COALESCE(by, by_name)) AS who, max(by_name) AS name, count(*)::int AS k FROM part_moves WHERE (at ${TZ})::date >= $1::date GROUP BY 1`);
  await look('working leads', `SELECT lower(by_email) AS who, max(by_name) AS name, count(*)::int AS k FROM lead_activities WHERE (occurred_at ${TZ})::date >= $1::date GROUP BY 1`);
  await look('driving', `SELECT 'driving ' || v.name AS job, u.email AS who, max(COALESCE(u.name, u.email)) AS name, count(*)::int AS k
      FROM driver_shifts s JOIN users u ON u.id = s.user_id JOIN vehicles v ON v.id = s.vehicle_id
     WHERE s.driving AND (s.started_at ${TZ})::date >= $1::date GROUP BY 1, 2`);
  await look('office changes', `SELECT replace(replace(action,'.',' '),'_',' ') AS job, lower(actor) AS who, max(actor_name) AS name, count(*)::int AS k
      FROM audit_log WHERE action <> 'invoice.create' AND (at ${TZ})::date >= $1::date GROUP BY 1, 2`);
  found.sort((a, b) => b.times - a.times);
  return answer(
    found.length ? `${plural(found.length, 'job')} ${found.length === 1 ? 'has' : 'have'} only ever been done by one person in the last 90 days.`
      : looked ? 'Every job with enough records was done by more than one person.' : 'There are not enough records to tell.',
    found.map((f) => `${f.job}: only ${f.name} (${f.times} times)`),
    { missing, how: `Jobs recorded at least ${MIN_TIMES} times in 90 days. Work that leaves no record (and anyone who can do it but has not) does not show.` });
}

// ── 35. First week, by role ─────────────────────────────────────────────────
// Taken from the rules the app and the team charter already hold; the owner's own
// playbook section is read live and added on top.
const WEEK = {
  driver: ['delivery_dispatch', [
    'Sign in to the driver app with your mobile number and the six-digit code. Start your shift; say whether you are driving or riding, and give the odometer if driving.',
    'Ride along. Read each stop before leaving the van: window, white glove or threshold, cash to collect, trade-in or haul-away.',
    'Finish screen on every stop: signature, photos, the damage questions. Say whether the old unit is on the van. Money taken is reported; the office confirms it.',
    'Safety: two people and a dolly for fridges, ranges, washers and dryers; strap it; never carry up stairs alone. Gas smell: stop, get out, call the utility.',
    'Run a stop yourself with your lead watching. Late, damaged or unhappy customer: tell dispatch at once.'
  ]],
  sales: ['sales', [
    'Clock in. Learn the four conditions and the returns policy. Never promise a time, price, warranty or discount that is not on record.',
    'Invoices: pick the appliance from stock, do not type it. Record where the customer came from, and who sent them.',
    'Leads: call a new one within five minutes, log every touch, set a next step with a date.',
    'Money: a payment screenshot is not payment. Changed bank details or an urgent transfer request goes to the owner.',
    'Follow-ups and quotes: work My Day, and record why a quote was lost.'
  ]],
  warehouse: ['technical_manager', [
    'Clock in. Walk the layout: rack spots are section-shelf counted from the floor, then lanes, receiving and the staging areas.',
    'Every unit that moves is scanned into its new spot. Print a sticker for anything without one.',
    'Count one spot: report what is missing, never guess where it went.',
    'Parts: book in with a spot and new or used; mark every part you take, against the unit.',
    'Safety: two people and a dolly for heavy units. Damage or injury is reported at once.'
  ]],
  tech: ['technical_manager', [
    'Clock in. Unplug or switch off at the breaker before opening any unit; shut water off before disconnecting lines.',
    'Gas work is for a licensed gas technician; sealed refrigeration only for a certified one; microwave internals only for someone trained to discharge the capacitor.',
    'Never bypass a safety device. A blown thermal fuse means find why it blew.',
    'Record the fault, the model and the parts needed on the unit. Take parts off the shelf and mark them.',
    'Take one unit from assessment to finished with a senior checking it.'
  ]]
};

async function trainer({ input }) {
  const asked = clean(input.role, 40).toLowerCase();
  const role = /driv|deliver/.test(asked) ? 'driver' : /sales|rep/.test(asked) ? 'sales' : /tech|repair/.test(asked) ? 'tech' : /ware|clean|floor|refurb|parts/.test(asked) ? 'warehouse' : null;
  if (!role) return { error: 'Which role: driver, sales, warehouse or tech?' };
  const [dept, days] = WEEK[role];
  const missing = [];
  const book = await attempt(missing, 'your playbook', () => getPlaybook({ dept, fresh: true }), '');
  const lines = String(book || '').split('\n').map((l) => l.replace(/^[\s#*>-]+/, '').trim()).filter((l) => l.length > 12);
  const rows = days.map((d, i) => `Day ${i + 1}: ${d}`);
  rows.push('All week: every problem gets one named person and a time. Raise a risk early.');
  if (lines.length) rows.push(`From your own playbook: ${lines.slice(0, 2).join(' ')}`.slice(0, 400));
  return answer(`First week for a new ${role === 'tech' ? 'technician' : role === 'driver' ? 'driver' : `${role} person`}.`, rows, {
    yourPlaybook: lines.length ? String(book).slice(0, 2500) : null,
    teamRules: TEAM_CHARTER,
    ...(lines.length ? {} : { note: `You have written no ${dept.replace(/_/g, ' ')} playbook yet, so this is only the standard rules built into the system.` }),
    missing
  });
}

// ── 36. Workload ────────────────────────────────────────────────────────────
const HEAVY = { hours: 45, overdue: 3, stops: 30 };

export async function workloadFigures({ today = torontoToday() } = {}) {
  const missing = [];
  const people = new Map();
  const keyOf = (email, name) => String(email || name || '').trim().toLowerCase();
  const byName = new Map();
  const add = (name, email) => {
    const k = keyOf(email, name);
    if (!k) return;
    if (!people.has(k)) people.set(k, { name: name || email, hours: null, tasks: 0, overdue: 0, followUps: 0, leads: 0, stops: 0 });
    if (name) byName.set(String(name).toLowerCase(), k);
  };
  const find = (email, name) => people.get(keyOf(email, name)) || people.get(byName.get(String(name || '').toLowerCase()));
  (await attempt(missing, 'the staff list', () => all('SELECT name, email FROM employees WHERE active'), [])).forEach((r) => add(r.name, r.email));
  (await attempt(missing, 'the driver list', () => all('SELECT name, email FROM users WHERE is_driver'), [])).forEach((r) => add(r.name, r.email));

  const tasks = await attempt(missing, 'tasks', () => openTasks({ today }), []);
  for (const t of tasks) {
    const p = find(t.owner_email, t.owner_name);
    if (p) { p.tasks += 1; if (n(t.days_late) > 0) p.overdue += 1; }
  }
  for (const r of await attempt(missing, 'follow-ups', () => all(
    `SELECT lower(owner_email) AS email, count(*)::int AS k, count(*) FILTER (WHERE due_on < $1::date)::int AS late FROM customer_tasks WHERE done_at IS NULL AND owner_email IS NOT NULL GROUP BY 1`, [today]), [])) {
    const p = find(r.email); if (p) { p.followUps = r.k; p.overdue += r.late; }
  }
  for (const r of await attempt(missing, 'leads', () => all(
    `SELECT lower(owner_email) AS email, count(*)::int AS k FROM leads WHERE owner_email IS NOT NULL AND stage NOT IN ('won','lost') GROUP BY 1`), [])) {
    const p = find(r.email); if (p) p.leads = r.k;
  }
  for (const r of await attempt(missing, 'delivery stops', () => all(
    `SELECT lower(u.email) AS email, count(*)::int AS k FROM jobs j JOIN users u ON u.id = j.driver_id OR u.id = j.driver2_id
      WHERE j.job_date BETWEEN $1::date AND $2::date AND j.status NOT IN ('cancelled','done','failed') GROUP BY 1`, [today, addDays(today, 6)]), [])) {
    const p = find(r.email); if (p) p.stops = r.k;
  }
  const hours = await attempt(missing, 'clocked hours', async () => (await import('./hours')).hoursReport({ from: addDays(today, -7), to: addDays(today, -1) }));
  for (const h of hours?.people || []) {
    add(h.person, h.email);
    const p = find(h.email, h.person); if (p && h.hours > 0) p.hours = Math.round(h.hours);
  }

  const list = [...people.values()].map((p) => {
    const open = p.tasks + p.followUps + p.leads;
    const why = [];
    if (p.hours >= HEAVY.hours) why.push(`${p.hours} hours last week`);
    if (p.overdue >= HEAVY.overdue) why.push(`${p.overdue} things overdue`);
    if (p.stops >= HEAVY.stops) why.push(`${p.stops} stops in the next seven days`);
    const nothing = p.hours == null && !open && !p.stops;
    const room = !why.length && p.hours != null && p.hours < 35 && p.overdue === 0 && open <= 3 && p.stops <= 10;
    return { ...p, open, why, state: why.length ? 'over' : nothing ? 'nothing' : room ? 'room' : 'ok' };
  });
  return { list, missing };
}

const personLine = (p) => [p.hours == null ? 'no hours clocked' : `${p.hours}h`, p.tasks && plural(p.tasks, 'task'), p.followUps && plural(p.followUps, 'follow-up'),
  p.leads && plural(p.leads, 'open lead'), p.stops && plural(p.stops, 'stop'), p.overdue && `${p.overdue} overdue`].filter(Boolean).join(', ');

async function workload({ today }) {
  const { list, missing } = await workloadFigures({ today });
  const over = list.filter((p) => p.state === 'over');
  const room = list.filter((p) => p.state === 'room');
  const nothing = list.filter((p) => p.state === 'nothing');
  return answer(
    !list.length ? 'I have nobody on the staff list.' : `${over.length ? `Overloaded: ${over.map((p) => p.name).join(', ')}.` : 'Nobody is over the line.'}${room.length ? ` Room: ${room.map((p) => p.name).join(', ')}.` : ''}`,
    [...over, ...room, ...list.filter((p) => p.state === 'ok')].map((p) => `${p.name}: ${personLine(p)}`),
    {
      missing,
      ...(nothing.length ? { nothingRecorded: `Nothing recorded for ${nothing.map((p) => p.name).join(', ')}. That is not the same as doing nothing.` } : {}),
      how: `Overloaded means ${HEAVY.hours}+ hours last week, ${HEAVY.overdue}+ overdue items or ${HEAVY.stops}+ stops ahead. Room means under 35 clocked hours, nothing overdue and little open.`
    });
}

// ── 37. Morning huddle ──────────────────────────────────────────────────────
async function huddle({ today }) {
  const missing = [];
  const rows = [];
  const yesterday = addDays(today, -1);
  const y = await measure(yesterday, yesterday, missing);
  if (y.orders != null) rows.push(`Yesterday: ${plural(y.orders, 'order')}, ${money(y.sales)} before tax, ${n(y.stops)} stops done, ${n(y.failed)} failed.`);
  const stops = await attempt(missing, 'today\'s board', () => one(
    `SELECT count(*)::int AS k, count(*) FILTER (WHERE driver_id IS NULL)::int AS nobody FROM jobs WHERE job_date = $1::date AND status <> 'cancelled'`, [today]));
  if (stops) rows.push(`Today: ${plural(stops.k, 'stop')}${stops.nobody ? `, ${stops.nobody} with no driver` : ''}.`);
  const tasks = (await attempt(missing, 'tasks', () => openTasks({ today }), [])).filter((t) => n(t.days_late) > 0);
  if (tasks.length) rows.push(`Overdue tasks: ${tasks.slice(0, 3).map((t) => `${t.owner_name}, ${t.title}`).join('; ')}${tasks.length > 3 ? `; ${tasks.length - 3} more` : ''}.`);
  const late = (await attempt(missing, 'promises', () => openPromises({ today }), [])).filter((p) => p.days_late >= 0);
  if (late.length) rows.push(`Promises due or overdue: ${late.slice(0, 3).map((p) => `${p.who} to ${p.what}`).join('; ')}${late.length > 3 ? `; ${late.length - 3} more` : ''}.`);
  const owed = await attempt(missing, 'money owed to us', () => overdueOwed(today));
  if (owed?.k) rows.push(`Collect: ${money(owed.v)} past due on ${plural(owed.k, 'invoice')}.`);
  const leads = await attempt(missing, 'leads', async () => (await one(`SELECT count(*)::int AS k FROM leads WHERE first_touch_at IS NULL AND stage = 'new' AND created_at > now() - interval '7 days'`)).k);
  if (leads) rows.push(`${plural(leads, 'new lead')} from the last week not contacted yet.`);
  rows.push('Finish: each person says the one thing they will do today. Tell me and I will write them down as tasks.');
  return answer('Five-minute huddle.', rows, { missing, after: 'Use company_record huddle_actions for what was agreed.' });
}

async function huddleActions(input, ctx) {
  const items = (Array.isArray(input.actions) ? input.actions : []).slice(0, 10)
    .map((a) => ({ who: clean(a?.who, 80), title: clean(a?.title), due: isDay(a?.due_on) ? a.due_on : torontoToday(ctx.now) }))
    .filter((a) => a.who && a.title);
  if (!items.length) return { error: 'Who is doing what? I need a name and the action for each.' };
  await ensureTaskSchema();
  const done = []; const not = [];
  for (const a of items) {
    const dup = await one(`SELECT id FROM manager_tasks WHERE status = 'open' AND lower(title) = lower($1) AND lower(owner_name) LIKE '%' || lower($2) || '%'`, [a.title, a.who]);
    if (dup) { not.push(`${a.who}: already task ${dup.id}`); continue; }
    const r = await assignTask({ who: a.who, title: a.title, dueOn: a.due, ...(ctx.send ? { send: ctx.send } : {}) });
    if (r.error) not.push(`${a.who}: ${r.error}`);
    else done.push(`task ${r.id} ${r.person}: ${a.title}${r.texted ? '' : ' (not texted)'}`);
  }
  if (!done.length) return { error: `Nothing was written down. ${not.join(' ')}` };
  return { ok: true, said: `written down: ${done.join('; ')}${not.length ? `. Not done: ${not.join(' ')}` : ''}`, done, notDone: not };
}

// ── 38. What if ─────────────────────────────────────────────────────────────
async function whatIf({ today, input }) {
  const scenario = ['second_truck', 'raise_prices', 'hire_tech'].includes(input.scenario) ? input.scenario : null;
  if (!scenario) return { error: 'Which one: a second truck, raising prices, or hiring a tech?' };
  const missing = [];
  const w = await historyWindow(today);
  if (w.days < 14) return answer('There is less than two weeks of sales history, so I will not model it.', [], { missing: ['sales history'] });
  const pnl = await attempt(missing, 'profit and loss', async () => (await import('./daily-pnl')).dailyPnl({ from: w.from, to: w.to }));
  const netMonth = pnl ? pnl.totals.net * w.perMonth : null;
  const baseline = netMonth == null ? [] : [`Today: about ${dollars(Math.round(netMonth))} a month after recorded costs.`];
  const assumptions = [`Based on the last ${w.days} days, scaled to a month of 30.4 days. Season is ignored.`];
  const units = await attempt(missing, 'units sold', () => unitSales(w.from, w.to));
  const rows = [...baseline];
  let headline;

  if (scenario === 'raise_prices') {
    const pct = n(input.percent) || 5;
    if (!units?.units) return answer('No unit sales are on record for that period, so I cannot model a price change.', [], { missing });
    const revMonth = units.revenue * w.perMonth;
    const extra = revMonth * (pct / 100);
    const margin = units.costed_revenue > 0 ? (units.costed_revenue - units.cost) / units.costed_revenue : null;
    headline = `${pct > 0 ? 'Raising' : 'Cutting'} prices ${Math.abs(pct)}% is about ${dollars(Math.round(extra))} a month if you sell the same number of units.`;
    rows.push(`Unit sales now: ${money(Math.round(revMonth))} a month, ${(units.units * w.perMonth).toFixed(0)} units.`);
    if (margin != null && margin + pct / 100 > 0 && pct > 0) rows.push(`You could sell ${Math.round((pct / 100 / (margin + pct / 100)) * 100)}% fewer units and make the same gross profit (margin now ${Math.round(margin * 100)}%).`);
    else if (margin == null) missing.push('unit costs');
    assumptions.push('Same number of units sold. I do not know how buyers will react.', 'Unit prices only; delivery and services unchanged.');
    if (units.costed < units.units) missing.push(`cost on ${units.units - units.costed} of ${units.units} units sold`);
  }

  if (scenario === 'second_truck') {
    const d = await attempt(missing, 'delivery figures', () => delivery(w.from, w.to));
    const given = n(input.daily_cost) > 0 ? n(input.daily_cost) : null;
    const t = d?.totals;
    const recorded = d?.truckDays ? (n(t.truck) + n(t.gas) + n(t.labour) + n(t.driverPay)) / d.truckDays : null;
    const perDay = given || recorded;
    if (!perDay) return answer('I have no recorded truck days to cost a second truck from. Tell me what it would cost per day.', rows, { missing: [...missing, 'truck days and truck costs'] });
    const days = n(input.days_per_month) > 0 ? Math.min(31, n(input.days_per_month)) : Math.min(26, Math.max(1, Math.round(d.drivingDays.length * w.perMonth)));
    const perStop = t?.jobs ? n(t.revenue) / n(t.jobs) : null;
    const month = perDay * days;
    headline = `A second truck would cost about ${money(Math.round(month))} a month.`;
    rows.push(`${money(Math.round(perDay))} a day${given ? ' (your figure)' : ', what a truck day costs now: driver, truck and fuel'}, ${days} days a month.`);
    if (perStop) rows.push(`A stop brings in ${money(Math.round(perStop))} on average, so it needs ${(perDay / perStop).toFixed(1)} EXTRA stops each day it runs to break even.`);
    else missing.push('delivery income per stop');
    if (d.truckDays) rows.push(`The trucks now average ${(n(t.jobs) / d.truckDays).toFixed(1)} stops per truck day.`);
    assumptions.push(`${given ? 'Your daily cost' : 'The second truck costs the same per day as now'}, and runs ${days} days a month.`, 'Nothing for buying it, insurance or repairs unless that is in your daily figure.', 'Extra stops have to be work you are not doing today; I have no record of work turned away.');
    if (t?.unpricedRevenue) missing.push(`${plural(t.unpricedRevenue, 'finished stop')} with no charge set`);
  }

  if (scenario === 'hire_tech') {
    let rate = n(input.hourly_rate) > 0 ? n(input.hourly_rate) : null;
    let basis = 'your figure';
    if (!rate) {
      const r = await attempt(missing, 'pay rates', () => one(
        `SELECT avg(hourly_rate) FILTER (WHERE role_label ILIKE '%tech%')::float AS tech, avg(hourly_rate)::float AS anyone FROM employees WHERE active AND hourly_rate > 0`));
      rate = r?.tech || r?.anyone || null;
      basis = r?.tech ? 'the average of your technicians' : 'the average of all staff rates';
    }
    if (!rate) return answer('No pay rate is on record. Tell me the hourly rate.', rows, { missing: [...missing, 'pay rates'] });
    const hours = n(input.hours_per_week) > 0 ? n(input.hours_per_week) : 40;
    const month = rate * hours * 52 / 12;
    const perUnit = units?.costed ? (units.costed_revenue - units.cost) / units.costed : null;
    headline = `One more technician is about ${money(Math.round(month))} a month in wages.`;
    rows.push(`${money(rate)} an hour (${basis}), ${hours} hours a week.`);
    if (perUnit > 0) rows.push(`A unit sold makes ${money(Math.round(perUnit))} gross, so they must get ${Math.ceil(month / perUnit)} EXTRA units a month finished AND sold to pay for themselves.`);
    else missing.push('gross profit per unit');
    if (units?.units) rows.push(`You sell about ${(units.units * w.perMonth).toFixed(0)} units a month now.`);
    assumptions.push('Wages only: no payroll taxes, vacation pay, benefits or tools.', 'Assumes buyers exist for the extra units and repair is what is holding them back. Check the floor first.');
  }
  for (const x of pnl?.warnings || []) if (/no cost|cost list is empty/i.test(x)) missing.push(x);
  return answer(headline, rows, { assumptions, missing });
}

// ── 39. What he usually decides ─────────────────────────────────────────────
const habit = (yes, no) => {
  const k = yes + no;
  if (k < 3) return null;
  if (yes / k >= 0.7) return 'approve';
  if (no / k >= 0.7) return 'reject';
  return 'mixed';
};
const habitWords = (h, yes, no) => (h === null ? `Only ${plural(yes + no, 'similar case')} on record, too few to call a habit.`
  : h === 'mixed' ? `No clear habit: ${yes} yes, ${no} no.`
    : `You usually ${h} these: ${yes} yes, ${no} no.`);
const PROPOSE = 'This only describes past answers. I decide nothing and do nothing from it.';

async function yourCalls({ input }) {
  const kind = ['invoice', 'marketing', 'action'].includes(input.kind) ? input.kind : 'invoice';
  if (kind === 'invoice') {
    const past = await all(
      `SELECT status, customer, total::float AS total, requested_name, reason, decision_note, (decided_at ${TZ})::date::text AS day
         FROM invoice_approval_requests WHERE status IN ('approved','rejected') ORDER BY decided_at DESC LIMIT 500`);
    if (!past.length) return answer('No invoice approval has ever been answered, so I have nothing to go on.', [], { note: PROPOSE });
    const who = clean(input.who, 60).toLowerCase();
    const amount = n(input.amount);
    const tests = [];
    if (who) tests.push(['from the same rep', (r) => String(r.requested_name || '').toLowerCase().includes(who)]);
    if (amount > 0) tests.push(['of a similar size', (r) => r.total >= amount * 0.7 && r.total <= amount * 1.3]);
    const similar = past.filter((r) => tests.every(([, f]) => f(r)));
    const yes = similar.filter((r) => r.status === 'approved').length;
    const h = habit(yes, similar.length - yes);
    return answer(
      `${habitWords(h, yes, similar.length - yes)}${tests.length ? ` Compared with requests ${tests.map(([l]) => l).join(' and ')}.` : ' That is across all requests.'}`,
      similar.slice(0, MAX_ROWS).map((r) => `${r.day} ${r.status}: ${r.requested_name || 'a rep'}, ${money(r.total || 0)}${r.decision_note ? `, you said: ${r.decision_note}` : ''}`),
      { suggestion: h === 'approve' || h === 'reject' ? h : null, note: PROPOSE });
  }
  if (kind === 'marketing') {
    const channel = clean(input.who, 40).toLowerCase();
    const past = await all(
      `SELECT status, title, channel, note FROM marketing_posts WHERE decided_at IS NOT NULL AND ($1 = '' OR lower(channel) LIKE '%' || $1 || '%' OR lower(brand) LIKE '%' || $1 || '%')
        ORDER BY decided_at DESC LIMIT 200`, [channel]);
    const yes = past.filter((r) => ['approved', 'published'].includes(r.status)).length;
    const h = habit(yes, past.length - yes);
    return answer(habitWords(h, yes, past.length - yes),
      past.filter((r) => r.note).map((r) => `${r.status}: ${r.title}, ${r.note}`),
      { suggestion: h === 'approve' || h === 'reject' ? h : null, note: `Changes asked for count as not yet a yes. ${PROPOSE}` });
  }
  const tool = clean(input.who, 60).toLowerCase().replace(/\s+/g, '_');
  if (!tool) return { error: 'Which kind of action? Name the tool, for example set list price.' };
  const done = await all(`SELECT summary, (at ${TZ})::date::text AS day FROM manager_actions WHERE kind = $1 AND via = 'voice' ORDER BY id DESC LIMIT 100`, [tool]);
  const open = (await one(`SELECT count(*)::int AS k FROM manager_calls WHERE pending->>'tool' = $1 AND trigger <> 'rehearsal'`, [tool])).k;
  return answer(
    done.length || open ? `On calls: ${done.length} done after a yes, ${open} proposed and never confirmed.` : 'I have no record of that being asked on a call.',
    done.slice(0, MAX_ROWS).map((d) => `${d.day}: ${d.summary}`),
    { suggestion: null, note: `A spoken no is not recorded, and an unanswered question may just be a hang-up, so I will not call this a habit. ${PROPOSE}` });
}

// ── 40. What the Manager did this month ─────────────────────────────────────
export async function earnsKeepFigures({ month, today = torontoToday() } = {}) {
  const ym = /^\d{4}-(0[1-9]|1[0-2])$/.test(month || '') ? month : today.slice(0, 7);
  const from = `${ym}-01`;
  const to = addDays(from, 32).slice(0, 7) + '-01';
  const range = [from, to];
  const IN = (col) => `(${col} ${TZ})::date >= $1::date AND (${col} ${TZ})::date < $2::date`;
  const missing = [];
  const get = (label, sql) => attempt(missing, label, () => all(sql, range), []);
  const sends = await get('automatic messages', `SELECT job, count(*)::int AS k FROM manager_auto_sends WHERE status = 'sent' AND ${IN('at')} GROUP BY 1`);
  const { JOBS = {} } = await attempt(missing, 'the job list', () => import('./manager-auto-rules'), {});
  const toCustomer = sends.filter((s) => JOBS[s.job]?.audience === 'customer').reduce((a, s) => a + s.k, 0);
  const internal = sends.reduce((a, s) => a + s.k, 0) - toCustomer;
  const actions = await get('actions taken', `SELECT via, kind, count(*)::int AS k FROM manager_actions WHERE ${IN('at')} GROUP BY 1, 2`);
  const set = await get('tasks set', `SELECT count(*)::int AS k FROM manager_tasks WHERE ${IN('created_at')}`);
  const closed = await get('tasks closed', `SELECT count(*)::int AS k FROM manager_tasks WHERE status = 'done' AND ${IN('done_at')}`);
  const paid = await get('payments marked', `SELECT status, count(*)::int AS k, COALESCE(sum(amount_cents),0)::float / 100 AS v FROM manager_payments WHERE status IN ('paid','paid_by_owner') AND ${IN('COALESCE(resolved_at, created_at)')} GROUP BY 1`);
  const texts = await get('staff texts', `SELECT count(*)::int AS k FROM staff_texts WHERE status = 'sent' AND sent_by LIKE '%(AI)%' AND ${IN('at')}`);
  const calls = await get('calls', `SELECT count(*)::int AS k, count(answered_at)::int AS answered FROM manager_calls WHERE trigger <> 'rehearsal' AND ${IN('started_at')}`);
  const sum = (via) => actions.filter((a) => a.via === via).reduce((x, a) => x + a.k, 0);
  const self = paid.find((p) => p.status === 'paid');
  const owner = paid.find((p) => p.status === 'paid_by_owner');
  return {
    month: ym, partial: ym === today.slice(0, 7), missing, toCustomer, internal,
    actionsAuto: sum('auto'), actionsVoice: sum('voice'),
    topKinds: actions.sort((a, b) => b.k - a.k).slice(0, 5).map((a) => `${a.kind.replace(/_/g, ' ')} ${a.k}`),
    tasksSet: set[0]?.k ?? 0, tasksClosed: closed[0]?.k ?? 0,
    paidSelf: self?.k || 0, paidSelfTotal: self?.v || 0, paidOnYourWord: owner?.k || 0,
    staffTexts: texts[0]?.k ?? 0, calls: calls[0]?.k ?? 0, answered: calls[0]?.answered ?? 0
  };
}

async function earnsKeep({ today, input }) {
  const f = await earnsKeepFigures({ month: input.month, today });
  const rows = [
    f.internal && `${plural(f.internal, 'alert or check')} sent to you and the office.`,
    f.toCustomer && `${plural(f.toCustomer, 'automatic message')} to customers.`,
    f.actionsAuto && `${plural(f.actionsAuto, 'thing')} done on my own.`,
    f.actionsVoice && `${plural(f.actionsVoice, 'thing')} done because you said so.`,
    (f.tasksSet || f.tasksClosed) && `${plural(f.tasksSet, 'task')} set, ${f.tasksClosed} marked done by the people who had them.`,
    (f.paidSelf || f.paidOnYourWord) && `${plural(f.paidSelf, 'e-transfer')} marked paid by me (${money(f.paidSelfTotal)}), ${f.paidOnYourWord} on your word.`,
    f.staffTexts && `${plural(f.staffTexts, 'text')} to staff.`,
    f.calls && `${plural(f.calls, 'call')}, ${f.answered} answered.`
  ].filter(Boolean);
  return answer(rows.length ? `What I did in ${f.month}${f.partial ? ' so far' : ''}.` : `I have nothing recorded for ${f.month}.`, rows, {
    mostCommon: f.topKinds, missing: f.missing,
    note: 'These are counts of actions. The records cannot show money saved or earned because of them, so I am not claiming any. The lines can overlap.'
  });
}

// ── The two tools ───────────────────────────────────────────────────────────
const REPORTS = {
  promises: promisesReport, decision_review: decisionReview, devils_advocate: devilsAdvocate, single_points: singlePoints,
  trainer, workload, huddle, what_if_business: whatIf, your_calls: yourCalls, earns_keep: earnsKeep
};

const str = (description) => ({ type: 'string', description });
const numb = (description) => ({ type: 'number', description });
const pick = (values, description) => ({ type: 'string', enum: values, description });

export const TOOLS_CO = [
  {
    name: 'company_insight',
    description: 'Read only. promises; decision_review; devils_advocate (case against a truck, lot or hire); single_points; trainer; workload; huddle; what_if_business; your_calls (what he usually decides); earns_keep. Say headline, then rows.',
    input_schema: {
      type: 'object',
      properties: {
        report: pick(Object.keys(REPORTS), 'Which one.'),
        decision_id: numb('decision_review: which decision. Default the latest one over 30 days old.'),
        move: pick(['truck', 'lot', 'hire'], 'devils_advocate.'),
        amount: numb('devils_advocate: price of the move. your_calls: size of the sale.'),
        role: str('trainer: driver, sales, warehouse or tech.'),
        scenario: pick(['second_truck', 'raise_prices', 'hire_tech'], 'what_if_business.'),
        percent: numb('raise_prices. Default 5.'),
        daily_cost: numb('second_truck, if he gives one.'),
        days_per_month: numb('second_truck, if he gives it.'),
        hourly_rate: numb('hire_tech, if he gives one.'),
        hours_per_week: numb('hire_tech. Default 40.'),
        kind: pick(['invoice', 'marketing', 'action'], 'your_calls. Default invoice.'),
        who: str('your_calls: the rep, the marketing channel, or the tool name.'),
        month: str('earns_keep: YYYY-MM. Default this month.')
      },
      required: ['report']
    }
  },
  {
    name: 'company_record',
    description: 'Write down what was said: add_promise ("X will do Y by day"), close_promise, or huddle_actions (agreed actions become staff tasks; staff are texted). Runs after his yes.',
    input_schema: {
      type: 'object',
      properties: {
        action: pick(['add_promise', 'close_promise', 'huddle_actions'], 'What to write down.'),
        who: str('add_promise: who promised.'),
        what: str('add_promise: what they will do.'),
        due_on: str('add_promise: YYYY-MM-DD.'),
        promise_id: numb('close_promise.'),
        status: pick(['kept', 'broken', 'dropped'], 'close_promise.'),
        note: str('close_promise.'),
        actions: {
          type: 'array', description: 'huddle_actions.',
          items: { type: 'object', properties: { who: str('Staff name.'), title: str('The action.'), due_on: str('YYYY-MM-DD. Default today.') }, required: ['who', 'title'] }
        }
      },
      required: ['action']
    }
  }
];
export const NAMES_CO = new Set(TOOLS_CO.map((t) => t.name));
export const GATED_CO = new Set(['company_record']);

export async function readBackCO(name, input = {}) {
  if (name !== 'company_record') return name;
  if (input.action === 'add_promise') return `write down that ${clean(input.who, 80) || 'somebody'} will ${clean(input.what, 250).replace(/^(will|to)\s+/i, '') || 'do something'} by ${input.due_on || 'a day you have not given'}`;
  if (input.action === 'close_promise') {
    const p = await openPromises().then((l) => l.find((x) => x.id === Number(input.promise_id))).catch(() => null);
    return `mark ${p ? `the promise from ${p.who} to ${p.what}` : `promise ${input.promise_id}`} as ${input.status || 'kept'}`;
  }
  const list = (Array.isArray(input.actions) ? input.actions : []).slice(0, 10).map((a) => `${clean(a?.who, 80)}: ${clean(a?.title)}`);
  return `make ${plural(list.length, 'task')} from the huddle and text the people, ${list.join('; ')}`;
}

export async function runToolCO(name, input = {}, ctx = {}, said = async () => {}) {
  if (!NAMES_CO.has(name)) return { error: 'Unknown tool.' };
  if (!hasDb()) return { error: 'I cannot reach the records right now.' };
  const today = torontoToday(ctx.now || new Date());
  try {
    if (name === 'company_insight') {
      const report = Object.hasOwn(REPORTS, input.report) ? REPORTS[input.report] : null;
      return report ? await report({ today, input }) : { error: 'Which report do you want?' };
    }
    if (!['add_promise', 'close_promise', 'huddle_actions'].includes(input.action)) return { error: 'What should I write down?' };
    if (ctx.dry) return { ok: true, said: `would ${await readBackCO(name, input)}` };
    const by = ctx.caller || 'Owner';
    const r = input.action === 'add_promise' ? await addPromise(input, { today, by })
      : input.action === 'close_promise' ? await closePromise(input)
        : await huddleActions(input, ctx);
    if (r.ok) await said(ctx.callId, ctx.dept, input.action, r.said, {});
    return r;
  } catch (e) {
    console.error(`${name} failed`, e?.message || e);
    return { error: 'I could not work that out from the records.' };
  }
}

// ── Automatic jobs (same shape as lib/manager-auto-floor.js) ────────────────
export const JOBS_CO = {
  promise_overdue: { label: 'Promises that are overdue', audience: 'office', defaultOn: true, hours: [9, 13], cap: 1 },
  promise_nudge: { label: 'Text a staff member the day after their promise was due', audience: 'staff', defaultOn: false, hours: [10, 17], cap: 10 },
  decision_slid: { label: 'A decision that was followed by a drop of a fifth or more', audience: 'owner', defaultOn: true, hours: [9, 13], cap: 1, weekday: 'Mon' },
  overload_check: { label: 'Monday: somebody is overloaded', audience: 'owner', defaultOn: false, hours: [8, 12], cap: 1, weekday: 'Mon' }
};

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mark = (key) => createHash('sha1').update(String(key)).digest('base64url').slice(0, 10);

// Each problem is reported once: the ref lists the problems in the message.
async function email(job, problems, { subject, intro }) {
  if (!problems.length) return [];
  let done = new Set();
  try {
    done = new Set((await all('SELECT ref FROM manager_auto_sends WHERE job = $1', [job])).flatMap((r) => String(r.ref).split('.')));
  } catch (e) {
    if (!/does not exist/i.test(e?.message || '')) throw e;
  }
  const take = problems.filter((p) => !done.has(mark(p.key))).slice(0, 100);
  if (!take.length) return [];
  const title = subject(take.length);
  return [{
    ref: take.map((p) => mark(p.key)).join('.'), channel: 'email', to: SERVICE_EMAIL, subject: title, label: title,
    body: take.map((p) => p.line).join('\n'),
    html: `<p>${esc(intro)}</p><ul>${take.map((p) => `<li>${esc(p.line)}</li>`).join('')}</ul>`
  }];
}

async function promiseOverdue({ now = new Date() } = {}) {
  const late = (await openPromises({ today: torontoToday(now) })).filter((p) => p.days_late > 0);
  return email('promise_overdue', late.map((p) => ({ key: `${p.id}:${p.due_on}`, line: promiseLine(p) })), {
    subject: (k) => `${plural(k, 'promise')} overdue`, intro: 'Chase these, then tell me whether each was kept.'
  });
}

async function promiseNudge({ now = new Date() } = {}) {
  const late = (await openPromises({ today: torontoToday(now) })).filter((p) => p.days_late > 0 && p.days_late <= 7 && p.who_email);
  const out = [];
  for (const p of late) {
    // Staff only: the number comes from the staff records and nowhere else.
    const person = await staffByEmail(p.who_email);
    if (!person?.phoneKey) continue;
    out.push({
      ref: `${p.id}:${p.due_on}`, channel: 'sms', to: person.phone, label: `${p.who}: ${p.what}`,
      body: `${String(p.who).split(' ')[0]}, you were down to ${p.what} by ${p.due_on}. Is it done? Tell the office where it stands.`
    });
  }
  return out;
}

async function decisionSlid({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const due = (await decisionRows()).filter((d) => { const age = daysFrom(d.day, today); return age > 30 && age <= 45; });
  const problems = [];
  for (const d of due.slice(0, 10)) {
    const { lines } = await compareAround(d.day);
    const down = lines.filter((l) => ['sales', 'profit'].includes(l.key) && l.change != null && l.change <= -20);
    if (down.length) problems.push({ key: `d${d.id}`, line: `Decision ${d.id} (${d.day}): ${d.decision}. ${down.map(changeLine).join('. ')}.` });
  }
  return email('decision_slid', problems, {
    subject: (k) => `${plural(k, 'decision')} to look at again`,
    intro: 'The numbers fell in the 30 days after. That is not proof the decision caused it.'
  });
}

async function overloadCheck({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const { list } = await workloadFigures({ today });
  return email('overload_check', list.filter((p) => p.state === 'over').map((p) => ({ key: `${p.name}:${today}`, line: `${p.name}: ${p.why.join(', ')}` })), {
    subject: (k) => `${plural(k, 'person', 'people')} overloaded`, intro: 'Move some of this to somebody with room.'
  });
}

export const PLANS_CO = {
  promise_overdue: promiseOverdue,
  promise_nudge: promiseNudge,
  decision_slid: decisionSlid,
  overload_check: overloadCheck
};
