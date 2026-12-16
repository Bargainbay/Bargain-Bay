// Did we make or lose money TODAY, as a whole operation.
//
// Built from pieces that already exist rather than a fourth opinion:
//   + product profit   what the units sold that day made over their cost
//   + delivery income  what deliveries brought in (dispatch's own figure)
//   - delivery costs   driver pay, driver hours, truck day rate, fuel (dispatch)
//   - staff wages      clock-in hours x rate (lib/team-clock.js)
//   - overhead         the cost list, each bill spread over the days it covers
//
// The delivery lines come straight from dispatch-money's profitReport, so this
// page and the Profit tab on the dispatch board agree to the cent.
//
// WHAT IS DELIBERATELY NOT HERE: the `expenses` ledger (bank/QuickBooks feed).
// It holds the same rent and hydro the cost list does; adding both would count
// every bill twice. The cost list is the day-by-day view; the P&L report stays
// the accountant's.
import { query, hasDb } from './db';
import { round2, torontoToday } from './constants';
import { consignedSkus, preTaxCostSql } from './consignment';
import { profitReport } from './dispatch-money';
import { staffLabourByDay } from './team-clock';
import { dailyShare, daysBetween } from './daily-cost-math';

const n = (v) => Number(v || 0);
const TZ = "AT TIME ZONE 'America/Toronto'";
// Same predicate as lib/pnl.js / lib/analytics.js -- see CLAUDE.md "SALE".
const SALE = `(
  o.status IN ('confirmed','ready','out_for_delivery','delivered')
  OR (o.status = 'pending_payment'
      AND EXISTS (SELECT 1 FROM invoices bi WHERE bi.order_id = o.id AND bi.status IN ('open','partial')))
)`;

export const MAX_DAYS = 92;

export async function listCosts({ includeInactive = false } = {}) {
  if (!hasDb()) return [];
  const { rows } = await query(
    `SELECT id, name, category, amount, frequency, starts_on::text AS starts_on,
            ends_on::text AS ends_on, note, active
       FROM recurring_costs ${includeInactive ? '' : 'WHERE active = true'}
      ORDER BY active DESC, category, name`);
  return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
}

// What the DELIVERIES billed, by kind of service, for stops that were completed.
// The same money the dispatch side counts as delivery income (a stop's billing is
// the sum of its sale's service lines), shown apart so the books say how much was
// charged for delivery, for installation, for haul-away -- not one lump. It is NOT
// added to anything: it explains `deliveryIncome`. Whatever part of that income it
// cannot account for (a fee typed straight onto a stop, a web checkout's delivery
// fee) comes back as `other`, so the parts always add to the whole.
async function serviceIncomeByDay(from, to) {
  try {
    const { rows } = await query(
      `SELECT j.job_date::text AS day,
              CASE WHEN oi.title ~* 'install' THEN 'install'
                   WHEN oi.title ~* 'haul[ -]?away' THEN 'haul'
                   WHEN oi.title ~* 'door|hand ?rail' THEN 'door'
                   WHEN oi.title ~* 'deliver' THEN 'delivery'
                   ELSE 'otherService' END AS bucket,
              COALESCE(SUM(oi.price), 0) AS amount
         FROM jobs j
         JOIN order_items oi ON oi.order_id = j.order_id AND oi.kind = 'service' AND oi.price > 0 AND oi.title NOT ILIKE 'credit card fee%'
        WHERE j.status = 'done' AND j.type NOT IN ('return_to_base','service_call','pickup') AND j.charge_amount IS NOT NULL
          AND j.job_date BETWEEN $1::date AND $2::date
        GROUP BY 1, 2`, [from, to]);
    const m = new Map();
    for (const r of rows) {
      const d = m.get(r.day) || { delivery: 0, install: 0, haul: 0, door: 0, otherService: 0 };
      d[r.bucket] = round2(d[r.bucket] + n(r.amount));
      m.set(r.day, d);
    }
    return m;
  } catch { return new Map(); }
}

async function productProfitByDay(from, to) {
  const consigned = [...(await consignedSkus())];
  const COST = preTaxCostSql('oi.sku', 'COALESCE(oi.cost, p.cost)', '$3');
  const lines = await query(
    `SELECT (o.created_at ${TZ})::date::text AS day,
            COALESCE(SUM(oi.price - ${COST}) FILTER (WHERE COALESCE(oi.kind,'unit') = 'unit' AND COALESCE(oi.cost, p.cost) IS NOT NULL), 0) AS profit,
            COALESCE(SUM(${COST}) FILTER (WHERE COALESCE(oi.kind,'unit') = 'unit' AND COALESCE(oi.cost, p.cost) IS NOT NULL), 0) AS cogs,
            COALESCE(SUM(oi.price) FILTER (WHERE COALESCE(oi.kind,'unit') = 'unit'), 0) AS sold,
            COALESCE(SUM(oi.price) FILTER (WHERE oi.kind IN ('discount','trade_in')), 0) AS credits,
            COUNT(*) FILTER (WHERE COALESCE(oi.kind,'unit') = 'unit' AND oi.sku IS NOT NULL AND COALESCE(oi.cost, p.cost) IS NULL)::int AS missing_cost,
            -- The tax inside a consigned unit's cost: left out of profit, but still paid to the vendor.
            COALESCE(SUM(COALESCE(oi.cost, p.cost) - ${COST}) FILTER (WHERE COALESCE(oi.kind,'unit') = 'unit' AND COALESCE(oi.cost, p.cost) IS NOT NULL), 0) AS vendor_tax
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       LEFT JOIN products p ON p.sku = oi.sku
      WHERE ${SALE} AND oi.vendor_id IS NULL AND (o.created_at ${TZ})::date BETWEEN $1::date AND $2::date
      GROUP BY 1`, [from, to, consigned]);
  // Coupon discounts that live on the order itself (storefront checkout). An
  // invoice-raised order carries its discount as a line instead and has this
  // zeroed, so the two cannot both apply.
  const coupons = await query(
    `SELECT (o.created_at ${TZ})::date::text AS day, COALESCE(SUM(COALESCE(o.discount,0)),0) AS d
       FROM orders o WHERE ${SALE} AND (o.created_at ${TZ})::date BETWEEN $1::date AND $2::date GROUP BY 1`, [from, to]);
  const cMap = new Map(coupons.rows.map((r) => [r.day, n(r.d)]));
  return new Map(lines.rows.map((r) => [r.day, {
    profit: round2(n(r.profit) + n(r.credits) - (cMap.get(r.day) || 0)),
    cogs: round2(n(r.cogs)),
    vendorTax: round2(n(r.vendor_tax)),
    missingCost: r.missing_cost
  }]));
}

// What the marketplace earned us each day: commission and fees on sellers' sales, recognised when the
// sale settles. Soft-fails to nothing — the marketplace tables may not exist.
async function marketplaceIncomeByDay(from, to) {
  try {
    const { rows } = await query(
      `SELECT (at ${TZ})::date::text AS day,
              COALESCE(-SUM(amount_cents) FILTER (WHERE kind IN ('commission','delivery_service_fee','insurance')), 0) / 100.0 AS income
         FROM vendor_ledger WHERE (at ${TZ})::date BETWEEN $1::date AND $2::date GROUP BY 1`, [from, to]);
    return new Map(rows.map((r) => [r.day, round2(n(r.income))]));
  } catch { return new Map(); }
}

export async function dailyPnl({ from, to, asOf = null } = {}) {
  const today = torontoToday();
  const end = /^\d{4}-\d{2}-\d{2}$/.test(to || '') ? to : today;
  let start = /^\d{4}-\d{2}-\d{2}$/.test(from || '') ? from : end;
  let days = daysBetween(start, end);
  if (days.length > MAX_DAYS) { days = days.slice(-MAX_DAYS); start = days[0]; }
  if (!hasDb()) return { from: start, to: end, today, rows: [], totals: {}, warnings: [] };

  const [product, delivery, staff, costs, mktIncome, svcIncome] = await Promise.all([
    productProfitByDay(start, end),
    profitReport({ from: start, to: end, group: 'day', asOf }),
    staffLabourByDay(start, end, { asOf }),
    listCosts(),
    marketplaceIncomeByDay(start, end),
    serviceIncomeByDay(start, end)
  ]);
  const del = new Map(delivery.buckets.map((b) => [b.key, b]));

  const rows = days.map((day) => {
    const p = product.get(day) || { profit: 0, cogs: 0, vendorTax: 0, missingCost: 0 };
    const d = del.get(day) || {};
    const s = staff.days.get(day) || { cost: 0, hours: 0 };
    const overheadLines = costs
      .map((c) => ({ id: c.id, name: c.name, category: c.category, amount: dailyShare(c, day) }))
      .filter((l) => l.amount > 0);
    const overhead = round2(overheadLines.reduce((a, l) => a + l.amount, 0));
    const deliveryIncome = round2(n(d.revenue));
    const deliveryCost = round2(n(d.cost));
    const sv = svcIncome.get(day) || { delivery: 0, install: 0, haul: 0, door: 0, otherService: 0 };
    const explained = round2(sv.delivery + sv.install + sv.haul + sv.door + sv.otherService);
    // Income the service lines don't account for: a fee typed on the stop itself,
    // or a web checkout's delivery fee. Never negative; the parts add to the whole.
    const serviceIncome = { delivery: sv.delivery, install: sv.install, haul: sv.haul, door: sv.door, other: round2(Math.max(0, deliveryIncome - explained) + sv.otherService) };
    const marketplaceIncome = mktIncome.get(day) || 0;
    const income = round2(p.profit + deliveryIncome + marketplaceIncome);
    const cost = round2(deliveryCost + s.cost + overhead);
    return {
      day, productProfit: p.profit, productCost: p.cogs, vendorTax: p.vendorTax, deliveryIncome, serviceIncome, marketplaceIncome, income,
      deliveryCost,
      deliveryParts: { driverPay: n(d.driverPay), driverHours: n(d.labour), truck: n(d.truck), fuel: n(d.gas), other: n(d.otherCost) },
      staffWages: s.cost, staffHours: s.hours, overhead, overheadLines,
      cost, net: round2(income - cost),
      missingCost: p.missingCost, deliveries: d.jobs || 0
    };
  });

  const sum = (k) => round2(rows.reduce((a, r) => a + r[k], 0));
  const totals = {
    serviceIncome: Object.fromEntries(['delivery', 'install', 'haul', 'door', 'other'].map((k) => [k, round2(rows.reduce((a, r) => a + r.serviceIncome[k], 0))])),
    productProfit: sum('productProfit'), deliveryIncome: sum('deliveryIncome'), marketplaceIncome: sum('marketplaceIncome'), income: sum('income'),
    deliveryCost: sum('deliveryCost'), staffWages: sum('staffWages'), overhead: sum('overhead'),
    cost: sum('cost'), net: sum('net'), staffHours: sum('staffHours'),
    daysMade: rows.filter((r) => r.net > 0).length, daysLost: rows.filter((r) => r.net < 0).length
  };

  // Every way these figures can be short, named instead of folded into a total.
  const warnings = [];
  const missingCost = rows.reduce((a, r) => a + r.missingCost, 0);
  if (missingCost) warnings.push(`${missingCost} unit${missingCost === 1 ? '' : 's'} sold with no cost on file are counted as zero profit, not as pure profit.`);
  if (staff.open) warnings.push(`${staff.open} staff shift${staff.open === 1 ? ' is' : 's are'} still clocked in, so wages for them are not counted yet.`);
  if (staff.unpriced - staff.open > 0) warnings.push(`${staff.unpriced - staff.open} staff shift(s) ran longer than the sanity limit and are left out until corrected.`);
  if (staff.noRate) warnings.push(`${staff.noRate} staff shift(s) belong to people with no hourly rate, so they cost nothing here. Set their rate on the Payroll page.`);
  if (delivery.totals.unpricedRevenue) warnings.push(`${delivery.totals.unpricedRevenue} completed delivery stop(s) have no charge set, so no income is counted for them.`);
  if (delivery.totals.unpricedShifts) warnings.push(`${delivery.totals.unpricedShifts} driver shift(s) were never closed and are left out of driver hours.`);
  if (!costs.length) warnings.push('The cost list is empty, so overhead (rent, utilities, insurance...) is $0. Add them under Costs.');

  return { from: start, to: end, today, rows, totals, warnings };
}
