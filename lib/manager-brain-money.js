// The Manager's money questions: one tool, seven reports, and two automatic jobs.
//
// READS ONLY. Nothing here pays, changes, texts or emails anybody (the two jobs
// hand a message to the runner in lib/manager-auto, which sends it to the office).
// Figures come from the same functions the screens use (cashForecast, payablesAging,
// incomeBook, profitReport, dailyPnl, unbackedEtransfers). A source that cannot be
// read is an error or is named, never "all fine". No view on what is a good buy or
// investment: only what the records say.
//
// Do NOT import manager-auto* from here: they are meant to merge these jobs in.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { torontoToday, money as dollars, SERVICE_EMAIL, MAX_SHIFT_HOURS } from './constants';
import { getSetting } from './settings';
import { SALE } from './analytics';
import { consignedSkus, consignmentOwed, preTaxCostSql } from './consignment';
import { payablesAging } from './suppliers';
import { incomeBook } from './profit';
import { profitReport } from './dispatch-money';
import { dailyPnl } from './daily-pnl';
import { sameName } from './manager-policy';
import { SITE_URL } from './site';

const TZ = `AT TIME ZONE 'America/Toronto'`;
const MAX_ROWS = 8;
const HELD_DEFAULT = ['PS-INV117078']; // same list and setting as the supplier-bill alert
const n = (v) => Number(v) || 0;
const money = (v) => (n(v) < 0 ? `-${dollars(-n(v))}` : dollars(n(v))); // read aloud: "-$30", not "$-30"
const c2 = (v) => Math.round(n(v) * 100) / 100;
const addDays = (iso, k) => new Date(Date.parse(`${iso}T12:00:00Z`) + k * 86400_000).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400_000);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`));
const weekdayName = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', weekday: 'long' }).format(new Date(`${iso}T12:00:00Z`));
const plural = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
const top = (rows) => rows.slice(0, MAX_ROWS);
const nowOf = (ctx) => ctx?.now || new Date();
const todayOf = (ctx) => torontoToday(nowOf(ctx));

// A missing date means "the last `days` days, today included". Never more than 92.
function period(input, today, fallback = 30) {
  const to = isDay(input.to) && input.to <= today ? input.to : today;
  const days = Math.min(Math.max(Math.round(n(input.days)) || fallback, 1), 92);
  let from = isDay(input.from) && input.from <= to ? input.from : addDays(to, 1 - days);
  if (dayDiff(from, to) > 91) from = addDays(to, -91);
  return { from, to };
}

// "friday", "tomorrow" or YYYY-MM-DD.
export function dayFrom(text, today) {
  const t = String(text || '').trim().toLowerCase();
  if (!t || t === 'today') return today;
  if (t === 'tomorrow') return addDays(today, 1);
  if (isDay(t)) return t;
  for (let k = 0; k < 7; k += 1) {
    const d = addDays(today, k);
    if (weekdayName(d).toLowerCase() === t.replace(/^(next|this)\s+/, '')) return d;
  }
  return null;
}

// ── Supplier bills ──────────────────────────────────────────────────────────
async function bills() {
  // payablesAging answers an empty list when its read fails, so prove the read first.
  await query(`SELECT i.id, s.terms_days FROM purchase_invoices i LEFT JOIN suppliers s ON s.id = i.supplier_id WHERE i.paid_at IS NULL LIMIT 1`);
  const aging = await payablesAging();
  const applied = new Map((await query(
    `SELECT purchase_invoice_id AS id, SUM(amount)::float AS v FROM supplier_payment_applications WHERE purchase_invoice_id IS NOT NULL GROUP BY 1`
  )).rows.map((r) => [Number(r.id), n(r.v)]));
  const held = await getSetting('manager_money_held_bills', HELD_DEFAULT);
  const skip = new Set((Array.isArray(held) ? held : HELD_DEFAULT).map((s) => String(s).trim().toLowerCase()));
  const all = [...aging.over30, ...aging.overdue, ...aging.week, ...aging.later, ...aging.unknownTerms].map((r) => ({
    supplier: r.supplier_name || r.vendor || 'unnamed supplier',
    number: r.invoice_number || '(no number)',
    owing: c2(n(r.total) - (applied.get(Number(r.id)) || 0)),
    daysOver: r.days_over === null ? null : Number(r.days_over),
    terms: r.terms_days === null ? null : Number(r.terms_days),
    held: skip.has(String(r.invoice_number || '').trim().toLowerCase())
  })).filter((b) => b.owing > 0.5);
  return { open: all.filter((b) => !b.held), held: all.filter((b) => b.held) };
}
const total = (list, k = 'owing') => c2(list.reduce((a, r) => a + n(r[k]), 0));

// ── 11. Can I afford it? ────────────────────────────────────────────────────
async function whatIf(input, ctx) {
  const amount = c2(input.amount);
  if (!(amount > 0)) return { error: 'How much is it?' };
  const today = todayOf(ctx);
  const date = dayFrom(input.date, today);
  if (!date || date < today) return { error: 'Which day? Give me a date from today on.' };
  const ahead = dayDiff(today, date);
  if (ahead > 91) return { error: 'I only look 13 weeks ahead.' };

  const run = ctx.forecast || (await import('./elite')).cashForecast;
  const f = await run({ today });
  if (f.error) return { error: f.error };
  if (f.notRead?.length) return { error: `I could not read ${f.notRead.join(' and ')}, so I will not answer that.` };

  const b = await bills();
  const due = b.open.filter((x) => x.daysOver !== null && x.daysOver >= -ahead);
  const noTerms = b.open.filter((x) => x.daysOver === null);

  const { rows: owed } = await query(
    `SELECT i.number, i.name,
            (i.total - COALESCE((SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id), 0))::float AS owing,
            (i.due_date IS NOT NULL AND i.due_date < $1::date) AS late,
            (i.due_date BETWEEN $1::date AND $2::date
              OR EXISTS (SELECT 1 FROM jobs j WHERE j.order_id = i.order_id AND j.status NOT IN ('done','failed','cancelled')
                          AND j.job_date BETWEEN $1::date AND $2::date)) AS expected
       FROM invoices i WHERE i.status IN ('open','partial')`, [today, date]);
  const live = owed.filter((r) => r.owing > 0.5);
  const late = live.filter((r) => r.late);
  const expected = live.filter((r) => r.expected && !r.late);

  const floor = n(f.floor);
  const share = ahead / 7;
  const usual = c2(f.start + (f.weeklyIn - f.weeklyOut) * share - amount);
  const slow = c2(f.start + (f.weeklyIn * 0.8 - f.weeklyOut) * share - amount);
  const noNewMoney = c2(f.start - amount - total(due));
  const allBills = c2(noNewMoney - total(noTerms));

  let verdict;
  if (f.start - amount < floor && usual < floor) verdict = 'no';
  else if (noNewMoney >= floor && slow >= floor && allBills >= floor) verdict = 'yes';
  else if (usual >= floor) verdict = 'tight';
  else verdict = 'no';
  const when = `${weekdayName(date)} ${date}`;
  const words = {
    yes: `Yes. ${money(amount)} on ${when} is covered even after the bills due by then.`,
    tight: `Tight. ${money(amount)} on ${when} only works if money keeps coming in the usual way.`,
    no: `No. ${money(amount)} on ${when} would leave you short.`
  }[verdict];

  return {
    headline: `${words}${f.balanceOld ? ' The bank balance is old, so check it first.' : ''}`,
    verdict, date, amount,
    rows: [
      `Cash now ${money(f.start)}${f.balanceAsOf ? `, bank read ${new Date(f.balanceAsOf).toLocaleDateString('en-CA', { timeZone: 'America/Toronto' })}` : ''}${f.balanceOld ? ' (OLD)' : ''}.`,
      `Supplier bills due by then: ${money(total(due))} (${due.length}). With no new money you would be left with ${money(noNewMoney)}.`,
      noTerms.length ? `${money(total(noTerms))} more in bills with no payment terms, so no due date. If they fall due too: ${money(allBills)}.` : 'No unpaid bill is missing its terms.',
      `Usual weeks carried forward: ${money(usual)} left. If money in drops 20%: ${money(slow)}.`,
      `Customer money due or being delivered by then: ${money(total(expected))} (${expected.length}). Already late, not counted on: ${money(total(late))} (${late.length}).`,
      b.held.length ? `Left out, held on purpose: ${b.held.map((x) => `${x.number} ${money(x.owing)}`).join(', ')}.` : null,
      floor ? `Your cash floor is ${money(floor)}.` : 'No cash floor is set, so short means below zero.'
    ].filter(Boolean),
    assumptions: [
      `The usual week is ${money(f.weeklyIn)} in and ${money(f.weeklyOut)} out, from ${f.basedOnWeeks} weeks of bank lines. It already contains past supplier payments, so bills are not added to it.`,
      'The no-new-money figure leaves out wages, rent and other running costs between now and then.',
      'This is only whether the cash is there, not whether the lot is a good buy.'
    ]
  };
}

// ── 12. Who to pay first ────────────────────────────────────────────────────
async function payOrder(input, ctx) {
  const b = await bills();
  const rank = (x) => (x.daysOver === null ? 3 : x.daysOver > 30 ? 0 : x.daysOver > 0 ? 1 : x.daysOver > -7 ? 2 : 4);
  const list = [...b.open].sort((a, c) => rank(a) - rank(c) || (c.daysOver ?? 0) - (a.daysOver ?? 0) || c.owing - a.owing);
  const why = (x) => (x.daysOver === null ? 'no terms recorded, so I cannot say it is late'
    : x.daysOver > 0 ? `${plural(x.daysOver, 'day')} past due on ${x.terms}-day terms`
      : x.daysOver === 0 ? 'due today' : `due in ${plural(-x.daysOver, 'day')}`);

  let consigned = null;
  try { await query('SELECT sku FROM consignment_units LIMIT 1'); consigned = await consignmentOwed(); } catch (e) { console.error('pay_order: consignment', e?.message || e); }
  const overdue = list.filter((x) => x.daysOver > 0);
  const unknown = list.filter((x) => x.daysOver === null);
  return {
    headline: list.length
      ? `${money(total(list))} unpaid. ${overdue.length ? `${money(total(overdue))} is past due` : 'Nothing with known terms is past due'}${unknown.length ? `, and ${money(total(unknown))} has no terms` : ''}.`
      : 'No unpaid supplier bill is on record.',
    rows: top(list.map((x, i) => `${i + 1}. ${x.supplier} ${x.number}: ${money(x.owing)}, ${why(x)}.`)),
    more: Math.max(0, list.length - MAX_ROWS),
    held: b.held.map((x) => `${x.supplier} ${x.number}: ${money(x.owing)}, held on purpose`),
    consignment: consigned === null ? 'I could not read what consignment vendors are owed.'
      : consigned.length ? `${plural(consigned.length, 'sold consigned unit')} also owed to vendors: ${money(consigned.reduce((a, r) => a + n(r.cost), 0))}.` : null,
    note: 'Order: longest past due first, then due this week, then bills with no terms, then later ones. Only invoices that were uploaded are here.'
  };
}

// ── 13. Where money quietly went ────────────────────────────────────────────
async function leakFigures({ from, to }) {
  const consigned = [...(await consignedSkus())];
  const COST = preTaxCostSql('oi.sku', 'COALESCE(oi.cost, p.cost)', '$3');
  const inRange = `(o.created_at ${TZ})::date BETWEEN $1::date AND $2::date`;
  const [book, discounts, coupons, below, refunds, delivery] = await Promise.all([
    incomeBook(from, to),
    query(`SELECT COALESCE(-SUM(oi.price), 0)::float AS v, COUNT(*)::int AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id
            WHERE ${SALE('o')} AND oi.kind = 'discount' AND ${inRange}`, [from, to]),
    query(`SELECT COALESCE(SUM(o.discount), 0)::float AS v, COUNT(*)::int AS n FROM orders o WHERE ${SALE('o')} AND o.discount > 0 AND ${inRange}`, [from, to]),
    query(`SELECT o.order_number, o.sales_rep, COALESCE(oi.title, oi.sku) AS title, (${COST} - oi.price)::float AS lost
             FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN products p ON p.sku = oi.sku
            WHERE ${SALE('o')} AND ${inRange} AND COALESCE(oi.kind,'unit') = 'unit' AND oi.vendor_id IS NULL
              AND COALESCE(oi.cost, p.cost) IS NOT NULL AND oi.price < ${COST} - 1
            ORDER BY 4 DESC`, [from, to, consigned]),
    query(`SELECT COALESCE(SUM(amount), 0)::float AS v, COUNT(*)::int AS n FROM invoice_refunds WHERE (created_at ${TZ})::date BETWEEN $1::date AND $2::date`, [from, to]),
    profitReport({ from, to, group: 'day' })
  ]);
  const days = [...book.values()];
  const free = delivery.lines.filter((l) => l.type === 'delivery' && l.status === 'done' && !(l.revenue > 0));
  return {
    sales: c2(days.reduce((a, d) => a + d.sales, 0)),
    discounts: { amount: c2(discounts.rows[0].v + coupons.rows[0].v), count: discounts.rows[0].n + coupons.rows[0].n },
    belowCost: { amount: c2(below.rows.reduce((a, r) => a + r.lost, 0)), count: below.rows.length, worst: below.rows[0] || null },
    refunds: { amount: c2(refunds.rows[0].v), count: refunds.rows[0].n },
    freeDelivery: { count: free.length },
    failed: { count: delivery.totals.failed || 0, pay: c2(delivery.lines.filter((l) => l.status === 'failed').reduce((a, l) => a + n(l.pay), 0)) },
    uncosted: { count: days.reduce((a, d) => a + d.missing, 0), sales: c2(days.reduce((a, d) => a + d.missingSales, 0)) },
    cut: delivery.lines.length >= 500
  };
}

function leakRows(x) {
  const w = x.belowCost.worst;
  const priced = [
    [x.discounts.amount, `Discounts and promo codes: ${money(x.discounts.amount)} (${x.discounts.count}).`],
    [x.belowCost.amount, `Sold under cost: ${money(x.belowCost.amount)} lost on ${plural(x.belowCost.count, 'unit')}${w ? `, worst ${w.order_number} ${w.title}${w.sales_rep ? ` (${w.sales_rep})` : ''}` : ''}.`],
    [x.refunds.amount, `Refunds: ${money(x.refunds.amount)} (${x.refunds.count}). Returned units that went back into stock are not all lost.`]
  ].filter(([v]) => v > 0).sort((a, b) => b[0] - a[0]).map(([, s]) => s);
  return [
    ...priced,
    x.failed.count ? `Failed stops: ${x.failed.count}${x.failed.pay ? `, ${money(x.failed.pay)} of stop pay` : ''}. The time and fuel they used are not priced.` : null,
    x.freeDelivery.count ? `${x.freeDelivery.count} finished ${x.freeDelivery.count === 1 ? 'delivery' : 'deliveries'} with no delivery charge recorded. Some may have it built into the price.` : null,
    x.uncosted.count ? `${plural(x.uncosted.count, 'unit')} sold with no cost on file (${money(x.uncosted.sales)}), so their margin is unknown.` : null,
    x.cut ? 'There were too many stops to list them all, so the free delivery count may be short.' : null
  ].filter(Boolean);
}

async function profitLeak(input, ctx) {
  const p = period(input, todayOf(ctx), 30);
  const x = await leakFigures(p);
  const rows = leakRows(x);
  const sum = c2(x.discounts.amount + x.belowCost.amount + x.refunds.amount);
  return {
    headline: rows.length
      ? `${p.from} to ${p.to}: ${money(sum)} went in discounts, under-cost sales and refunds, on ${money(x.sales)} of sales.`
      : `${p.from} to ${p.to}: I found no discounts, under-cost sales, refunds, failed stops, unpaid-for deliveries or uncosted units.`,
    rows: top(rows), ...p, figures: x,
    note: 'These can overlap (a discounted sale can also be under cost), so the total is a guide. Trade-in credits are left out because they buy us a unit.'
  };
}

// ── 14. What each delivery made ─────────────────────────────────────────────
async function jobProfit(input, ctx) {
  const p = period(input, todayOf(ctx), 7);
  const rep = await profitReport({ ...p, group: 'day' });
  const stops = rep.lines.filter((l) => l.type !== 'service_call' && l.status !== 'cancelled');
  if (!stops.length) return { headline: `No finished or failed deliveries from ${p.from} to ${p.to}.`, rows: [], ...p };

  const ids = stops.map((s) => s.id);
  const { rows: crew } = await query(
    `SELECT j.id, j.order_id, u.id AS uid, u.hourly_rate::float AS rate, COALESCE(u.paid_as_owner, false) AS owner
       FROM jobs j JOIN users u ON u.id = j.driver_id OR u.id = j.driver2_id WHERE j.id = ANY($1::int[])`, [ids]);
  const { rows: calls } = await query(
    `SELECT d.id AS stop, c.id AS call, c.charge_amount::float AS charge, c.pay_amount::float AS pay,
            CASE WHEN c.time_out > c.time_in THEN EXTRACT(EPOCH FROM (c.time_out - c.time_in))/3600.0 END::float AS hours,
            (SELECT SUM(CASE WHEN COALESCE(u.paid_as_owner,false) THEN 0 ELSE u.hourly_rate END)::float FROM users u WHERE u.id = c.driver_id OR u.id = c.driver2_id) AS rate
       FROM jobs d
       JOIN jobs c ON c.type = 'service_call' AND c.status <> 'cancelled' AND c.id <> d.id
        AND (c.order_id = d.order_id OR EXISTS (SELECT 1 FROM service_tickets t WHERE t.id = c.ticket_id AND t.order_id = d.order_id))
        AND (c.job_date IS NULL OR c.job_date >= d.job_date)
      WHERE d.id = ANY($1::int[]) AND d.order_id IS NOT NULL`, [ids]);

  const done = stops.map((s) => {
    const people = crew.filter((c) => c.id === s.id);
    let wages = null; let basis;
    if (s.pay != null) { wages = c2(s.pay); basis = 'stop pay'; }
    else if (s.minutes > 0 && s.minutes <= MAX_SHIFT_HOURS * 60 && people.length && people.every((x) => x.owner || x.rate > 0)) {
      wages = c2(people.reduce((a, x) => a + (x.owner ? 0 : x.rate), 0) * (s.minutes / 60));
      basis = `${s.minutes} min at the door`;
    }
    const mine = calls.filter((c) => c.stop === s.id);
    let callback = 0; let unpriced = 0;
    for (const c of mine) {
      const cost = c.pay != null ? c.pay : (c.hours > 0 && c.rate != null ? c.hours * c.rate : null);
      if (cost == null) unpriced += 1;
      callback += (cost || 0) - n(c.charge);
    }
    const net = wages == null || !s.revenueKnown ? null : c2(s.revenue - wages - callback);
    return { ...s, wages, basis, callbacks: mine.length, callbackCost: c2(callback), unpriced, net };
  });

  const known = done.filter((d) => d.net != null).sort((a, b) => a.net - b.net);
  const unknown = done.length - known.length;
  const losing = known.filter((d) => d.net < 0).length;
  const t = rep.totals;
  return {
    headline: `${p.from} to ${p.to}: deliveries ${t.profit < 0 ? 'lost' : 'made'} ${money(Math.abs(t.profit))} after driver pay, truck and fuel. ${losing} of ${known.length} stops I can price lost money at the door.`,
    rows: top(known.map((d) => `${d.jobNumber} ${d.customerName || ''}${d.status === 'failed' ? ' (failed)' : ''}: charged ${money(d.revenue)}, wages ${money(d.wages)} (${d.basis})${d.callbacks ? `, ${plural(d.callbacks, 'callback')} ${money(d.callbackCost)}${d.unpriced ? ' or more' : ''}` : ''} = ${money(d.net)}.`)),
    period: { charged: t.revenue, stopPay: t.driverPay, clockedWages: t.labour, truck: t.truck, fuel: t.gas, otherCosts: t.otherCost, left: t.profit },
    cannotPrice: unknown,
    notAllocated: `Fuel (${money(t.gas)}), truck (${money(t.truck)}) and driving time between stops are not split per stop. They are only in the period total.${unknown ? ` ${plural(unknown, 'stop')} had no charge, no times or no pay rate, so no figure.` : ''} A service call counts as a callback only when it is tied to the same order. This does not include profit on the appliance.`,
    shiftsNotCounted: t.unpricedShifts || 0, ...p
  };
}

// ── 15. Who should leave a bigger deposit ───────────────────────────────────
async function payerScore(input) {
  const { rows } = await query(
    `SELECT i.number, i.name, i.email, i.status, i.total::float AS total,
            COALESCE((SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id), 0)::float AS paid,
            (SELECT p.amount::float FROM invoice_payments p WHERE p.invoice_id = i.id ORDER BY p.paid_at, p.id LIMIT 1) AS first,
            (COALESCE(i.due_date, (o.delivered_at ${TZ})::date))::text AS due,
            (SELECT (MAX(p.paid_at) ${TZ})::date::text FROM invoice_payments p WHERE p.invoice_id = i.id) AS last_paid,
            (SELECT COUNT(*)::int FROM invoice_refunds r WHERE r.invoice_id = i.id) AS refunds
       FROM invoices i LEFT JOIN orders o ON o.id = i.order_id
      WHERE COALESCE(i.channel,'manual') <> 'web' AND i.created_at > now() - interval '365 days'`);
  const today = torontoToday();
  const people = new Map();
  for (const r of rows) {
    const key = String(r.email || '').trim().toLowerCase() || String(r.name || '').trim().toLowerCase();
    if (!key) continue;
    if (!people.has(key)) people.set(key, { name: r.name || r.email, email: r.email || '', sales: 0, late: 0, worst: 0, owingLate: 0, cancelled: 0, refunded: 0, judged: 0 });
    const x = people.get(key);
    if (r.status === 'void') { if (r.paid > 0) { x.sales += 1; x.cancelled += 1; } continue; }
    x.sales += 1;
    if (r.refunds) x.refunded += 1;
    if (!r.due || r.status === 'refunded') continue;
    const owing = c2(r.total - r.paid);
    const settled = r.status === 'paid' || owing <= 0.01;
    if (settled && !r.last_paid) continue;
    if (!settled && r.due >= today) continue;
    x.judged += 1;
    const days = dayDiff(r.due, settled ? r.last_paid : today);
    if (days > 2) {
      x.late += 1; x.worst = Math.max(x.worst, days);
      if (!settled) x.owingLate = c2(x.owingLate + owing);
    }
  }
  const score = (x) => (x.owingLate > 0 ? 100 : 0) + x.late * 20 + x.cancelled * 15 + x.refunded * 5 + Math.min(x.worst, 60) / 3;
  const line = (x) => [
    `${x.name}: ${plural(x.sales, 'sale')}`,
    x.owingLate ? `${money(x.owingLate)} late now` : null,
    x.late ? `paid late ${x.late} of ${x.judged}, worst ${plural(x.worst, 'day')}` : (x.judged ? `on time ${x.judged} of ${x.judged}` : 'nothing to judge yet'),
    x.cancelled ? `${x.cancelled} cancelled after paying` : null,
    x.refunded ? `${x.refunded} with a refund` : null
  ].filter(Boolean).join(', ') + '.';

  const who = String(input.who || '').trim().toLowerCase();
  if (who) {
    const hits = [...people.values()].filter((x) => `${x.name} ${x.email}`.toLowerCase().includes(who));
    if (!hits.length) return { headline: `I have no invoice for "${input.who}" in the last year, so there is no history to judge.`, rows: [] };
    const bad = hits.some((x) => x.owingLate > 0 || x.late || x.cancelled);
    return {
      headline: hits.length > 1 ? `${hits.length} customers match. Which one?` : bad ? `Ask ${hits[0].name} for a bigger deposit.` : `Nothing in ${hits[0].name}'s history calls for a bigger deposit.`,
      rows: top(hits.map(line)),
      note: 'From their own invoices in the last year. Late means more than two days past the due date, or past delivery when there is no due date.'
    };
  }
  const worst = [...people.values()].filter((x) => x.owingLate > 0 || x.late || x.cancelled).sort((a, b) => score(b) - score(a));
  return {
    headline: worst.length ? `${plural(worst.length, 'customer')} should leave a bigger deposit next time.` : 'No customer with a due date or delivery on record has paid late or cancelled in the last year.',
    rows: top(worst.map(line)),
    note: 'From each customer\'s own invoices in the last year. Late means more than two days past the due date, or past delivery when there is no due date. Web checkouts are left out. One late sale is thin evidence.'
  };
}

// ── 16. Payments worth checking ─────────────────────────────────────────────
// A bank description with no person in it cannot disagree with a name.
const notAName = (s) => !String(s || '').trim() || /\*|e-?\s?(tfr|transfer)|interac|deposit/i.test(s);
// A typed reference: six or more characters with at least four digits, not a date.
export function referencesIn(note) {
  const text = String(note || '').replace(/\d{4}-\d{2}-\d{2}/g, ' ').replace(/\b(INV|BB|RS|SC)-?\d+\b/gi, ' ').replace(/bank deposit #\d+/gi, ' ');
  return [...new Set((text.match(/\b[A-Za-z0-9]{6,}\b/g) || []).filter((t) => (t.match(/\d/g) || []).length >= 4).map((t) => t.toUpperCase()))];
}

// Each returns [{ key, text }].
async function duplicateReferences(since) {
  const out = [];
  const { rows } = await query(
    `SELECT p.id, p.note, p.amount::float AS amount, i.number FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id
      WHERE p.note IS NOT NULL AND i.status <> 'void' AND p.paid_at > $1::date - 90`, [since]);
  const recent = new Set((await query(`SELECT id FROM invoice_payments WHERE paid_at > $1::date`, [since])).rows.map((r) => r.id));
  const by = new Map();
  for (const r of rows) for (const ref of referencesIn(r.note)) by.set(ref, [...(by.get(ref) || []), r]);
  for (const [ref, list] of by) {
    if (list.length < 2 || !list.some((r) => recent.has(r.id))) continue;
    out.push({ key: `ref:${ref}:${list.map((r) => r.id).sort().join(',')}`, text: `Reference ${ref} is on ${plural(list.length, 'payment')}: ${list.slice(0, 4).map((r) => `${r.number} ${money(r.amount)}`).join(', ')}. Worth checking.` });
  }
  const { rows: sup } = await query(
    `SELECT upper(regexp_replace(invoice_number, '[^A-Za-z0-9]', '', 'g')) AS ref, string_agg(id::text, ',' ORDER BY id) AS ids,
            string_agg(COALESCE(vendor,'?') || ' ' || COALESCE(total::text,'?'), '; ' ORDER BY id) AS who, COUNT(*)::int AS n
       FROM purchase_invoices WHERE length(regexp_replace(COALESCE(invoice_number,''), '[^A-Za-z0-9]', '', 'g')) >= 4
      GROUP BY 1 HAVING COUNT(*) > 1 AND MAX(created_at) > $1::date`, [since]);
  for (const r of sup) out.push({ key: `sup:${r.ref}:${r.ids}`, text: `Supplier invoice ${r.ref} is recorded ${r.n} times (${r.who}). Worth checking it is not paid twice.` });
  return out;
}

async function quickRefunds(since) {
  const { rows } = await query(
    `SELECT r.id, i.number, i.name, r.amount::float AS amount, r.created_by,
            ((r.created_at ${TZ})::date - (p.paid_at ${TZ})::date)::int AS days, p.method
       FROM invoice_refunds r JOIN invoices i ON i.id = r.invoice_id
       JOIN LATERAL (SELECT paid_at, method FROM invoice_payments x WHERE x.invoice_id = r.invoice_id AND x.paid_at <= r.created_at
                      ORDER BY x.paid_at DESC LIMIT 1) p ON true
      WHERE r.created_at > $1::date AND r.created_at - p.paid_at <= interval '48 hours'
      ORDER BY r.amount DESC`, [since]);
  return rows.map((r) => ({ key: `refund:${r.id}`, text: `${r.number} ${r.name || ''}: ${money(r.amount)} refunded ${r.days === 0 ? 'the same day as' : `${plural(r.days, 'day')} after`} a ${r.method} payment${r.created_by ? `, entered by ${r.created_by}` : ''}. Worth checking.` }));
}

async function nameMismatches(since) {
  const { rows } = await query(
    `SELECT d.id, d.sender, d.amount_cents, d.matched_ref, COALESCE(i.name, o.name) AS customer
       FROM bank_deposits d
       LEFT JOIN invoice_payments p ON p.id = d.matched_payment_id
       LEFT JOIN invoices i ON i.id = p.invoice_id OR (d.matched_payment_id IS NULL AND i.number = d.matched_ref)
       LEFT JOIN orders o ON o.order_number = d.matched_ref
      WHERE d.status = 'matched' AND d.received_on > $1::date`, [since]);
  let unnamed = 0;
  const out = [];
  for (const r of rows) {
    if (notAName(r.sender)) { unnamed += 1; continue; }
    if (!r.customer || /walk-?in/i.test(r.customer) || sameName(r.sender, r.customer)) continue;
    out.push({ key: `name:d${r.id}`, text: `${money(r.amount_cents / 100)} from ${r.sender} is matched to ${r.matched_ref} for ${r.customer}. Worth checking; family or a business account often pays.` });
  }
  // E-transfers the Manager set aside because the name differed. The table is made on first use.
  const has = (await query(`SELECT to_regclass('manager_payments') IS NOT NULL AS x`)).rows[0].x;
  if (has) {
    const { rows: flagged } = await query(
      `SELECT id, sender, amount_cents, invoice_number FROM manager_payments
        WHERE resolved_at IS NULL AND status ILIKE '%name_mismatch%' AND COALESCE(received_at, created_at) > $1::date`, [since]);
    for (const r of flagged) out.push({ key: `name:m${r.id}`, text: `${money(r.amount_cents / 100)} e-transfer from ${r.sender} fits ${r.invoice_number || 'an invoice'} but the name differs. Not applied. Worth checking.` });
  }
  return { out, unnamed };
}

async function unbacked(ctx, today) {
  const run = ctx.unbacked || (await import('./manager-payments')).unbackedEtransfers;
  const r = await run({ days: 10 });
  if (!r.ok) throw new Error(r.reason);
  return r.entries.filter((e) => e.date && e.date < today)
    .map((e) => ({ key: `nobank:${e.invoice}:${e.amount}:${e.date}`, text: `${e.invoice} ${e.customer || ''}: ${money(e.amount)} e-transfer entered ${e.date} with no bank email behind it. Worth checking.` }));
}

async function oddPayments(input, ctx) {
  const today = todayOf(ctx);
  const days = Math.min(Math.max(Math.round(n(input.days)) || 30, 1), 90);
  const since = addDays(today, -days);
  const notRead = [];
  const attempt = async (label, fn, fallback) => {
    try { return await fn(); } catch (e) { console.error(`odd_payments: ${label}`, e?.message || e); notRead.push(`${label} (${String(e?.message || e).slice(0, 100)})`); return fallback; }
  };
  const noBank = await attempt('e-transfers against the bank emails', () => unbacked(ctx, today), []);
  const dup = await attempt('payment references', () => duplicateReferences(since), []);
  const quick = await attempt('refunds', () => quickRefunds(since), []);
  const names = await attempt('e-transfer names', () => nameMismatches(since), { out: [], unnamed: 0 });
  if (notRead.length === 4) return { error: `I could not check payments at all: ${notRead.join('; ')}.` };
  const all = [...noBank, ...dup, ...names.out, ...quick];
  const blind = notRead.length ? ` I could NOT check ${notRead.map((x) => x.split(' (')[0]).join(' or ')}.` : '';
  return {
    headline: `${all.length ? `${plural(all.length, 'payment pattern')} worth checking.` : 'Nothing odd in what I could check.'}${blind}`,
    rows: top(all.map((x) => x.text)), more: Math.max(0, all.length - MAX_ROWS), notRead,
    note: `References, names and refunds cover ${days} days. Bank emails only reach back about 10 days.${names.unnamed ? ` ${plural(names.unnamed, 'matched deposit')} had no sender name to compare.` : ''} None of this says anyone did anything wrong.`
  };
}

// ── 17. Break even today ────────────────────────────────────────────────────
const hourOf = (d) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(d));
const clock = (h) => `${((h + 11) % 12) + 1} ${h < 12 ? 'a.m.' : 'p.m.'}`;
const avg = (list, f) => (list.length ? list.reduce((a, r) => a + f(r), 0) / list.length : 0);

async function breakEven(input, ctx) {
  const now = nowOf(ctx);
  const today = todayOf(ctx);
  const [mine, past] = await Promise.all([
    dailyPnl({ from: today, to: today, asOf: now.toISOString() }),
    dailyPnl({ from: addDays(today, -28), to: addDays(today, -1) })
  ]);
  const t = mine.rows[0];
  if (!t) return { error: 'I could not work out today.' };
  const same = past.rows.filter((r) => weekdayName(r.day) === weekdayName(today));
  const usualRunning = c2(avg(same, (r) => r.staffWages + r.deliveryCost));
  const running = c2(Math.max(t.staffWages + t.deliveryCost, usualRunning));
  const need = c2(t.overhead + running);
  if (!(need > 0)) return { error: 'There is no cost on record for today or this weekday, so I cannot say what breaking even is. Add the running costs on the Costs page.' };
  const got = c2(t.income);
  const pct = Math.max(0, Math.round((got / need) * 100));

  let when = null;
  if (got < need) {
    // How the day's sales usually arrive, hour by hour, over the last four weeks.
    const { rows: hours } = await query(
      `SELECT EXTRACT(HOUR FROM (o.created_at ${TZ}))::int AS h, SUM(o.total - COALESCE(o.hst,0))::float AS v FROM orders o
        WHERE ${SALE('o')} AND (o.created_at ${TZ})::date BETWEEN $1::date AND $2::date GROUP BY 1`, [addDays(today, -28), addDays(today, -1)]);
    const all = hours.reduce((a, r) => a + r.v, 0);
    const usualIncome = avg(same, (r) => r.income);
    if (all > 0 && usualIncome > 0) {
      const upTo = (h) => hours.filter((r) => r.h <= h).reduce((a, r) => a + r.v, 0) / all;
      const h0 = hourOf(now);
      for (let h = h0 + 1; h <= 23; h += 1) {
        if (got + usualIncome * (upTo(h) - upTo(h0)) >= need) { when = h + 1 > 23 ? 23 : h + 1; break; }
      }
      when = when === null ? 'not today' : when;
    }
  }
  const headline = got >= need
    ? `Today has broken even: ${money(got)} made against ${money(need)} of cost, ${money(got - need)} over.`
    : `${pct}% covered: ${money(got)} of ${money(need)}. ${when === null ? 'There is not enough history to say when.' : when === 'not today' ? 'On the usual pace it does not break even today.' : `On the usual pace, around ${clock(when)}.`}`;
  return {
    headline, covered: got, need, percent: pct,
    rows: [
      `Overhead for today: ${money(t.overhead)} (from the cost list).`,
      `Wages and delivery: ${money(t.staffWages + t.deliveryCost)} so far; ${usualRunning ? `a usual ${weekdayName(today)} is ${money(usualRunning)}` : `no ${weekdayName(today)} history`}. I used ${money(running)}.`,
      `Made so far: ${money(t.productProfit)} profit on units, ${money(t.deliveryIncome)} delivery income${t.marketplaceIncome ? `, ${money(t.marketplaceIncome)} marketplace` : ''}.`,
      ...mine.warnings.slice(0, 4)
    ],
    note: 'The time is a rough guess from the last four weeks, not a promise. Costs not on the cost list are not in it.'
  };
}

// ── The tool ────────────────────────────────────────────────────────────────
const REPORTS = {
  what_if: whatIf, pay_order: payOrder, profit_leak: profitLeak, job_profit: jobProfit,
  payer_score: payerScore, odd_payments: oddPayments, break_even: breakEven
};

export const TOOLS_MONEYQ = [{
  name: 'money_insight',
  description: 'Money questions from the records, read only. what_if (can I afford it; amount, date), pay_order, profit_leak, job_profit, payer_score (who), odd_payments, break_even. Say the headline first.',
  input_schema: {
    type: 'object',
    properties: {
      report: { type: 'string', enum: Object.keys(REPORTS) },
      amount: { type: 'number', description: 'what_if: the cost' },
      date: { type: 'string', description: 'what_if: YYYY-MM-DD, a weekday, today or tomorrow' },
      days: { type: 'number', description: 'profit_leak, job_profit, odd_payments: how many days back' },
      from: { type: 'string', description: 'YYYY-MM-DD' },
      to: { type: 'string', description: 'YYYY-MM-DD' },
      who: { type: 'string', description: 'payer_score: one customer' }
    },
    required: ['report']
  }
}];
export const NAMES_MONEYQ = new Set(TOOLS_MONEYQ.map((t) => t.name));
export const GATED_MONEYQ = [];
export async function readBackMONEYQ(name) { return name; }

export async function runToolMONEYQ(name, input = {}, ctx = {}, said) {
  if (!NAMES_MONEYQ.has(name)) return { error: 'Unknown tool.' };
  const report = Object.hasOwn(REPORTS, input.report) ? REPORTS[input.report] : null;
  if (!report) return { error: 'Which money question?' };
  if (!hasDb()) return { error: 'I cannot reach the records.' };
  try {
    return await report(input, ctx || {});
  } catch (e) {
    console.error(`money_insight ${input.report} failed`, e?.message || e);
    return { error: `I could not read the records for that, so I have no answer: ${String(e?.message || e).slice(0, 150)}` };
  }
}

// ── The automatic jobs ──────────────────────────────────────────────────────
export const JOBS_BRAINMONEY = {
  brain_profit_leak: { label: 'Weekly: money quietly lost, only when it is a lot', audience: 'owner', defaultOn: true, hours: [9, 13], cap: 1, weekday: 'Mon' },
  brain_odd_payments: { label: 'Payment patterns worth checking (references, names, quick refunds)', audience: 'owner', defaultOn: true, hours: [9, 12], cap: 1 }
};

// What counts as "a lot" in one week.
export const LEAK_MIN = 500;
export const LEAK_PCT = 5;
export const UNDER_COST_MIN = 100;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mark = (k) => createHash('sha1').update(String(k)).digest('base64url').slice(0, 10);

// Each problem once: a sent ref is the list of what was in it.
async function digest(job, problems, { subject, intro = '', link }) {
  if (!problems.length) return [];
  let said = new Set();
  try {
    said = new Set((await query('SELECT ref FROM manager_auto_sends WHERE job = $1', [job])).rows.flatMap((r) => String(r.ref).split('.')));
  } catch (e) {
    if (!/does not exist/i.test(e?.message || '')) throw e;
  }
  const fresh = problems.filter((p) => !said.has(mark(p.key))).slice(0, 25);
  if (!fresh.length) return [];
  const title = typeof subject === 'function' ? subject(fresh.length) : subject;
  return [{
    ref: fresh.map((p) => mark(p.key)).join('.'), channel: 'email', to: SERVICE_EMAIL, subject: title, label: title,
    body: fresh.map((p) => p.text).join('\n'),
    html: `${intro ? `<p>${esc(intro)}</p>` : ''}<ul>${fresh.map((p) => `<li>${esc(p.text)}</li>`).join('')}</ul><p><a href="${SITE_URL}${link}">Open it</a></p>`
  }];
}
const unread = (what, e, today) => {
  console.error(`manager-brain-money: ${what} unreadable`, e?.message || e);
  return { key: `unread:${what}:${today.slice(0, 7)}`, text: `I could not check ${what} (${String(e?.message || e).slice(0, 150)}). Do not read that as all fine.` };
};

async function leakPlan(ctx = {}) {
  const today = todayOf(ctx);
  const p = { from: addDays(today, -7), to: addDays(today, -1) };
  let x;
  try { x = await leakFigures(p); } catch (e) {
    return digest('brain_profit_leak', [unread('where money went last week', e, today)], { subject: 'I could not check last week\'s money', link: '/admin/dashboard' });
  }
  const sum = c2(x.discounts.amount + x.belowCost.amount + x.refunds.amount);
  const big = (sum >= LEAK_MIN && sum >= (x.sales * LEAK_PCT) / 100) || x.belowCost.amount >= UNDER_COST_MIN;
  if (!big) return [];
  const rows = leakRows(x);
  return digest('brain_profit_leak', [{ key: `week:${p.from}`, text: `${p.from} to ${p.to}: ${money(sum)} in discounts, under-cost sales and refunds on ${money(x.sales)} of sales.` },
    ...rows.map((text, i) => ({ key: `week:${p.from}:${i}`, text }))], { subject: `Money that slipped away last week: ${money(sum)}`, link: '/admin/dashboard' });
}

// Unbacked e-transfers and payments entered twice already have their own alert
// (money_double_payment), so they are not repeated here.
async function oddPlan(ctx = {}) {
  const today = todayOf(ctx);
  const since = addDays(today, -14);
  const problems = [];
  for (const [label, fn] of [
    ['payment references', () => duplicateReferences(since)],
    ['e-transfer names', async () => (await nameMismatches(since)).out],
    ['refunds', () => quickRefunds(since)]
  ]) {
    try { problems.push(...await fn()); } catch (e) { problems.push(unread(label, e, today)); }
  }
  return digest('brain_odd_payments', problems, {
    subject: (k) => `Payments worth checking: ${k}`, intro: 'Patterns only. Each may have a normal explanation.', link: '/admin/payments-in'
  });
}

export const PLANS_BRAINMONEY = { brain_profit_leak: leakPlan, brain_odd_payments: oddPlan };
