// The Daily and Weekly P&L emails: the Daily P&L page's own table, mailed to the office.
//
// It is dailyPnl() and nothing else, so the email, the page and the dispatch Profit tab cannot disagree.
// Net is shown two ways because both get asked for: the page's net (after the cost-list overhead) and
// net before overhead ("excluding other bills"), which is the figure the owner reads the week by.
import { dailyPnl } from './daily-pnl';
import { salesMoney, profitViews, BUCKETS } from './sales-money';
import { ownerMoney } from './owner-money';
import { ownerHtml } from './owner-money-html';
import { daysBetween } from './daily-cost-math';
import { torontoToday, round2, SERVICE_EMAIL } from './constants';
import { sendEmail } from './email';
import { query, hasDb } from './db';
import { getSetting, setSetting } from './settings';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
const fmt = (v) => {
  const x = Number(v || 0);
  const t = Math.abs(x).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return x < 0 ? `($${t})` : `$${t}`;
};
const colour = (v) => (Number(v) < 0 ? '#b3261e' : '#1b6e3a');
const dayLabel = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });

/** Net before the cost-list overhead. Pure. */
export const netBeforeOverhead = (row) => round2((row.net || 0) + (row.overhead || 0));

const addDays = (iso, n) => daysBetween(iso, iso).length && new Date(new Date(`${iso}T12:00:00Z`).getTime() + n * 864e5).toISOString().slice(0, 10);

/** { from, to } of the Monday-to-Sunday week that contains `today` (sent Sunday night, so it ends today). Pure. */
export function thisWeek(today = torontoToday()) {
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();            // 0 = Sunday
  const from = addDays(today, -((dow + 6) % 7));
  return { from, to: addDays(from, 6) };
}

const lastOfMonth = (iso) => { const [y, m] = iso.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };

/** Is `day` the last day of its week / month / quarter? Pure. */
export function isPeriodEnd(kind, day) {
  if (kind === 'daily') return true;
  if (kind === 'weekly' || kind === 'weekend') return new Date(`${day}T12:00:00Z`).getUTCDay() === 0;
  const last = day === lastOfMonth(day);
  if (kind === 'monthly') return last;
  return last && [3, 6, 9, 12].includes(Number(day.slice(5, 7)));
}

/** { from, to } of the period that ENDS on `day`. Pure. */
export function periodRange(kind, day) {
  if (kind === 'weekly') return thisWeek(day);
  if (kind === 'weekend') return { from: addDays(day, -1), to: day };   // Saturday + Sunday
  if (kind === 'monthly') return { from: `${day.slice(0, 8)}01`, to: day };
  if (kind === 'quarterly') {
    const m = Number(day.slice(5, 7));
    return { from: `${day.slice(0, 5)}${String(m - 2).padStart(2, '0')}-01`, to: day };
  }
  return { from: day, to: day };
}

const NAMES = { daily: 'Daily', weekend: 'Weekend', weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Quarterly' };

/** Fold day rows into Monday-Sunday weeks (for the long reports). Pure. */
export function groupWeeks(rows) {
  const out = new Map();
  for (const r of rows) {
    const key = thisWeek(r.day).from;
    const g = out.get(key) || { day: key, weekOf: true };
    for (const [k, v] of Object.entries(r)) if (typeof v === 'number') g[k] = round2((g[k] || 0) + v);
    out.set(key, g);
  }
  return [...out.values()];
}

const COLS = [
  ['Product profit', 'productProfit'], ['Deliveries billed', 'deliveryIncome'], ['Marketplace', 'marketplaceIncome'],
  ['Delivery costs', 'deliveryCost', true], ['Staff wages', 'staffWages', true], ['Overhead', 'overhead', true],
  ['Net', 'net']
];


/** The sales / received / pending / profit summary shown above the table. Pure. */
export function renderMoneyBlock({ money, totals, cardMayBeInTransit = true, showProfit = true }) {
  if (!money) return '';
  const r = money.received;
  const box = 'style="display:inline-block;vertical-align:top;margin:0 18px 10px 0;min-width:120px"';
  const cap = 'style="color:#666;font-size:11px;text-transform:uppercase;letter-spacing:.04em"';
  const big = (v) => `<div style="font-size:18px;font-weight:bold">${fmt(v)}</div>`;
  const received = BUCKETS.filter(([k]) => k !== 'credit' || r.credit).map(([k, l]) => `<tr><td style="padding:3px 12px 3px 0">${l}</td><td style="text-align:right">${fmt(r[k])}</td></tr>`).join('');
  const gross = round2((totals.productProfit || 0) + (totals.deliveryIncome || 0) + (totals.marketplaceIncome || 0));
  const pv = profitViews({ gross, cost: totals.cost || 0, share: money.collectedShare ?? 1 });
  return `<div style="margin:0 0 14px;padding:10px 12px;background:#f7f7f7;border:1px solid #e3e3e3">
    <div ${box}><div ${cap}>Total sales (${money.sold.count})</div>${big(money.sold.preTax)}<div style="font-size:12px;color:#666">${fmt(money.sold.withTax)} with HST</div></div>
    <div ${box}><div ${cap}>Received</div>${big(r.money)}<table style="font-size:12px;border-collapse:collapse">${received}</table></div>
    <div ${box}><div ${cap}>Pending (${money.pending.count} unpaid)</div>${big(money.pending.amount)}<div style="font-size:12px;color:#666">still owing on these sales</div></div>
    ${showProfit ? `<div ${box}><div ${cap}>Gross profit</div><div style="font-size:18px;font-weight:bold;color:${colour(pv.whole.gross)}">${fmt(pv.whole.gross)}</div><div style="font-size:12px;color:#666">on all sales &middot; ${fmt(pv.received.gross)} on what was received</div></div>
    <div ${box}><div ${cap}>Net profit</div><div style="font-size:18px;font-weight:bold;color:${colour(pv.whole.net)}">${fmt(pv.whole.net)}</div><div style="font-size:12px;color:#666">on all sales &middot; <b style="color:${colour(pv.received.net)}">${fmt(pv.received.net)}</b> on what was received</div></div>
    <div style="font-size:12px;color:#666">&ldquo;Received&rdquo; profit counts only the paid share of this period's sales (${Math.round(pv.share * 100)}% paid so far); wages, delivery costs and overhead are charged in full either way. Net is after wages, delivery costs and overhead.</div>` : ''}
    ${r.card && cardMayBeInTransit ? `<div style="font-size:12px;color:#666;margin-top:2px">Card payments reach the bank a day or two after they are taken, so the bank balance will not show ${fmt(r.card)} of card money yet.</div>` : ''}
  </div>`;
}

/** Could card money from a period ending on `to` still be on its way to the bank? Only within a few days of it. */
export const endedRecently = (to, today = torontoToday()) => (new Date(`${today}T12:00:00Z`) - new Date(`${to}T12:00:00Z`)) / 864e5 <= 2;

/** Subject + HTML for a result from dailyPnl(). Pure. */
export function renderReport({ kind, result, money = null, owner = null }) {
  const { rows, totals, warnings, from, to } = result;
  const t = { ...totals, net: totals.net };
  const before = round2(totals.net + totals.overhead);
  // A month or quarter is judged by the books (bills really paid), not by the day-by-day estimate.
  const long = owner?.long;
  const subject = long
    ? `${NAMES[kind]} report ${from} to ${to}: net profit ${fmt(owner.books.profit3)}, owners took ${fmt(owner.take.draws)}`
    : kind === 'daily'
    ? `Daily report ${to}: ${totals.net < 0 ? 'lost' : 'made'} ${fmt(Math.abs(totals.net))} (${fmt(before)} before overhead)`
    : `${NAMES[kind]} report ${from} to ${to}: net ${fmt(totals.net)} (${fmt(before)} before overhead)`;
  const th = 'style="text-align:right;padding:6px 8px;border-bottom:2px solid #222;font-size:12px"';
  const td = 'style="text-align:right;padding:6px 8px;border-bottom:1px solid #ddd"';
  const head = `<tr><th style="text-align:left;padding:6px 8px;border-bottom:2px solid #222;font-size:12px">${kind === 'daily' ? 'Day' : 'Day'}</th>${COLS.map(([l]) => `<th ${th}>${l}</th>`).join('')}<th ${th}>Net before overhead</th></tr>`;
  const line = (label, r, bold) => `<tr style="${bold ? 'font-weight:bold;background:#f4f4f4' : ''}"><td style="padding:6px 8px;border-bottom:1px solid #ddd">${esc(label)}</td>${
    COLS.map(([, k, neg]) => `<td ${td}${k === 'net' ? ` style="text-align:right;padding:6px 8px;border-bottom:1px solid #ddd;color:${colour(r[k])}"` : ''}>${fmt(neg ? -r[k] : r[k])}</td>`).join('')
  }<td style="text-align:right;padding:6px 8px;border-bottom:1px solid #ddd;color:${colour(netBeforeOverhead(r))}">${fmt(netBeforeOverhead(r))}</td></tr>`;
  const shown = kind === 'monthly' || kind === 'quarterly' ? groupWeeks(rows) : rows;
  const body = shown.map((r) => line(r.weekOf ? `Week of ${dayLabel(r.day)}` : dayLabel(r.day), r)).join('') + (shown.length > 1 ? line('Total', { ...t, day: '' }, true) : '');
  const made = kind !== 'daily' ? `<p>${totals.daysMade} day${totals.daysMade === 1 ? '' : 's'} made money, ${totals.daysLost} lost.</p>` : '';
  const warn = warnings.length ? `<h3 style="margin:16px 0 4px">To check</h3><ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '';
  const estimate = `<p style="margin:0 0 12px;font-size:20px"><b style="color:${colour(before)}">${fmt(before)}</b> net before overhead &middot; <b style="color:${colour(totals.net)}">${fmt(totals.net)}</b> after overhead</p>`;
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#111">
    <h2 style="margin:0 0 4px">${NAMES[kind]} P&amp;L: ${kind === 'daily' ? esc(dayLabel(to)) : `${esc(dayLabel(from))} to ${esc(dayLabel(to))}`}</h2>
    ${long ? '' : estimate}
    ${renderMoneyBlock({ money, totals, cardMayBeInTransit: endedRecently(to), showProfit: !long })}
    ${long ? ownerHtml(owner) : `${made}
    <table style="border-collapse:collapse;width:100%;font-size:13px">${head}${body}</table>
    ${warn}
    <p style="color:#666;font-size:12px;margin-top:16px">The table above is a day-by-day estimate: product profit is price less cost on units sold that day, service calls and pickups count only when they carry a charge, and overhead is the cost list spread over its days. It leaves out bills that are not on that list. The sections below use the bills actually paid.</p>
    ${ownerHtml(owner)}`}
  </div>`;
  return { subject, html };
}

export async function sendPnlReport({ kind, today = torontoToday(), to = SERVICE_EMAIL, send = true, asOf = null, test = false } = {}) {
  const range = periodRange(kind, today);
  const [result, money] = await Promise.all([dailyPnl({ ...range, asOf }), salesMoney(range)]);
  // If the books cannot be read the report still goes, and says so.
  const owner = await ownerMoney({ kind, ...range }).catch((e) => { console.error('report: owner money', e?.message || e); return null; });
  const mail = renderReport({ kind, result, money, owner });
  if (!owner) mail.html += '<p style="color:#b3261e">Dividends, cash and the books profit could not be read for this report.</p>';
  if (test) mail.subject = `[TEST] ${mail.subject}`;
  const sent = send ? await sendEmail({ to, subject: mail.subject, html: mail.html }).catch((e) => ({ ok: false, error: e?.message })) : null;
  return { range, totals: result.totals, subject: mail.subject, sent };
}

// ---- When the daily report goes out ---------------------------------------------------------
// A report built while somebody is still clocked in is wrong (their wages are missing), so the
// daily report WAITS until everyone has clocked out. The cron calls this every few minutes from
// 9pm; it sends the moment nobody is clocked in. If someone is STILL on the clock at midnight it
// goes at 12:01am anyway, counting each open shift as ending at midnight (nothing is written to
// the shift itself: it stays open and is costed properly when they clock out).

const tzParts = (d = new Date()) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
};

/** The instant 00:00 Toronto on `date` (YYYY-MM-DD), as an ISO string. Handles DST. */
export function torontoMidnightIso(date) {
  const [y, m, d] = date.split('-').map(Number);
  for (const off of [4, 5]) {                       // EDT = UTC-4, EST = UTC-5
    const t = new Date(Date.UTC(y, m - 1, d, off, 0, 0));
    const q = tzParts(t);
    if (q.date === date && q.hour === 0 && q.minute === 0) return t.toISOString();
  }
  return new Date(Date.UTC(y, m - 1, d, 5, 0, 0)).toISOString();
}

export async function openClockCount() {
  if (!hasDb()) return 0;
  let n = 0;
  for (const t of ['staff_shifts', 'driver_shifts']) {
    try { n += Number((await query(`SELECT COUNT(*)::int AS n FROM ${t} WHERE ended_at IS NULL`)).rows[0]?.n || 0); } catch { /* table absent */ }
  }
  return n;
}

/** Pure decision: what should the cron do right now? */
export function dailyReportDecision({ now = tzParts(), open, alreadySent, kind = 'daily' }) {
  const reportDay = now.hour >= 12 ? now.date : new Date(new Date(`${now.date}T12:00:00Z`).getTime() - 864e5).toISOString().slice(0, 10);
  if (!isPeriodEnd(kind, reportDay)) return { action: 'skip', reason: 'not the end of the period', reportDay };
  if (alreadySent === reportDay) return { action: 'skip', reason: 'already sent', reportDay };
  if (now.hour >= 12 && now.hour < 21) return { action: 'skip', reason: 'too early', reportDay };
  if (now.hour >= 21) {
    return open === 0 ? { action: 'send', reportDay, forced: false } : { action: 'wait', reason: `${open} still clocked in`, reportDay };
  }
  // after midnight: 12:01am onwards
  if (now.hour === 0 && now.minute < 1) return { action: 'wait', reason: 'before 12:01am', reportDay };
  return { action: 'send', reportDay, forced: open > 0 };
}

/** The most recent day BEFORE `today` on which a report of this kind ends. Pure. */
export function lastPeriodEnd(kind, today) {
  let day = today;
  for (let i = 0; i < 100; i++) {
    day = new Date(new Date(`${day}T12:00:00Z`).getTime() - 864e5).toISOString().slice(0, 10);
    if (isPeriodEnd(kind, day)) return day;
  }
  return today;
}

export async function sendReportWhenReady({ kind = 'daily', send = true, force = false, test = false } = {}) {
  const now = tzParts();
  const open = await openClockCount();
  const key = `${kind}_report_sent`;
  const alreadySent = await getSetting(key, null);
  let d = dailyReportDecision({ now, open, alreadySent, kind });
  // A test copy is for reading, so it covers the last FINISHED period, not a day that has barely started.
  if (test) d = { action: 'send', reportDay: lastPeriodEnd(kind, now.date), forced: false };
  else if (force && d.action !== 'send') d = { action: 'send', reportDay: now.date, forced: open > 0 };
  if (d.action !== 'send') return { ...d, open };
  // Claim the day first so overlapping cron hits cannot send twice; hand it back if the send fails.
  if (send && !test) await setSetting(key, d.reportDay);
  const asOf = d.forced ? torontoMidnightIso(new Date(new Date(`${d.reportDay}T12:00:00Z`).getTime() + 864e5).toISOString().slice(0, 10)) : null;
  const r = await sendPnlReport({ kind, today: d.reportDay, send, asOf, test });
  if (send && !test && r.sent && r.sent.ok === false && !r.sent.skipped) await setSetting(key, alreadySent || null);
  return { ...d, open, asOf, ...r };
}
export const sendDailyReportWhenReady = (o = {}) => sendReportWhenReady({ ...o, kind: 'daily' });
