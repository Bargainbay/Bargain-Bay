// THE profit figure. The Financial page, the Sales dashboard, the Monthly P&L and the finance report all read it
// here, so they cannot disagree (2026-12-07: November read -$594 on one page and +$6,294 on another).
//
//   net = sales before HST + scrap/other income - cost of the units sold - running costs - labour
//
//   sales     invoiced sales (orders), on the sale date. Delivery and client work are on those invoices.
//   costs     BEFORE HST (the tax comes back as a credit), in the month the bill is FOR (expense_for_month),
//             not the day it was paid. Money that only moved (stock, owner draws, loans, CRA, paybacks) is out.
//   rent      by the day.
//   wages     when EARNED, not when sent (wagesEarned in lib/payroll-week.js). Contractor and commission
//             payments count when paid.
//   carriers  a carrier's bill is judged against a month, never a day or a week (callers drop `carrier` lines).
//
// Read-only. Admin figures only.
import { query, hasDb } from './db';
import { torontoToday, round2 } from './constants';
import { ensureFinanceSchema } from './finance';
import { ensureBankActivitySchema } from './bank-activity';
import { ensureForMonthSchema } from './for-month';
import { consignedSkus, preTaxCostSql } from './consignment';
import { isMoneyOnly } from './supplier-payments';
import { spreadRent, isRent, isCarrier } from './rent-spread';
import { wagesEarned } from './payroll-week';
import { laborCostBetween } from './payroll';

const TZ = "AT TIME ZONE 'America/Toronto'";
// Same rule as lib/analytics.js (test/sale-predicate.test.mjs keeps the copies identical).
const SALE = (t = 'o') => `(
  ${t}.status IN ('confirmed','ready','out_for_delivery','delivered')
  OR (${t}.status = 'pending_payment'
      AND EXISTS (SELECT 1 FROM invoices bi
                   WHERE bi.order_id = ${t}.id AND bi.status IN ('open','partial')))
)`;
const n = (v) => Number(v || 0);
const next = (iso) => { const t = new Date(`${iso}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10); };
const lastOf = (m) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10); };

/** Expense categories that are not a running cost. */
export function notOperatingCost(category) {
  const c = String(category || '').trim().toLowerCase();
  return c.startsWith('owner draw') || c.startsWith('loan repayment') || isMoneyOnly(c);
}
export const isWagePayment = (category) => /wage|payroll|subcontract/i.test(String(category || ''));
export const isLabour = (category) => /wage|payroll|subcontract|contractor|commission|piece work/i.test(String(category || ''));
export const EARNED = 'Wages earned';
// Counted, but worth a human look: a deposit that comes back, or a refund already taken off sales, is not a cost.
const doubtful = (category, amount) => /hold|deposit|^\s*refund\s*$/i.test(category) || (/^\s*other\s*$/i.test(category) && amount >= 500);

// A bill's day: where it was paid, unless it is for another month - then the nearest edge of that month.
export function bucketDay(paidDay, forMonth) {
  if (!forMonth || forMonth === paidDay.slice(0, 7)) return paidDay;
  return forMonth < paidDay.slice(0, 7) ? lastOf(forMonth) : `${forMonth}-01`;
}

/**
 * Every cost that counts between two days (inclusive).
 * lines: [{ id, day, paidDay, category, vendor, amount, labour, carrier }]
 * `carrier` lines are judged by the month, never a day or week.
 */
export async function costBook(from, to, { today = torontoToday() } = {}) {
  await ensureFinanceSchema();
  await ensureForMonthSchema();
  const first = `${from.slice(0, 7)}-01`;
  const last = lastOf(to.slice(0, 7));
  const { rows } = await query(
    `SELECT e.id, to_char(e.incurred_on,'YYYY-MM-DD') AS paid_day, COALESCE(NULLIF(btrim(e.category),''),'Other') AS category,
            COALESCE(NULLIF(e.payee_override,''), NULLIF(e.payee,''), e.vendor, '') AS vendor,
            e.amount, e.tax, to_char(f.for_month,'YYYY-MM') AS for_month
       FROM expenses e LEFT JOIN expense_for_month f ON f.expense_id = e.id
      WHERE e.recurring_id IS NULL
        AND (e.incurred_on BETWEEN $1::date AND $2::date OR f.for_month BETWEEN $1::date AND $2::date)`, [first, last]);

  const lines = [];
  const rent = new Map();
  const meta = { people: [], sent: [], wagesSent: 0, wagesSentByDay: new Map(), rentPaid: 0, noTax: { count: 0, total: 0 }, check: [], leftOut: new Map() };
  for (const r of rows) {
    const amount = n(r.amount);
    const day = bucketDay(r.paid_day, r.for_month);
    const inRange = day >= from && day <= to;
    if (notOperatingCost(r.category)) {
      if (inRange) meta.leftOut.set(r.category, round2((meta.leftOut.get(r.category) || 0) + amount));
      continue;
    }
    if (isRent(r.category)) {
      const month = day.slice(0, 7);
      const k = `${month}|${r.category}`;
      rent.set(k, { month, category: r.category, amount: (rent.get(k)?.amount || 0) + amount });
      if (inRange) meta.rentPaid = round2(meta.rentPaid + amount);
      continue;
    }
    if (!inRange) continue;
    if (isWagePayment(r.category)) {
      // Money sent. What counts is what was EARNED, added below.
      meta.wagesSent = round2(meta.wagesSent + amount);
      meta.wagesSentByDay.set(day, round2((meta.wagesSentByDay.get(day) || 0) + amount));
      meta.sent.push({ day: r.paid_day, vendor: r.vendor, amount });
      continue;
    } else if (r.tax == null && !isLabour(r.category)) {
      meta.noTax.count += 1; meta.noTax.total = round2(meta.noTax.total + amount);
    }
    if (doubtful(r.category, amount)) meta.check.push({ day: r.paid_day, category: r.category, vendor: r.vendor, amount });
    lines.push({ id: r.id, day, paidDay: r.paid_day, category: r.category, vendor: r.vendor, amount, labour: isLabour(r.category), carrier: isCarrier(r.category), noTax: r.tax == null && !isLabour(r.category) });
  }

  const end = to < today ? to : today;
  // Rent: a day's share is the month so far less the month up to the day before, so days add back to the cent.
  const months = [...rent.values()];
  for (let d = from; d <= end; d = next(d)) {
    const mine = months.filter((m) => m.month === d.slice(0, 7));
    if (!mine.length) continue;
    const upTo = (stop) => new Map(spreadRent(mine, `${d.slice(0, 7)}-01`, stop, today).map((x) => [x.category, x.amount]));
    const now = upTo(next(d)), before = upTo(d);
    for (const [category, v] of now) {
      const amount = round2(v - (before.get(category) || 0));
      if (amount) lines.push({ id: null, day: d, paidDay: d, category, vendor: '', amount, labour: false, carrier: false });
    }
  }

  if (from <= end) {
    // Clocked hours, pay typed as owed, and people who never clock when paid (lib/payroll-week.js).
    const earned = await wagesEarned(from, end);
    meta.people = earned.people;
    for (const [day, amount] of earned.byDay) {
      if (amount) lines.push({ id: null, day, paidDay: day, category: EARNED, vendor: '', amount: round2(amount), labour: true, carrier: false });
    }
  }
  // The older piece-rate log is usually empty, so it is only asked day by day when the range has something.
  const piece = (a, b) => laborCostBetween(`date '${a}'`, `date '${b}'`).then((x) => x.total).catch(() => 0);
  if (from <= end && await piece(from, next(end))) {
    for (let d = from; d <= end; d = next(d)) {
      const amount = await piece(d, next(d));
      if (amount) lines.push({ id: null, day: d, paidDay: d, category: 'Piece work', vendor: '', amount, labour: true, carrier: false });
    }
  }
  return { lines, meta };
}

/**
 * The income side by day: Map day -> { sales, units, cogs, vendorTax, missing, missingSales, otherIncome }.
 * `units` is the appliance part of sales (less discounts and trade-ins); the rest is delivery and services.
 */
export async function incomeBook(from, to) {
  await ensureBankActivitySchema().catch(() => {});
  const consigned = [...(await consignedSkus())];
  const COST = preTaxCostSql('oi.sku', 'COALESCE(oi.cost, p.cost)', '$3');
  const days = new Map();
  const at = (day) => {
    if (!days.has(day)) days.set(day, { sales: 0, units: 0, cogs: 0, vendorTax: 0, missing: 0, missingSales: 0, otherIncome: 0 });
    return days.get(day);
  };
  const [sold, lines, other] = await Promise.all([
    query(
      `SELECT (o.created_at ${TZ})::date::text AS day,
              SUM(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)) AS sales, SUM(COALESCE(o.discount,0)) AS coupon
         FROM orders o WHERE ${SALE('o')} AND (o.created_at ${TZ})::date BETWEEN $1::date AND $2::date GROUP BY 1`, [from, to]),
    query(
      `SELECT (o.created_at ${TZ})::date::text AS day,
              COALESCE(SUM(oi.price) FILTER (WHERE COALESCE(oi.kind,'unit') IN ('unit','discount','trade_in')), 0) AS units,
              COALESCE(SUM(${COST}), 0) AS cogs,
              COALESCE(SUM(COALESCE(oi.cost, p.cost) - ${COST}), 0) AS vendor_tax,
              COUNT(*) FILTER (WHERE COALESCE(oi.kind,'unit') = 'unit' AND COALESCE(oi.cost, p.cost) IS NULL)::int AS missing,
              COALESCE(SUM(oi.price) FILTER (WHERE COALESCE(oi.kind,'unit') = 'unit' AND COALESCE(oi.cost, p.cost) IS NULL), 0) AS missing_sales
         FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN products p ON p.sku = oi.sku
        WHERE ${SALE('o')} AND oi.vendor_id IS NULL AND (o.created_at ${TZ})::date BETWEEN $1::date AND $2::date
        GROUP BY 1`, [from, to, consigned]),
    query(
      `SELECT to_char(activity_date,'YYYY-MM-DD') AS day, SUM(amount) AS v FROM bank_activity
        WHERE amount > 0 AND pending = false AND income_category = 'Scrap or other sale'
          AND activity_date BETWEEN $1::date AND $2::date GROUP BY 1`, [from, to]).catch(() => ({ rows: [] }))
  ]);
  for (const r of sold.rows) { const d = at(r.day); d.sales = round2(n(r.sales)); d.units = -round2(n(r.coupon)); }
  for (const r of lines.rows) {
    const d = at(r.day);
    d.units = round2(d.units + n(r.units)); d.cogs = round2(n(r.cogs)); d.vendorTax = round2(n(r.vendor_tax));
    d.missing = r.missing; d.missingSales = round2(n(r.missing_sales));
  }
  for (const r of other.rows) at(r.day).otherIncome = round2(n(r.v));
  return days;
}
