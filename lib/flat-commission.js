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
//  · Per-sale amount: to the rep whose LEAD it was. Day total: to the rep who
//    CLOSED. Both only for sales made on or after that rep's start date.
import { hasDb, query } from './db';
import { SALE } from './analytics';
import { ensureRepColumns, listReps } from './reps';
import { repKey, leadOwner } from './rep-match';
import { flatReps, flatKeyFor } from './flat-plan';
import { getTiers } from './sales-commission';
import { tieredCommission, nextTier } from './commission-tiers';
import { perSaleCommission, monthlyBonus, PER_SALE_TIERS, MONTHLY_BONUS, MONTHLY_BONUS_AT } from './flat-commission-rules';

const TZ = "AT TIME ZONE 'America/Toronto'";
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

async function salesSince(from) {
  const { rows } = await query(
    `SELECT o.id, o.order_number, o.email, o.name, o.sales_rep, to_jsonb(o)->>'lead_by' AS lead_by,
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
    s.lead = leadOwner(repKey(s.lead_by), names);
  }

  const build = (key) => {
    const { name, startDate } = enrolled[key];
    const since = sales.filter((s) => s.day >= startDate);

    // Per-sale: own leads, one per customer per day.
    const groups = new Map();
    for (const s of since.filter((x) => x.lead === key)) {
      const k = `${customerKey(s)}|${s.day}`;
      const g = groups.get(k) || { day: s.day, paidDay: '', paid: true, amount: 0, numbers: [], customer: s.name || s.email || '', closer: s.sales_rep || '' };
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
    const daily = r2(days.reduce((a, d) => a + d.commission, 0));
    const bonus = monthlyBonus(ownCollected);
    const todayTotal = byDay.get(clock.today) || 0;
    return {
      key, name, startDate,
      perSale, daily, bonus, total: r2(perSale + daily + bonus),
      ownCollected, sales: counted, days,
      waiting: waiting.map((g) => ({ ...g })), waitingCommission: r2(waiting.reduce((a, g) => a + g.commission, 0)),
      today: { total: todayTotal, ...(({ pct, commission }) => ({ pct, commission }))(tieredCommission(todayTotal, tiers)), next: nextTier(todayTotal, tiers) }
    };
  };

  return {
    ...base, tiers,
    me: mine && enrolled[mine] ? build(mine) : null,
    team: all ? keys.map(build).sort((a, b) => b.total - a.total) : null
  };
}
