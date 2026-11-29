// What the flat plan owes, derived from the sales on every read — nothing stored,
// so a refund or a correction shows at once.
//
// Rules:
//  · A sale is an order that counts as revenue, at its BEFORE-TAX total (delivery
//    included, marketplace sellers' items excluded).
//  · It counts only once PAID IN FULL, on the Toronto day it was paid off. An
//    open or part-paid invoice is listed as waiting and pays nothing yet.
//  · A refunded or cancelled sale does not count; a partly refunded one counts
//    what is left.
//  · The same customer on the same day is ONE sale for the per-sale amount, so
//    splitting an invoice earns nothing extra. It waits until all of it is paid.
//  · Per-sale amount: to the rep whose LEAD it was — named as "sent by" on the
//    sale, or, when nobody is named, the owner of that customer account. Day
//    total: to the rep who CLOSED. Both only for sales made on or after that
//    rep's start date.
//  · A `perSaleOnly` rep gets no day total from this plan; their daily figure
//    shown here is read from their own plan (lib/sales-commission). The monthly
//    bonus is theirs like anyone's (owner, 2026-11-28).
import { hasDb, query } from './db';
import { SALE } from './analytics';
import { ensureRepColumns, listReps } from './reps';
import { repKey, leadOwner } from './rep-match';
import { flatReps, flatKeyFor } from './flat-plan';
import { getTiers, repPlan, history } from './sales-commission';
import { tieredCommission, nextTier } from './commission-tiers';
import { perSaleCommission, monthlyBonus, PER_SALE_TIERS, MONTHLY_BONUS, MONTHLY_BONUS_AT } from './flat-commission-rules';

const TZ = "AT TIME ZONE 'America/Toronto'";
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

async function salesSince(from) {
  const { rows } = await query(
    `SELECT o.id, o.order_number, o.email, o.name, o.sales_rep, to_jsonb(o)->>'lead_by' AS lead_by,
            to_char(o.created_at ${TZ}, 'YYYY-MM-DD HH12:MI AM') AS at, extract(epoch FROM o.created_at)::float8 AS ts,
            (SELECT lower(c.owner_email) FROM customers c
              WHERE c.owner_email IS NOT NULL AND lower(c.email) = lower(o.email) ORDER BY c.id LIMIT 1) AS account_owner,
            to_char((o.created_at ${TZ})::date, 'YYYY-MM-DD') AS day,
            (o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0))::float8 AS amount,
            i.status AS invoice_status,
            to_char((COALESCE(i.paid_at,
                      (SELECT max(p.paid_at) FROM invoice_payments p WHERE p.invoice_id = i.id),
                      o.created_at) ${TZ})::date, 'YYYY-MM-DD') AS paid_day
       FROM orders o
       LEFT JOIN LATERAL (SELECT id, status, paid_at FROM invoices
                           WHERE order_id = o.id AND status <> 'void' ORDER BY id DESC LIMIT 1) i ON true
      WHERE ${SALE('o')} AND (o.created_at ${TZ})::date >= $1::date
      ORDER BY o.created_at, o.id`, [from]);
  return rows
    .filter((r) => r.invoice_status !== 'refunded' && Number(r.amount) > 0)
    .map((r) => ({
      ...r,
      amount: r2(r.amount),
      paid: r.invoice_status ? r.invoice_status === 'paid' : true
    }));
}

const customerKey = (s) => {
  const k = `${String(s.email || '').trim().toLowerCase()}|${repKey(s.name)}`;
  return k === '|' ? `order:${s.id}` : k;
};

/**
 * One month of the plan. `viewer` gets their own figures if they are on the plan;
 * `all` (admin) gets everybody on it.
 */
export async function flatCommission(viewer = null, { all = false, month = '' } = {}) {
  if (!hasDb()) return null;
  try { await ensureRepColumns(); } catch { /* read-only role */ }
  const enrolled = await flatReps();
  const clock = (await query(`SELECT to_char(now() ${TZ}, 'YYYY-MM-DD') AS today`)).rows[0];
  const ym = MONTH.test(month) ? month : clock.today.slice(0, 7);
  const mine = await flatKeyFor(viewer);
  const base = {
    ready: true, today: clock.today, month: ym,
    rules: { perSale: PER_SALE_TIERS, bonus: MONTHLY_BONUS, bonusAt: MONTHLY_BONUS_AT },
    me: null, team: all ? [] : null
  };
  const keys = all ? Object.keys(enrolled) : (mine ? [mine] : []);
  if (!keys.length) return { ...base, tiers: await getTiers() };

  const tiers = await getTiers();
  const from = keys.map((k) => enrolled[k].startDate).sort()[0];
  const [sales, team] = await Promise.all([salesSince(from), listReps()]);
  // Every name a "sent by" could mean, so a shared first name credits nobody.
  const names = [...new Set([...team.map(repKey), ...Object.keys(enrolled), ...sales.map((s) => repKey(s.sales_rep))].filter(Boolean))];
  for (const s of sales) {
    s.closer = repKey(s.sales_rep);
    // Somebody named on the sale wins, even if it is not a rep (that makes it a
    // company lead). Only an unnamed sale falls to whoever owns the account.
    s.lead = repKey(s.lead_by)
      ? leadOwner(repKey(s.lead_by), names)
      : (Object.keys(enrolled).find((k) => enrolled[k].email && enrolled[k].email === s.account_owner) || '');
  }

  // The daily figures of a per-sale-only rep come from their own plan.
  const ownPlan = new Map();
  for (const k of keys) {
    const { perSaleOnly, email } = enrolled[k];
    if (!perSaleOnly || !email) continue;
    try {
      const plan = await repPlan(email);
      if (plan) ownPlan.set(k, await history(email, clock.today, { plan }));
    } catch (e) { console.error('own plan failed', e.message); }
  }

  const build = (key) => {
    const { name, startDate, perSaleOnly = false } = enrolled[key];
    const since = sales.filter((s) => s.day >= startDate);

    // Per-sale: own leads, one per customer per day.
    const groups = new Map();
    for (const s of since.filter((x) => x.lead === key)) {
      const k = `${customerKey(s)}|${s.day}`;
      const g = groups.get(k) || { day: s.day, paidDay: '', paid: true, amount: 0, numbers: [], customer: s.name || s.email || '', closer: s.sales_rep || '', at: s.at, ts: s.ts };
      if (s.ts >= g.ts) { g.ts = s.ts; g.at = s.at; }
      g.amount = r2(g.amount + s.amount);
      g.numbers.push(s.order_number);
      g.paid = g.paid && s.paid;
      if (s.paid && s.paid_day > g.paidDay) g.paidDay = s.paid_day;
      groups.set(k, g);
    }
    const own = [...groups.values()].map((g) => ({ ...g, commission: perSaleCommission(g.amount) }));
    const counted = own.filter((g) => g.paid && g.paidDay.startsWith(ym)).sort((a, b) => (a.paidDay < b.paidDay ? 1 : -1));
    const waiting = own.filter((g) => !g.paid);

    // Day totals: everything they closed, by the day it was paid off.
    const byDay = new Map();
    for (const s of since.filter((x) => x.closer === key && x.paid)) byDay.set(s.paid_day, r2((byDay.get(s.paid_day) || 0) + s.amount));
    const days = [...byDay.entries()].filter(([d]) => d.startsWith(ym))
      .map(([day, total]) => { const t = tieredCommission(total, tiers); return { day, total, pct: t.pct, commission: t.commission }; })
      .sort((a, b) => (a.day < b.day ? 1 : -1));

    const ownCollected = r2(counted.reduce((a, g) => a + g.amount, 0));
    const perSale = r2(counted.reduce((a, g) => a + g.commission, 0));
    let dayRows = days, daily = r2(days.reduce((a, d) => a + d.commission, 0));
    let bonus = monthlyBonus(ownCollected);
    let todayTotal = byDay.get(clock.today) || 0;
    let todayDay = tieredCommission(todayTotal, tiers);
    if (perSaleOnly) {
      const h = ownPlan.get(key);
      dayRows = (h?.days || []).filter((d) => d.day.startsWith(ym))
        .map((d) => ({ day: d.day, total: d.net, pct: d.pct, commission: d.commission }))
        .sort((a, b) => (a.day < b.day ? 1 : -1));
      const adjusted = (h?.adjustments || []).filter((a) => a.at.startsWith(ym)).reduce((a, x) => a + x.amount, 0);
      daily = r2(dayRows.reduce((a, d) => a + d.commission, 0) + adjusted);
      todayTotal = h?.days.find((d) => d.day === clock.today)?.net || 0;
      todayDay = tieredCommission(todayTotal, h?.tiers || tiers);
    }

    // Every sale as it is entered: theirs (with what it pays) and the ones they
    // closed on somebody else's lead, so a lead left unmarked can be spotted.
    const feed = [
      ...own.map((g) => ({ ...g, mine: true })),
      ...since.filter((s) => s.closer === key && s.lead !== key).map((s) => ({
        numbers: [s.order_number], at: s.at, ts: s.ts, customer: s.name || s.email || '', amount: s.amount, paid: s.paid,
        closer: s.sales_rep || '', commission: 0, mine: false, leadBy: s.lead_by || ''
      }))
    ].sort((a, b) => b.ts - a.ts).slice(0, 25);

    return {
      key, name, startDate, perSaleOnly, feed,
      perSale, daily, bonus, total: r2(perSale + daily + bonus),
      ownCollected, sales: counted, days: dayRows,
      waiting: waiting.map((g) => ({ ...g })), waitingCommission: r2(waiting.reduce((a, g) => a + g.commission, 0)),
      today: {
        total: todayTotal, pct: todayDay.pct, commission: todayDay.commission, next: nextTier(todayTotal, tiers),
        perSale: r2(own.filter((g) => g.paid && g.paidDay === clock.today).reduce((a, g) => a + g.commission, 0))
      }
    };
  };

  return {
    ...base, tiers,
    me: mine && enrolled[mine] ? build(mine) : null,
    team: all ? keys.map(build).sort((a, b) => b.total - a.total) : null
  };
}
