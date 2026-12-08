// Everything the orders board needs, in one call.
//
// It exists because that board now has two front doors — its own tab, which is
// what a sales associate has, and the Orders fold on Operations, which is where
// the owner has always found it — and two copies of "load the orders, then the
// drivers, then the reps, then the proof-of-delivery photos" would drift the
// day one of them gained a column.
//
// Every part degrades on its own. A board that won't render because the reps
// table isn't there yet is worse than a board with no rep dropdown.
import { getAllOrders, orderCounts } from './orders';
import { listDrivers } from './drivers';
import { listReps } from './reps';
import { podPhotosForOrders } from './pod';
import { currentLocations } from './locations';
import { query } from './db';

// Orders per page on the board. 200 at once was a 55,000px page on a phone.
export const BOARD_PAGE = 25;

// One page of orders, enriched the way the board needs them. Split out of
// orderBoard so the pager and the date filter go through the SAME
// enrichment as the first paint — a second copy of "attach the items, the POD
// photos and the warehouse locations" would drift the day one of them gained a
// column, which is the reason this module exists at all.
export async function loadOrders(opts = {}) {
  let orders = [];
  let degraded = false;

  try {
    orders = (await getAllOrders(opts)).map((o) => ({
      ...o,
      delivery_date: o.delivery_date ? new Date(o.delivery_date).toISOString().slice(0, 10) : null
    }));
  } catch (e) {
    console.error('orders load failed (run migration?)', e.message);
    degraded = true;
  }

  try {
    const podMap = await podPhotosForOrders(orders.map((o) => o.id));
    orders = orders.map((o) => ({ ...o, pod_photo_ids: podMap.get(o.id) || [] }));
  } catch (e) {
    console.error('pod photos load failed (run migration?)', e.message);
    degraded = true;
  }

  // Where each unit is standing, so whoever pulls the order can walk to it. Not a
  // `degraded` failure: a board with no locations on it is the board as it was.
  try {
    const where = await currentLocations(orders.flatMap((o) => (o.items || []).map((it) => it.sku)));
    orders = orders.map((o) => ({
      ...o,
      items: (o.items || []).map((it) => ({ ...it, location: where.get(it.sku)?.code || null }))
    }));
  } catch (e) {
    console.error('warehouse locations load failed', e.message);
  }

  // Every stop the order has ever had, cancelled and failed ones included, so
  // "when was it dispatched and what was its RS number" is answered on the row
  // instead of by guessing. Soft: the board is the board without it.
  try {
    const { rows } = await query(
      `SELECT j.order_id, j.job_number, j.status, j.job_date, j.fail_reason, u.name AS driver_name
         FROM jobs j LEFT JOIN users u ON u.id = j.driver_id
        WHERE j.order_id = ANY($1::int[]) ORDER BY j.id`,
      [orders.map((o) => o.id)]
    );
    const by = new Map();
    for (const r of rows) {
      const list = by.get(r.order_id) || [];
      list.push({
        number: r.job_number,
        status: r.status,
        date: r.job_date ? new Date(r.job_date).toISOString().slice(0, 10) : null,
        driver: r.driver_name || null,
        reason: r.fail_reason || null
      });
      by.set(r.order_id, list);
    }
    orders = orders.map((o) => ({ ...o, stops: by.get(o.id) || [] }));
  } catch (e) {
    console.error('stop history load failed', e.message);
  }

  // The invoice behind each order, so it can be emailed from the row. Soft too.
  try {
    const { rows } = await query(
      `SELECT DISTINCT ON (order_id) order_id, id, number, status
         FROM invoices WHERE order_id = ANY($1::int[]) AND status IN ('open','partial','paid')
        ORDER BY order_id, id DESC`,
      [orders.map((o) => o.id)]
    );
    const by = new Map(rows.map((r) => [r.order_id, { id: r.id, number: r.number, status: r.status }]));
    orders = orders.map((o) => ({ ...o, invoice: by.get(o.id) || null }));
  } catch (e) {
    console.error('order invoices load failed', e.message);
  }

  return { orders, degraded };
}

// Everything the board needs for a first paint: a page of orders, the REAL
// total behind it, plus the drivers and reps the rows' dropdowns are built from.
export async function orderBoard(opts = {}) {
  const { orders, degraded: ordersDegraded } = await loadOrders({ limit: BOARD_PAGE, ...opts });
  let drivers = [];
  let reps = [];
  let degraded = ordersDegraded;

  // The counts in the heading. Falls back to what was loaded rather than failing
  // the board — a heading that undercounts is the old behaviour, not an outage,
  // and an empty breakdown simply renders no chips.
  let total = orders.length;
  let byStatus = {};
  try {
    ({ total, byStatus } = await orderCounts(opts));
  } catch (e) {
    console.error('order counts failed', e.message);
  }

  try {
    drivers = await listDrivers();
  } catch (e) {
    console.error('drivers load failed (run migration?)', e.message);
    degraded = true;
  }

  try {
    reps = await listReps();
  } catch (e) {
    console.error('reps load failed', e.message);
  }

  return { orders, total, byStatus, pageSize: opts.limit || BOARD_PAGE, drivers, reps, degraded };
}
