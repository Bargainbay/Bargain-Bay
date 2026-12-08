// The Manager looking AHEAD: tomorrow's likely trouble, the next two weeks of sales, holidays,
// delivery room, leaning too hard on one supplier or client, the road to the dividend target,
// trends nobody asked about, and the factors behind a big decision.
//
// `ahead_insight` only reads. `ahead_record` writes one number (how many stops a day he says the
// trucks can do) and runs after a yes. Nothing here messages a customer or moves money.
//
// Every forecast says what it is built on and how much of it there is. Too little data is an
// answer, not a number. A source that cannot be read is named in `notRead`, never shown as zero.
//
// manager-auto-rules is meant to import JOBS_AH, so anything that could import back is loaded
// inside the function that needs it.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { torontoToday, money as dollars, SERVICE_EMAIL, dispatchDesk, supplierKey, LEDGER_START_DEFAULT } from './constants';
import { getSetting, setSetting } from './settings';
import { SALE } from './analytics';
import { DRAW_PER_WEEK_BOTH, PROFIT3_PER_WEEK, CORPORATE_TAX, LOAN_PER_WEEK, lastDayOf, shiftMonth, salesTarget } from './monthly-pnl-math';
import { SITE_URL } from './site';

const TZ = `AT TIME ZONE 'America/Toronto'`;
const MAX_ROWS = 8;
const CAPACITY_KEY = 'manager_ahead_capacity';
const PRETAX = '(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0))';
const DONE = `j.status IN ('done','failed') AND j.type <> 'return_to_base'`;
const OPEN = `j.status NOT IN ('done','failed','cancelled') AND j.type <> 'return_to_base'`;

const n = (v) => Number(v) || 0;
const money = (v) => (n(v) < 0 ? `minus ${dollars(-Math.round(n(v)))}` : dollars(Math.round(n(v))));
const clean = (v, max = 200) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const addDays = (iso, d) => new Date(Date.parse(`${iso}T12:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);
const daysFrom = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400_000);
const dow = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayName = (iso) => DAYS[dow(iso)];
const monday = (iso) => addDays(iso, -((dow(iso) + 6) % 7));
const plural = (k, w, many) => `${k} ${k === 1 ? w : (many || `${w}s`)}`;
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const todayOf = (ctx) => torontoToday(ctx?.now || new Date());
const why = (e) => String(e?.message || e).slice(0, 150);
const sum = (list, f = (x) => x) => list.reduce((a, r) => a + n(f(r)), 0);
const percentile = (list, p) => {
  if (!list.length) return 0;
  const s = [...list].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
};
const answer = (headline, rows = [], extra = {}) => {
  const more = rows.length - MAX_ROWS;
  return { headline, rows: rows.slice(0, MAX_ROWS), ...(more > 0 ? { moreRows: more } : {}), ...extra };
};
async function attempt(notRead, label, fn, fallback = null) {
  try { return await fn(); } catch (e) {
    console.error(`manager-more-ahead: ${label}`, e?.message || e);
    if (!notRead.includes(label)) notRead.push(label);
    return fallback;
  }
}
const all = async (sql, p) => (await query(sql, p)).rows;
const one = async (sql, p) => (await query(sql, p)).rows[0];

/** Where the sales records really begin: the first sale, never before the books start. */
async function salesStart() {
  const first = (await one(`SELECT min((o.created_at ${TZ})::date)::text AS d FROM orders o WHERE ${SALE('o')}`))?.d;
  if (!first) return null;
  const floor = String(await getSetting('ledger_start', LEDGER_START_DEFAULT) || LEDGER_START_DEFAULT);
  return first > floor ? first : floor;
}

/** Pre-tax sales for every day in [from, to], quiet days included as zero. */
async function salesDays(from, to) {
  const rows = await all(
    `SELECT (o.created_at ${TZ})::date::text AS day, SUM(${PRETAX})::float AS v, count(*)::int AS k
       FROM orders o WHERE ${SALE('o')} AND (o.created_at ${TZ})::date BETWEEN $1::date AND $2::date GROUP BY 1`, [from, to]);
  const m = new Map(rows.map((r) => [r.day, r]));
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push({ day: d, v: n(m.get(d)?.v), k: n(m.get(d)?.k) });
  return out;
}

// ── 11. Tomorrow's likely trouble ───────────────────────────────────────────
// The board's own check (no driver, no window, money to collect) already exists in the evening
// job; `predicted` is what the board cannot show: history and things recorded elsewhere.
async function predictions(today) {
  const day = addDays(today, 1);
  const notRead = [];
  const predicted = [];

  await attempt(notRead, 'how full each run is', async () => {
    const past = await all(
      `SELECT j.driver_id AS id, j.job_date::text AS d, count(*)::int AS k FROM jobs j
        WHERE ${DONE} AND j.driver_id IS NOT NULL AND j.job_date BETWEEN $1::date AND $2::date GROUP BY 1, 2`, [addDays(today, -56), addDays(today, -1)]);
    const next = await all(
      `SELECT j.driver_id AS id, COALESCE(u.name, u.email) AS name, count(*)::int AS k FROM jobs j JOIN users u ON u.id = j.driver_id
        WHERE ${OPEN} AND j.job_date = $1::date GROUP BY 1, 2`, [day]);
    for (const r of next) {
      const mine = past.filter((p) => p.id === r.id).map((p) => p.k);
      if (mine.length < 5) continue;
      const busy = percentile(mine, 0.8);
      if (r.k > busy) predicted.push({ key: `load:${r.id}`, text: `${r.name} has ${r.k} stops; a busy day for them has been ${busy} (from ${mine.length} days). Likely to run late.` });
    }
  });

  await attempt(notRead, 'customers who failed before', async () => {
    const rows = await all(
      `SELECT j.job_number, j.customer_name, count(p.id)::int AS k, max(p.job_date)::text AS last
         FROM jobs j JOIN jobs p ON p.id <> j.id AND p.status = 'failed' AND p.job_date < $1::date
          AND length(regexp_replace(COALESCE(j.phone,''), '\\D', '', 'g')) >= 10
          AND right(regexp_replace(COALESCE(p.phone,''), '\\D', '', 'g'), 10) = right(regexp_replace(COALESCE(j.phone,''), '\\D', '', 'g'), 10)
        WHERE ${OPEN} AND j.job_date = $1::date GROUP BY 1, 2`, [day]);
    for (const r of rows) predicted.push({ key: `fail:${r.job_number}`, text: `${r.job_number} ${r.customer_name || ''}: ${plural(r.k, 'visit')} to this number failed before (last ${r.last}). Ring them tonight.` });
  });

  await attempt(notRead, 'sick calls', async () => {
    for (const r of await all('SELECT who FROM manager_absences WHERE day = $1::date', [day])) {
      predicted.push({ key: `off:${r.who}`, text: `${r.who} is recorded as off tomorrow.` });
    }
  });
  await attempt(notRead, 'truck defects', async () => {
    for (const r of await all('SELECT id, vehicle, defects FROM manager_truck_checks WHERE fixed_at IS NULL AND cardinality(defects) > 0 ORDER BY day DESC LIMIT 5')) {
      predicted.push({ key: `truck:${r.id}`, text: `${r.vehicle} still has an open defect: ${r.defects.join(', ')}.` });
    }
  });
  await attempt(notRead, 'promises due', async () => {
    for (const r of await all(`SELECT id, who, what FROM manager_promises WHERE status = 'open' AND due_on = $1::date`, [day])) {
      predicted.push({ key: `promise:${r.id}`, text: `${r.who} is due to ${r.what} tomorrow.` });
    }
  });
  await attempt(notRead, 'supplier bills falling due', async () => {
    const rows = await all(
      `SELECT p.id, COALESCE(s.name, p.vendor) AS vendor, p.invoice_number AS num, p.total::float AS total
         FROM purchase_invoices p JOIN suppliers s ON s.id = p.supplier_id
        WHERE p.paid_at IS NULL AND s.terms_days IS NOT NULL AND p.invoice_date + s.terms_days = $1::date`, [day]);
    for (const r of rows) predicted.push({ key: `bill:${r.id}`, text: `${r.vendor} ${r.num || ''} for ${money(r.total)} falls due tomorrow.` });
  });
  await attempt(notRead, 'follow-ups', async () => {
    const r = await one(`SELECT count(*) FILTER (WHERE due_on = $1::date)::int AS due, count(*) FILTER (WHERE due_on < $1::date)::int AS late FROM customer_tasks WHERE done_at IS NULL`, [day]);
    if (r.late >= 5) predicted.push({ key: `follow:${day}`, text: `${plural(r.late, 'follow-up')} already overdue and ${r.due} more due tomorrow.` });
  });
  return { day, predicted, notRead };
}

async function tomorrowReport(input, ctx) {
  const today = todayOf(ctx);
  const p = await predictions(today);
  const board = await attempt(p.notRead, 'the board for tomorrow', async () => (await import('./manager-auto-plans')).tomorrowProblems({ now: ctx.now || new Date() }));
  const doors = await attempt(p.notRead, 'doors and stairs', async () => {
    const r = await (await import('./manager-brain-ops')).runToolOPSQ('ops_insight', { report: 'door_check', days: 1 }, ctx);
    if (r.error) throw new Error(r.error);
    return r;
  });
  const rows = [
    ...p.predicted.map((x) => x.text),
    ...(board?.problems || []),
    ...(doors && !/^No large-unit/.test(doors.headline) ? [doors.headline] : [])
  ];
  const stops = board ? `${plural(board.stops, 'stop')} booked` : 'stops not read';
  return answer(rows.length ? `${plural(rows.length, 'likely problem')} for ${dayName(p.day)} (${stops}).`
    : p.notRead.length ? `I found nothing for ${dayName(p.day)}, but I could not read everything.` : `Nothing in the records points to trouble on ${dayName(p.day)} (${stops}).`,
  rows, { notRead: p.notRead, basedOn: 'The board for tomorrow, the last 8 weeks of runs, and what has been written down. It cannot see weather, traffic or anything nobody recorded.' });
}

// ── 12. The next two weeks of sales ─────────────────────────────────────────
const MIN_WEEKS = 4;
const byWeekday = (days) => {
  const t = Array.from({ length: 7 }, () => []);
  for (const d of days) t[dow(d.day)].push(d.v);
  return t.map((l) => (l.length ? sum(l) / l.length : 0));
};

export async function salesForecast(today) {
  const start = await salesStart();
  const have = start ? daysFrom(start, today) : 0;
  if (have < MIN_WEEKS * 7) return { enough: false, start, days: Math.max(0, have) };
  const days = await salesDays(addDays(today, -Math.min(56, have)), addDays(today, -1));
  const avg = byWeekday(days);
  const ahead = Array.from({ length: 14 }, (_, i) => addDays(today, i));
  const weekOf = (d) => sum(ahead.slice(d, d + 7), (x) => avg[dow(x)]);
  const weeks = [];
  for (let end = days.length; end >= 7; end -= 7) weeks.push(sum(days.slice(end - 7, end), (d) => d.v));
  // How the same method would have done on the last two weeks, using only what came before.
  let check = null;
  if (days.length >= 42) {
    const before = byWeekday(days.slice(0, -14));
    const last = days.slice(-14);
    check = { said: sum(last, (d) => before[dow(d.day)]), was: sum(last, (d) => d.v) };
  }
  return {
    enough: true, start, used: days.length, week1: weekOf(0), week2: weekOf(7), total: weekOf(0) + weekOf(7),
    low: Math.min(...weeks) * 2, high: Math.max(...weeks) * 2, weeks: weeks.length, orders: sum(days, (d) => d.k), check
  };
}

async function forecastReport(input, ctx) {
  const today = todayOf(ctx);
  const f = await salesForecast(today);
  if (!f.enough) {
    return answer(`Too little to forecast from: ${f.start ? `${plural(f.days, 'day')} of sales records` : 'no sales on record'}, and I want at least ${MIN_WEEKS} weeks.`);
  }
  const notRead = [];
  const quotes = await attempt(notRead, 'open quotes', () => one(`SELECT count(*)::int AS k, COALESCE(sum(total),0)::float AS v FROM quotes WHERE status = 'open'`));
  const rows = [
    `Next 7 days about ${money(f.week1)}, the 7 after about ${money(f.week2)}.`,
    `Two weeks at your worst recent week would be ${money(f.low)}, at your best ${money(f.high)}.`,
    f.check && `Checked against the last two weeks: this method would have said ${money(f.check.said)}, you did ${money(f.check.was)}.`,
    quotes?.k && `${plural(quotes.k, 'open quote')} worth ${money(quotes.v)} are not added; some are probably already dead.`
  ].filter(Boolean);
  return answer(`About ${money(f.total)} of sales before HST in the next two weeks.`, rows, {
    notRead,
    basedOn: `The average for each weekday over the last ${f.used} days (${plural(f.orders, 'sale')}), records from ${f.start}. It does not know about holidays, a new lot, ads or season: there is no last year yet to learn them from.`
  });
}

// ── 13. Holidays ────────────────────────────────────────────────────────────
const iso = (y, m, d) => new Date(Date.UTC(y, m - 1, d, 12)).toISOString().slice(0, 10);
const nth = (y, m, weekday, k) => iso(y, m, 1 + ((weekday - dow(iso(y, m, 1)) + 7) % 7) + (k - 1) * 7);
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  return iso(y, Math.floor((h + l - 7 * m + 114) / 31), ((h + l - 7 * m + 114) % 31) + 1);
}
export function holidaysOf(y) {
  return [
    ['New Year\'s Day', iso(y, 1, 1)], ['Family Day', nth(y, 2, 1, 3)], ['Good Friday', addDays(easter(y), -2)],
    ['Victoria Day', addDays(iso(y, 5, 25), -((dow(iso(y, 5, 25)) + 6) % 7 || 7))], ['Canada Day', iso(y, 7, 1)],
    ['Civic Holiday', nth(y, 8, 1, 1)], ['Labour Day', nth(y, 9, 1, 1)], ['Thanksgiving', nth(y, 10, 1, 2)],
    ['Black Friday', addDays(nth(y, 11, 4, 4), 1)], ['Christmas Day', iso(y, 12, 25)], ['Boxing Day', iso(y, 12, 26)]
  ].map(([name, day]) => ({ name, day }));
}
export const holidaysBetween = (from, to) => [Number(from.slice(0, 4)) - 1, Number(from.slice(0, 4)), Number(from.slice(0, 4)) + 1]
  .flatMap(holidaysOf).filter((h) => h.day >= from && h.day <= to).sort((a, b) => (a.day < b.day ? -1 : 1));

async function stockCover(today) {
  const sold = await all(
    `SELECT COALESCE(p.category,'Other') AS c, count(*)::int AS k FROM order_items oi JOIN orders o ON o.id = oi.order_id
       LEFT JOIN products p ON p.sku = oi.sku
      WHERE ${SALE('o')} AND COALESCE(oi.kind,'unit') = 'unit' AND oi.sku IS NOT NULL AND (o.created_at ${TZ})::date >= $1::date GROUP BY 1`, [addDays(today, -28)]);
  const stock = new Map((await all(`SELECT COALESCE(category,'Other') AS c, count(*)::int AS k FROM products WHERE active GROUP BY 1`)).map((r) => [r.c, r.k]));
  return sold.filter((r) => r.k >= 4).map((r) => ({ category: r.c, weekly: r.k / 4, listed: stock.get(r.c) || 0, weeks: (stock.get(r.c) || 0) / (r.k / 4) }))
    .sort((a, b) => a.weeks - b.weeks);
}

async function holidayReport(input, ctx) {
  const today = todayOf(ctx);
  const span = Math.min(Math.max(Math.round(n(input.days)) || 45, 7), 120);
  const coming = holidaysBetween(addDays(today, 1), addDays(today, span));
  if (!coming.length) return answer(`No holiday or big sale day in the next ${span} days.`);
  const notRead = [];
  const start = await attempt(notRead, 'sales history', salesStart);
  const lastYear = (h) => start && start <= addDays(h.day, -372);
  const rows = [];
  const first = coming[0];
  for (const h of coming.slice(0, 3)) {
    const booked = await attempt(notRead, 'stops booked', () => one(`SELECT count(*)::int AS k FROM jobs j WHERE ${OPEN} AND j.job_date = $1::date`, [h.day]));
    let history = '';
    if (lastYear(h)) {
      const before = addDays(h.day, -364);
      const week = await attempt(notRead, 'last year', () => salesDays(addDays(before, -6), before));
      if (week) history = ` A year ago that week sold ${money(sum(week, (d) => d.v))}.`;
    }
    rows.push(`${h.name}, ${dayName(h.day)} ${h.day}: ${booked ? plural(booked.k, 'stop') : 'stops not read'} booked.${history}`);
  }
  // Holidays that already happened inside the records, set against the same weekday.
  if (start) {
    const past = holidaysBetween(start, addDays(today, -1));
    const days = await attempt(notRead, 'past holiday sales', () => salesDays(start, addDays(today, -1)), []);
    const avg = byWeekday(days);
    const seen = past.slice(-3).map((h) => `${h.name} ${money(days.find((d) => d.day === h.day)?.v)} against a usual ${dayName(h.day)} of ${money(avg[dow(h.day)])}`);
    if (seen.length) rows.push(`Holidays you have been through: ${seen.join('; ')}.`);
  }
  await attempt(notRead, 'who usually works', async () => {
    const people = await all(
      `SELECT name FROM (
         SELECT COALESCE(e.name, e.email) AS name, s.started_at FROM staff_shifts s JOIN employees e ON e.id = s.employee_id WHERE e.active
         UNION ALL SELECT COALESCE(u.name, u.email), s.started_at FROM driver_shifts s JOIN users u ON u.id = s.user_id
       ) x WHERE (started_at ${TZ})::date >= $1::date AND EXTRACT(DOW FROM (started_at ${TZ})) = $2
       GROUP BY name HAVING count(DISTINCT (started_at ${TZ})::date) >= 4 ORDER BY name`, [addDays(today, -56), dow(first.day)]);
    rows.push(people.length ? `Usually in on a ${dayName(first.day)}: ${people.map((p) => p.name).join(', ')}. Ask each now who is off for ${first.name}.`
      : `Nobody has clocked in on enough ${dayName(first.day)}s for me to say who usually works one.`);
  });
  const cover = await attempt(notRead, 'stock', () => stockCover(today), []);
  const thin = cover.filter((c) => c.weeks < 3);
  if (thin.length) rows.push(`Thin before then: ${thin.slice(0, 4).map((c) => `${c.category} ${c.listed} listed, ${c.weekly.toFixed(1)} a week`).join('; ')}.`);
  else if (cover.length) rows.push(`No category that sells weekly has under 3 weeks of listed stock.`);
  const noYear = !coming.slice(0, 3).some(lastYear);
  return answer(`Next up: ${first.name} in ${plural(daysFrom(today, first.day), 'day')}.${noYear ? ' There is no last year yet.' : ''}`, rows, {
    notRead,
    basedOn: noYear
      ? `Sales records start ${start || 'nowhere yet'}, so there is nothing from a year ago. Instead I use what is booked, the last 8 weeks of who clocked in, the last 4 weeks of what sold, and the holidays since the records began.`
      : `Last year's week where the records reach it, plus what is booked, recent shifts and recent sales. One year is one example, not a pattern.`
  });
}

// ── 14. Delivery room ───────────────────────────────────────────────────────
export async function capacityFigures(today, span = 10) {
  const from = addDays(today, -56);
  const history = await all(
    `SELECT j.job_date::text AS d, count(*)::int AS k FROM jobs j WHERE ${DONE} AND j.job_date BETWEEN $1::date AND $2::date GROUP BY 1`, [from, addDays(today, -1)]);
  const set = n((await getSetting(CAPACITY_KEY, null))?.stopsPerDay);
  const proven = history.length >= 10 ? percentile(history.map((r) => r.k), 0.8) : null;
  const cap = set || proven;
  const booked = new Map((await all(`SELECT j.job_date::text AS d, count(*)::int AS k FROM jobs j WHERE ${OPEN} AND j.job_date BETWEEN $1::date AND $2::date GROUP BY 1`,
    [addDays(today, 1), addDays(today, span)])).map((r) => [r.d, r.k]));
  const lead = await all(
    `SELECT (j.job_date - (j.created_at ${TZ})::date)::int AS ahead FROM jobs j WHERE ${DONE} AND j.job_date BETWEEN $1::date AND $2::date`, [from, addDays(today, -1)]);
  const waiting = (await one(`SELECT count(*)::int AS k FROM jobs j WHERE ${OPEN} AND j.job_date IS NULL`)).k;
  const days = [];
  for (let k = 1; k <= span; k += 1) {
    const day = addDays(today, k);
    const have = booked.get(day) || 0;
    // The share of a day's stops that are usually on the board this far ahead.
    const share = lead.length >= 30 ? lead.filter((r) => r.ahead >= k).length / lead.length : 0;
    const likely = share >= 0.3 ? Math.round(have / share) : null;
    const state = !cap ? 'unknown' : have >= cap ? 'full' : likely != null && likely > cap ? 'short' : have >= Math.ceil(cap * 0.8) ? 'nearly' : 'room';
    days.push({ day, have, likely, state });
  }
  return { cap, set: set || null, proven, workedDays: history.length, sample: lead.length, waiting, days };
}

const capLine = (d, cap) => `${dayName(d.day)} ${d.day}: ${d.have} booked of ${cap}${d.state === 'full' ? ', full' : d.state === 'short' ? `, heading for about ${d.likely}` : ', nearly full'}.`;

async function capacityReport(input, ctx) {
  const today = todayOf(ctx);
  const c = await capacityFigures(today, Math.min(Math.max(Math.round(n(input.days)) || 10, 1), 28));
  const waiting = c.waiting ? `${plural(c.waiting, 'stop')} waiting with no day.` : null;
  if (!c.cap) {
    return answer(`I cannot say what a full day is: only ${plural(c.workedDays, 'working day')} of finished stops. Tell me how many stops a day you can do.`,
      [...c.days.filter((d) => d.have).map((d) => `${dayName(d.day)} ${d.day}: ${d.have} booked.`), waiting].filter(Boolean));
  }
  const tight = c.days.filter((d) => d.state !== 'room');
  return answer(tight.length ? `${plural(tight.length, 'day')} short of delivery room or close to it.` : `Delivery has room in the next ${c.days.length} days.`,
    [...tight.map((d) => capLine(d, c.cap)), waiting].filter(Boolean), {
      basedOn: `${c.set ? `Your figure of ${c.set} stops a day.` : `${c.cap} stops a day: four of every five working days in the last 8 weeks (${c.workedDays} of them) did that many or fewer. It is what you have done, not the most you could.`} ${c.sample >= 30 ? 'The "heading for" figure comes from how far ahead stops were usually entered, which is rough.' : 'Too few stops to say how many more usually arrive late.'}`
    });
}

// ── 15. Leaning on one supplier or client ───────────────────────────────────
const SUPPLIER_LIMIT = 40, CLIENT_LIMIT = 35, CUSTOMER_LIMIT = 15;

export async function concentration(today, days = 90) {
  const from = addDays(today, -days);
  const notRead = [];
  const flags = [], looked = [];

  await attempt(notRead, 'supplier bills', async () => {
    const rows = await all(
      `SELECT COALESCE(s.name, p.vendor, 'No name') AS name, COALESCE(p.subtotal, p.total, 0)::float AS v
         FROM purchase_invoices p LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.invoice_date BETWEEN $1::date AND $2::date`, [from, today]);
    if (rows.length < 5) return looked.push({ text: `Suppliers: only ${plural(rows.length, 'bill')} in ${days} days, too few to judge.` });
    const by = new Map();
    for (const r of rows) {
      const k = supplierKey(r.name);
      by.set(k, { name: by.get(k)?.name || r.name, v: (by.get(k)?.v || 0) + r.v });
    }
    const total = sum(rows, (r) => r.v);
    const top = [...by.values()].sort((a, b) => b.v - a.v)[0];
    const share = pct(top.v, total);
    const text = `${top.name} is ${share}% of what suppliers billed (${money(top.v)} of ${money(total)}, ${rows.length} bills).`;
    (share >= SUPPLIER_LIMIT ? flags : looked).push({ key: `supplier:${supplierKey(top.name)}`, text });
  });

  await attempt(notRead, 'delivery clients', async () => {
    const rows = await all(
      `SELECT c.id, c.name, count(*)::int AS k, COALESCE(sum(j.charge_amount),0)::float AS v
         FROM jobs j JOIN clients c ON c.id = j.client_id WHERE j.status = 'done' AND j.job_date BETWEEN $1::date AND $2::date GROUP BY 1, 2 ORDER BY v DESC`, [from, today]);
    const income = n((await (await import('./dispatch-money')).profitReport({ from, to: today, group: 'month' })).totals.revenue);
    if (!rows.length || sum(rows, (r) => r.k) < 10 || !(income > 0)) return looked.push({ text: 'Delivery clients: too few priced stops to judge.' });
    const top = rows[0];
    const share = pct(top.v, income);
    const text = `${top.name} is ${share}% of delivery income (${money(top.v)} of ${money(income)}, ${plural(top.k, 'stop')}).`;
    (share >= CLIENT_LIMIT ? flags : looked).push({ key: `client:${top.id}`, text });
  });

  await attempt(notRead, 'customers', async () => {
    const rows = await all(
      `SELECT lower(COALESCE(NULLIF(o.email,''), o.name, '')) AS who, max(o.name) AS name, SUM(${PRETAX})::float AS v, count(*)::int AS k
         FROM orders o WHERE ${SALE('o')} AND (o.created_at ${TZ})::date BETWEEN $1::date AND $2::date GROUP BY 1 ORDER BY v DESC`, [from, today]);
    if (sum(rows, (r) => r.k) < 20) return looked.push({ text: 'Buyers: fewer than 20 sales, too few to judge.' });
    const total = sum(rows, (r) => r.v);
    const top = rows[0];
    const share = pct(top.v, total);
    const text = `${top.name || top.who} is ${share}% of sales (${money(top.v)} of ${money(total)}).`;
    (share >= CUSTOMER_LIMIT ? flags : looked).push({ key: `buyer:${top.who}`, text });
  });
  return { flags, looked, notRead, days };
}

async function concentrationReport(input, ctx) {
  const c = await concentration(todayOf(ctx));
  return answer(c.flags.length ? `${plural(c.flags.length, 'name')} matter a lot to you.` : 'No single supplier, client or buyer is over the line in what I can read.',
    [...c.flags, ...c.looked].map((x) => x.text), {
      notRead: c.notRead,
      basedOn: `The last ${c.days} days. I flag a supplier over ${SUPPLIER_LIMIT}% of bills, a client over ${CLIENT_LIMIT}% of delivery income, a buyer over ${CUSTOMER_LIMIT}% of sales. Only uploaded supplier invoices are counted.`
    });
}

// ── 16. The road to the dividend ────────────────────────────────────────────
async function monthFigures() {
  const { monthlyPnl } = await import('./monthly-pnl');
  const pnl = await monthlyPnl();
  const month = pnl.month, today = pnl.today;
  const t = pnl.total;
  const inMonth = Number(lastDayOf(month).slice(8));
  const gone = Number(today.slice(8));
  const need = (PROFIT3_PER_WEEK * inMonth) / 7;
  const notRead = [];
  let margin = t.productRevenue > 0 && t.gross > 0 && gone >= 14 ? t.gross / t.productRevenue : null;
  let marginFrom = 'this month';
  if (!margin) {
    const last = await attempt(notRead, 'last month', () => monthlyPnl(shiftMonth(month, -1)));
    if (last?.total.productRevenue > 0 && last.total.gross > 0) { margin = last.total.gross / last.total.productRevenue; marginFrom = 'last month'; }
    else if (t.productRevenue > 0 && t.gross > 0) margin = t.gross / t.productRevenue;
  }
  const draws = await attempt(notRead, 'dividends taken', () => all(
    `SELECT category, SUM(amount + COALESCE(tax,0))::float AS v FROM expenses
      WHERE category ~* '^\\s*owner draw' AND incurred_on BETWEEN $1::date AND $2::date GROUP BY 1 ORDER BY 1`, [`${month}-01`, today]));
  return { pnl, month, today, t, inMonth, gone, left: Math.max(1, inMonth - gone), need, gap: need - t.profit3, margin, marginFrom, draws, notRead };
}

async function dividendReport() {
  const f = await monthFigures();
  const { t } = f;
  const weekly = (v) => (v / f.left) * 7;
  const target = salesTarget(f.month, f.today);
  const rows = [
    `The month needs about ${money(f.need)} of Profit 3. So far ${money(t.profit3)} after ${plural(f.gone, 'day')}.`,
    f.gone >= 14 ? `At this pace the month ends near ${money((t.profit3 / f.gone) * f.inMonth)}.` : 'Too early in the month to project where it ends.',
    f.gap <= 0 ? 'The month is already covered. Keep running costs where they are.'
      : f.margin ? `To close it: about ${money(weekly(f.gap / f.margin))} of appliance sales a week for the ${plural(f.left, 'day')} left, ON TOP of covering running costs (margin ${Math.round(f.margin * 100)}%, from ${f.marginFrom}).`
        : `To close it: about ${money(weekly(f.gap))} of profit a week. I have no margin figure to turn that into sales.`,
    target && `Month sales target ${money(target.target)}; should be at ${money(target.byNow)} by today, are at ${money(t.productRevenue + t.deliveryIn)}.`,
    f.draws && (f.draws.length ? `Taken this month: ${f.draws.map((d) => `${d.category.replace(/^owner draw[\s-]*/i, '') || 'unnamed'} ${money(d.v)}`).join(', ')}.` : 'No dividend is recorded as taken this month.')
  ].filter(Boolean);
  return answer(f.gap <= 0 ? `On target: the month already supports ${money(DRAW_PER_WEEK_BOTH / 2)} a week each.` : `${money(f.gap)} of profit still to find this month.`, rows, {
    notRead: f.notRead,
    check: f.pnl.notes.slice(0, 3).map((x) => x.text),
    basedOn: `The monthly profit and loss. ${money(PROFIT3_PER_WEEK)} of Profit 3 a week pays ${money(DRAW_PER_WEEK_BOTH)} to the two of you after ${Math.round(CORPORATE_TAX * 1000) / 10}% tax and ${money(LOAN_PER_WEEK)} of loan; the tax rate is not confirmed. Profit is not cash in the bank.`
  });
}

// ── 17. Trends nobody asked about ───────────────────────────────────────────
const MOVE = 25;
export async function trendFigures(today) {
  const end = addDays(monday(today), -1);
  const mid = addDays(end, -28);
  const from = addDays(end, -55);
  const start = await salesStart();
  if (!start || start > from) return { enough: false, start, need: from };
  const notRead = [];
  const found = [];
  const add = (key, label, now, before, min, fmt = (v) => String(Math.round(v))) => {
    if (Math.max(now, before) < min) return;
    const change = before ? Math.round(((now - before) / Math.abs(before)) * 100) : null;
    if (change !== null && Math.abs(change) < MOVE) return;
    found.push({ key, size: change === null ? 100 : Math.abs(change), text: `${label}: ${fmt(now)} in the last four weeks, ${fmt(before)} in the four before${change === null ? ' (new)' : ` (${change > 0 ? 'up' : 'down'} ${Math.abs(change)}%)`}.` });
  };
  // Every query answers (k = name, now, before) over the same two windows.
  const split = (col, day) => `COALESCE(sum(${col}) FILTER (WHERE ${day} > $2::date),0)::float AS now, COALESCE(sum(${col}) FILTER (WHERE ${day} <= $2::date),0)::float AS before`;
  const run = async (label, key, sql, min, fmt, name) => attempt(notRead, label, async () => {
    for (const r of await all(sql, [from, mid, end])) add(`${key}:${r.k}`, name(r.k), r.now, r.before, min, fmt);
  });
  const od = `(o.created_at ${TZ})::date`;
  const oWhere = `${SALE('o')} AND ${od} BETWEEN $1::date AND $3::date`;
  let sales = null, count = null;
  await attempt(notRead, 'sales', async () => {
    sales = await one(`SELECT ${split(PRETAX, od)} FROM orders o WHERE ${oWhere}`, [from, mid, end]);
    count = await one(`SELECT ${split('1', od)} FROM orders o WHERE ${oWhere}`, [from, mid, end]);
    add('sales', 'Sales before HST', sales.now, sales.before, 2000, money);
    add('orders', 'Number of sales', count.now, count.before, 10);
    if (count.now >= 10 && count.before >= 10) add('basket', 'Average sale', sales.now / count.now, sales.before / count.before, 1, money);
  });
  await run('what sells', 'cat', `SELECT COALESCE(p.category,'Other') AS k, ${split('1', od)} FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN products p ON p.sku = oi.sku
    WHERE ${oWhere} AND COALESCE(oi.kind,'unit') = 'unit' GROUP BY 1`, 8, undefined, (k) => `${k} units sold`);
  await run('lead sources', 'lead', `SELECT o.lead_source AS k, ${split('1', od)} FROM orders o WHERE ${oWhere} AND o.lead_source IS NOT NULL GROUP BY 1`, 8, undefined, (k) => `Sales from ${String(k).replace(/_/g, ' ')}`);
  await run('discounts', 'disc', `SELECT 'all' AS k, ${split('-oi.price', od)} FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE ${oWhere} AND oi.kind = 'discount'`, 200, money, () => 'Discounts given');
  await run('failed stops', 'fail', `SELECT 'all' AS k, ${split('1', 'j.job_date')} FROM jobs j WHERE j.status = 'failed' AND j.job_date BETWEEN $1::date AND $3::date`, 4, undefined, () => 'Failed stops');
  await run('service calls', 'svc', `SELECT 'all' AS k, ${split('1', `(opened_at ${TZ})::date`)} FROM service_tickets WHERE (opened_at ${TZ})::date BETWEEN $1::date AND $3::date`, 5, undefined, () => 'Service calls opened');
  await run('refunds', 'ref', `SELECT 'all' AS k, ${split('amount', `(created_at ${TZ})::date`)} FROM invoice_refunds WHERE (created_at ${TZ})::date BETWEEN $1::date AND $3::date`, 500, money, () => 'Money refunded');
  await run('costs', 'cost', `SELECT category AS k, ${split('amount', 'incurred_on')} FROM expenses
    WHERE incurred_on BETWEEN $1::date AND $3::date AND category !~* '^\\s*(owner draw|loan|supplier|rent)' GROUP BY 1`, 500, money, (k) => `Spend on ${k}`);
  found.sort((a, b) => b.size - a.size);
  return { enough: true, from, mid, end, found, notRead };
}

async function trendsReport(input, ctx) {
  const t = await trendFigures(todayOf(ctx));
  if (!t.enough) return answer(`Too little to call a trend: I need eight full weeks of records and they start ${t.start || 'nowhere yet'}.`);
  return answer(t.found.length ? `${plural(t.found.length, 'thing')} moved by a quarter or more.` : 'Nothing moved by a quarter or more that is big enough to matter.',
    t.found.map((x) => x.text), {
      notRead: t.notRead,
      basedOn: `Four full weeks to ${t.end} against the four before. A change is not a cause, small numbers swing, and one late-entered bill can look like a trend.`
    });
}

// ── 18. A big decision, factor by factor ────────────────────────────────────
async function decisionReport(input, ctx) {
  const what = clean(input.decision, 160);
  if (!what) return { error: 'Which decision? Tell me what you are thinking of doing, and the price if there is one.' };
  const move = ['truck', 'lot', 'hire'].includes(input.move) ? input.move : null;
  const amount = n(input.amount) > 0 ? n(input.amount) : null;
  const monthly = n(input.monthly_cost) > 0 ? n(input.monthly_cost) : null;
  const back = n(input.monthly_return) > 0 ? n(input.monthly_return) : null;
  const today = todayOf(ctx);
  const notRead = [];
  const forIt = [], against = [], unknown = [];

  if (amount || monthly) {
    const f = await attempt(notRead, 'cash forecast', async () => {
      const r = await (ctx.forecast || (await import('./elite')).cashForecast)({ today });
      if (r.error) throw new Error(r.error);
      return r;
    });
    if (!f) unknown.push('Cash: no forecast, so I cannot say the money will be there.');
    else {
      const cost = (amount || 0) + (monthly || 0) * 3;
      const left = n(f.start) + (n(f.weeklyIn) - n(f.weeklyOut)) * 13 - cost;
      (left >= n(f.floor) ? forIt : against).push(`Cash: ${money(f.start)} today; in 13 weeks at the usual pace about ${money(left)} after this${f.floor ? `, floor ${money(f.floor)}` : ''}${f.balanceOld ? ' (the bank balance is old)' : ''}.`);
    }
  } else unknown.push('Cost: no price given, so cash and payback are not weighed.');

  if (back) {
    const net = back - (monthly || 0);
    if (net <= 0) against.push(`Payback: your ${money(back)} a month does not cover its ${money(monthly)} running cost.`);
    else if (amount) (amount / net <= 12 ? forIt : against).push(`Payback: about ${(amount / net).toFixed(1)} months, on YOUR figure of ${money(back)} a month, which I cannot check.`);
    else forIt.push(`Return: ${money(net)} a month net, on your figure, which I cannot check.`);
  } else unknown.push('Return: you have not said what it should earn each month.');

  const div = await attempt(notRead, 'the dividend plan', monthFigures);
  if (div) {
    const extra = monthly ? ` This adds ${money(monthly)} a month to find.` : '';
    (div.gap <= 0 && !monthly ? forIt : against).push(`Dividend: ${div.gap <= 0 ? 'this month is covered.' : `this month is still ${money(div.gap)} short.`}${extra}`);
  }

  if (input.reversible === true) forIt.push('Undo: you say it can be reversed.');
  else if (input.reversible === false) against.push('Undo: you say it cannot be reversed.');
  else unknown.push('Undo: can you back out, and what would that cost?');

  if (move) {
    const d = await attempt(notRead, 'the case against', async () => {
      const r = await (await import('./manager-brain-company')).runToolCO('company_insight', { report: 'devils_advocate', move, amount }, ctx);
      if (r.error) throw new Error(r.error);
      return r;
    });
    if (d) { against.push(...d.rows); unknown.push(...(d.missing || []).map((m) => `Not on record: ${m}`)); }
  }
  if (move === 'truck') {
    const c = await attempt(notRead, 'delivery room', () => capacityFigures(today));
    if (c?.cap) {
      const tight = c.days.filter((d) => d.state !== 'room').length;
      (tight >= 3 ? forIt : against).push(`Delivery room: ${plural(tight, 'day')} of the next ${c.days.length} full or close, ${plural(c.waiting, 'stop')} with no day.`);
    }
  }
  return {
    headline: `${what}: ${plural(against.length, 'factor')} against, ${forIt.length} for, ${unknown.length} I cannot see. I do not add them into a score; one can outweigh the rest.`,
    for: forIt.slice(0, MAX_ROWS), against: against.slice(0, MAX_ROWS), unknown: unknown.slice(0, MAX_ROWS), notRead,
    basedOn: 'The records as they stand, plus the figures you gave. This is not advice on whether to do it.'
  };
}

// ── The tools ───────────────────────────────────────────────────────────────
const REPORTS = {
  tomorrow: tomorrowReport, sales_forecast: forecastReport, holidays: holidayReport, capacity: capacityReport,
  concentration: concentrationReport, dividend_plan: dividendReport, trends: trendsReport, score_decision: decisionReport
};
const str = (description) => ({ type: 'string', description });
const numb = (description) => ({ type: 'number', description });

export const TOOLS_AH = [
  {
    name: 'ahead_insight',
    description: 'Read only, looking ahead. tomorrow (likely problems); sales_forecast (14 days); holidays (staff and stock); capacity (delivery room); concentration (one supplier or client too big); dividend_plan; trends; score_decision (factors for and against). Say the headline, then what it is based on.',
    input_schema: {
      type: 'object',
      properties: {
        report: { type: 'string', enum: Object.keys(REPORTS) },
        days: numb('holidays (45) or capacity (10): how far ahead.'),
        decision: str('score_decision: what he is thinking of doing.'),
        move: { type: 'string', enum: ['truck', 'lot', 'hire', 'other'], description: 'score_decision.' },
        amount: numb('score_decision: upfront price.'),
        monthly_cost: numb('score_decision: running cost a month, if he gave it.'),
        monthly_return: numb('score_decision: what HE expects it to earn a month. Never make one up.'),
        reversible: { type: 'boolean', description: 'score_decision: only if he said.' }
      },
      required: ['report']
    }
  },
  {
    name: 'ahead_record',
    description: 'set_capacity: remember how many delivery stops a day he says can be done (stops_per_day 0 goes back to working it out). Runs after his yes.',
    input_schema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['set_capacity'] }, stops_per_day: numb('0 to 100.') },
      required: ['action', 'stops_per_day']
    }
  }
];
export const NAMES_AH = new Set(TOOLS_AH.map((t) => t.name));
export const GATED_AH = new Set(['ahead_record']);

const capacityInput = (input) => {
  const k = input.stops_per_day === null || input.stops_per_day === '' ? NaN : Number(input.stops_per_day);
  return Number.isInteger(k) && k >= 0 && k <= 100 ? k : null;
};

export async function readBackAH(name, input = {}) {
  if (name !== 'ahead_record') return name;
  const k = capacityInput(input);
  if (k === null) return 'change the delivery limit, but I did not get a whole number of stops';
  return k ? `treat ${k} stops a day as a full delivery day` : 'go back to working out a full delivery day from the records';
}

export async function runToolAH(name, input = {}, ctx = {}, said) {
  if (!NAMES_AH.has(name)) return { error: 'Unknown tool.' };
  if (!hasDb()) return { error: 'I cannot reach the records.' };
  try {
    if (name === 'ahead_record') {
      if (input.action !== 'set_capacity') return { error: 'What should I write down?' };
      const k = capacityInput(input);
      if (k === null) return { error: 'How many stops a day? A whole number up to 100.' };
      const line = await readBackAH(name, input);
      if (ctx.dry) return { ok: true, said: `I would ${line}` };
      await setSetting(CAPACITY_KEY, k ? { stopsPerDay: k, by: ctx.caller || 'Owner', on: todayOf(ctx) } : null);
      const done = `done: I will ${line}`;
      if (said) await said(ctx.callId, ctx.dept, 'ahead_record', done, { stopsPerDay: k });
      return { ok: true, said: done };
    }
    const report = Object.hasOwn(REPORTS, input.report) ? REPORTS[input.report] : null;
    if (!report) return { error: 'Which one do you want to look at?' };
    return await report(input, ctx || {});
  } catch (e) {
    console.error(`${name} ${input.report || input.action} failed`, e?.message || e);
    return { error: `I could not work that out from the records: ${why(e)}` };
  }
}

// ── The automatic jobs (owner and office only; they record nothing) ─────────
export const JOBS_AH = {
  ah_tomorrow: { label: 'Evening: what is likely to go wrong tomorrow', audience: 'office', defaultOn: false, hours: [17, 21], cap: 1 },
  ah_capacity: { label: 'Delivery room running short', audience: 'office', defaultOn: true, hours: [9, 12], cap: 1 },
  ah_holiday: { label: 'Three weeks before a holiday: staff and stock', audience: 'owner', defaultOn: false, hours: [9, 12], cap: 1 },
  ah_concentration: { label: 'One supplier or client matters too much', audience: 'owner', defaultOn: false, hours: [9, 13], cap: 1, weekday: 'Mon' },
  ah_dividend: { label: 'Monday: the plan to reach the dividend target', audience: 'owner', defaultOn: false, hours: [8, 12], cap: 1, weekday: 'Mon' },
  ah_trends: { label: 'Monday: trends nobody asked about', audience: 'owner', defaultOn: false, hours: [9, 13], cap: 1, weekday: 'Mon' }
};

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mark = (k) => createHash('sha1').update(String(k)).digest('base64url').slice(0, 10);

// Each thing once: a sent ref is the list of what was in it.
async function digest(job, problems, { subject, intro, link, to = SERVICE_EMAIL }) {
  if (!problems.length) return [];
  let said = new Set();
  try {
    said = new Set((await all('SELECT ref FROM manager_auto_sends WHERE job = $1', [job])).flatMap((r) => String(r.ref).split('.')));
  } catch (e) {
    if (!/does not exist/i.test(e?.message || '')) throw e;
  }
  const fresh = problems.filter((p) => !said.has(mark(p.key))).slice(0, 20);
  if (!fresh.length) return [];
  const title = typeof subject === 'function' ? subject(fresh.length) : subject;
  return [{
    ref: fresh.map((p) => mark(p.key)).join('.'), channel: 'email', to, subject: title, label: title,
    body: fresh.map((p) => p.text).join('\n'),
    html: `<p>${esc(intro)}</p><ul>${fresh.map((p) => `<li>${esc(p.text)}</li>`).join('')}</ul><p><a href="${SITE_URL}${link}">Open it</a></p>`
  }];
}
const unread = (what, today) => ({ key: `unread:${what}:${today.slice(0, 7)}`, text: `I could not check ${what}. Do not read that as all fine.` });

async function tomorrowPlan(ctx = {}) {
  const today = todayOf(ctx);
  const p = await predictions(today);
  const problems = [...p.predicted.map((x) => ({ key: `${p.day}:${x.key}`, text: x.text })), ...p.notRead.map((x) => unread(x, today))];
  return digest('ah_tomorrow', problems, {
    subject: (k) => `${dayName(p.day)}: ${plural(k, 'thing')} likely to go wrong`, to: dispatchDesk(), link: '/admin/dispatch',
    intro: 'Beyond the usual board check. Nothing has been changed.'
  });
}

async function capacityPlan(ctx = {}) {
  const today = todayOf(ctx);
  const c = await capacityFigures(today);
  const problems = c.days.filter((d) => d.state === 'full' || d.state === 'short').map((d) => ({ key: `${d.day}:${d.state}`, text: capLine(d, c.cap) }));
  return digest('ah_capacity', problems, {
    subject: (k) => `Delivery room short on ${plural(k, 'day')}`, to: dispatchDesk(), link: '/admin/dispatch',
    intro: `A full day is taken as ${c.cap} stops. Book later days or line up a second crew.`
  });
}

async function holidayPlan(ctx = {}) {
  const today = todayOf(ctx);
  const [next] = holidaysBetween(addDays(today, 15), addDays(today, 21));
  if (!next) return [];
  const r = await holidayReport({ days: 28 }, ctx);
  const text = [r.headline, ...r.rows, r.basedOn].join(' ');
  return digest('ah_holiday', [{ key: `${next.day}`, text }], { subject: `${next.name} is three weeks out: staff and stock`, intro: 'Decide who is off and what to bring in.', link: '/admin/team-clock' });
}

async function concentrationPlan(ctx = {}) {
  const today = todayOf(ctx);
  const c = await concentration(today);
  // Once a quarter per name: it does not change week to week.
  const q = `${today.slice(0, 4)}q${Math.ceil(Number(today.slice(5, 7)) / 3)}`;
  const problems = [...c.flags.map((x) => ({ key: `${q}:${x.key}`, text: x.text })), ...c.notRead.map((x) => unread(x, today))];
  return digest('ah_concentration', problems, { subject: 'Leaning hard on one name', intro: `Over the last ${c.days} days. Worth having a second option.`, link: '/admin/reports/suppliers' });
}

async function dividendPlan(ctx = {}) {
  const today = todayOf(ctx);
  let problems;
  try {
    const r = await dividendReport();
    problems = [{ key: `week:${monday(today)}`, text: [r.headline, ...r.rows, ...r.check].join(' ') }];
  } catch (e) {
    console.error('manager-more-ahead: dividend plan', e?.message || e);
    problems = [unread('the dividend plan', today)];
  }
  return digest('ah_dividend', problems, { subject: 'This week and the dividend target', intro: `${money(DRAW_PER_WEEK_BOTH / 2)} a week each.`, link: '/admin/monthly-pnl' });
}

async function trendsPlan(ctx = {}) {
  const today = todayOf(ctx);
  const t = await trendFigures(today);
  if (!t.enough) return [];
  const problems = [...t.found.slice(0, 6).map((x) => ({ key: `${t.end}:${x.key}`, text: x.text })), ...t.notRead.map((x) => unread(x, today))];
  return digest('ah_trends', problems, { subject: 'What changed that you did not ask about', intro: 'Four full weeks against the four before. A change is not a cause.', link: '/admin/dashboard' });
}

export const PLANS_AH = {
  ah_tomorrow: tomorrowPlan, ah_capacity: capacityPlan, ah_holiday: holidayPlan,
  ah_concentration: concentrationPlan, ah_dividend: dividendPlan, ah_trends: trendsPlan
};
