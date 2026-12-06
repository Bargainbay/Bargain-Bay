// Reads the figures behind lib/growth-rules.js. Read only.
import { query } from './db';
import { SALE } from './analytics';
import { growthPlan, GROWTH_WINDOW_DAYS } from './growth-rules';
import { getSetting, setSetting } from './settings';

const TZ = `AT TIME ZONE 'America/Toronto'`;
const SINCE = `(o.created_at ${TZ})::date > (now() ${TZ})::date - $1::int`;

// The target is a setting, saved the first time he names one.
export async function growthReport({ target, windowDays = GROWTH_WINDOW_DAYS, floorFlow = null, remember = false } = {}) {
  if (remember && Number(target) > 0) await setSetting('growth_target', Number(target));
  // His stated goal (2026-12-04): Bargain Bay from about 100k to 500k a month. Overridden by anything he names.
  const goal = Number(target) > 0 ? Number(target) : (Number(await getSetting('growth_target', 0)) || 500000);
  const money = (await query(
    `SELECT COALESCE(sum(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)),0)::float AS revenue
       FROM orders o WHERE ${SALE('o')} AND ${SINCE}`, [windowDays])).rows[0];
  const units = (await query(
    `SELECT count(*)::int AS units, COALESCE(sum(oi.price),0)::float AS "unitRevenue"
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE COALESCE(oi.kind,'unit') = 'unit' AND oi.vendor_id IS NULL AND ${SALE('o')} AND ${SINCE}`, [windowDays])).rows[0];
  const stock = (await query(
    `SELECT count(*)::int AS "onSale", COALESCE(sum(p.price),0)::float AS "listValue"
       FROM products p
      WHERE p.active AND NOT EXISTS (
        SELECT 1 FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE upper(oi.sku) = upper(p.sku) AND ${SALE('o')})`)).rows[0];
  const test = floorFlow?.stages?.find((s) => s.key === 'test');
  const floor = test && test.perWorkingDay != null ? { testedPerDay: test.perWorkingDay } : null;
  return {
    ...growthPlan({ sales: { revenue: money.revenue, ...units }, stock, floor, target: goal, windowDays }),
    stockNow: stock,
    floorRead: !!floor
  };
}
