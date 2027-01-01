// The driver's own view of dispatch: their stops, and the three things they do
// to one (start it, finish it, or report why they couldn't).
//
// Everything here is JOBS, not orders. The old /driver screen worked off orders
// and so could only ever show Bargain Bay deliveries — a service call for
// another company was invisible to the person doing it. A job carries both.
//
// Every mutation re-checks that the job is assigned to THIS driver. The gate is
// per-job and not per-session on purpose: a driver's phone stays signed in for
// months, and yesterday's link must not become a way to close somebody else's
// stop.
import { scopeForOrders } from './door-scope';
import { hasDb, query } from './db';
import { isUnitLine } from './constants';
import { updateOrderStatus } from './orders';
import { markUnitsSold } from './catalog-sync';
import { itemDetails } from './load-list';
import { invoicesForOrders } from './stop-invoices';
import { sendOrderStatusEmail } from './email';
import {
  recordJobItemDelivery, createPartialFollowUp,
  balancesForOrders, tradeInsForOrders, pendingCollectionsForJobs, torontoToday, ensureJobSchema,
  JOB_STATUSES, FAIL_REASONS, SERVICE_OUTCOMES
} from './jobs';

// The driver tables live in ensureJobSchema (lib/jobs.js) — the board reads
// them too, so they can't be provisioned only when a driver first shows up.
const ensureDriverPodSchema = ensureJobSchema;

const iso = (d) => (d ? new Date(d).toISOString() : null);

// A driver's working list for ONE DAY. Today by default; any earlier day the
// driver picks, because "what did we do Tuesday" is a real question a driver
// gets asked at a door and had no way to answer.
//
// Four buckets, and they are separate arrays on purpose — a screen that mixes
// them is the screen this replaced. `stops` is that day and nothing else: it
// used to carry every unfinished stop from every earlier day inline with the
// day's work, so a driver opened the app to last week's leftovers sitting above
// this morning's first delivery, and the "3 to go" count at the top was
// counting them.
//
//   · stops     — the day being looked at
//   · tomorrow  — the day after (only when that day is TODAY: you plan the night
//                 before, and nothing here can be started, finished or failed)
//   · earlier   — stops from before today that nobody ever closed (only when
//                 looking at today). Still reachable, because a stop that
//                 silently drops off at midnight is how a delivery is forgotten
//                 for a week — but held apart, and counted apart.
//   · closedBy  — who actually closed each one. Two drivers ride one stop; when
//                 the mate finishes it, the other man's phone had no way of
//                 saying so and it just looked like it hadn't gone anywhere.
// `details` adds each item's pictures, model, serial and warehouse spot — what
// the driver's screen needs and nothing else reading a day does.
export async function driverJobs(userId, { date, details = false } = {}) {
  if (!hasDb() || !userId) return { date: date || null, today: null, viewingToday: true, stops: [], tomorrow: [], earlier: [] };
  await ensureDriverPodSchema();
  const today = torontoToday();
  // A driver can look back, not forward: tomorrow's work is already its own
  // list, and a day that hasn't happened has nothing to report.
  const asked = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? String(date) : today;
  const day = asked > today ? today : asked;

  const { rows } = await query(
    `SELECT j.id, j.job_number, j.type, j.status, j.seq, j.job_date,
            j.window_start, j.window_end, j.customer_name, j.phone, j.email,
            j.address, j.city, j.postal, j.pickup_address, j.pickup_city, j.pickup_postal,
            j.pickup_company, j.pickup_name, j.pickup_phone, j.driver_id, j.driver2_id,
            COALESCE(mate.name, mate.email) AS mate_name,
            j.notes, j.shipment_type, j.services, j.order_id, j.ticket_id, j.vendor_order_id,
            j.collect_cash, j.collect_cash_note,
            j.trade_in_collected,
            j.started_at, j.arrived_at, j.completed_at, j.time_in, j.time_out,
            j.signature_path,
            -- Who tapped Done (or "couldn't complete"). One stop, two drivers,
            -- one of them closes it: the other has to be told which, or the
            -- card just looks stuck.
            (SELECT e.by_name FROM job_events e
              WHERE e.job_id = j.id AND e.event IN ('done', 'service_complete', 'failed')
              ORDER BY e.at DESC, e.id DESC LIMIT 1) AS closed_by,
            o.order_number,
            (SELECT i.number FROM invoices i WHERE i.order_id = o.id AND i.status NOT IN ('void') ORDER BY i.id DESC LIMIT 1) AS invoice_number,
            c.name AS client_name,
            t.ticket_number, t.appliance, t.issue,
            (SELECT COALESCE(json_agg(json_build_object('id', i.id, 'description', i.description, 'sku', i.sku, 'qty', i.qty,
                      -- A tick counts only for the day the stop is on now: a stop
                      -- moved to another day has to be loaded again.
                      'loadedAt', CASE WHEN i.loaded_for IS NOT DISTINCT FROM j.job_date THEN i.loaded_at END,
                      'loadedBy', CASE WHEN i.loaded_for IS NOT DISTINCT FROM j.job_date THEN i.loaded_by END) ORDER BY i.id), '[]'::json)
               FROM job_items i WHERE i.job_id = j.id) AS items,
            (SELECT count(*) FROM job_photos p WHERE p.job_id = j.id) AS photo_count
       FROM jobs j
       LEFT JOIN orders o ON o.id = j.order_id
       LEFT JOIN clients c ON c.id = j.client_id
       LEFT JOIN service_tickets t ON t.id = j.ticket_id
       -- Who else is on this stop, from the point of view of whoever is asking.
       LEFT JOIN users mate ON mate.id = CASE WHEN j.driver_id = $1 THEN j.driver2_id ELSE j.driver_id END
      -- Either seat. Two drivers sent together are one van doing one run, and
      -- both of them need the stop in front of them.
      WHERE (j.driver_id = $1 OR j.driver2_id = $1)
        AND j.status <> 'cancelled'
        AND (j.job_date = $2
             -- Tomorrow to plan with, and the stops nobody ever closed — both
             -- of them belong to TODAY. Looking back at last Tuesday returns
             -- last Tuesday and nothing else.
             OR ($3 AND j.job_date = ($2::date + 1))
             OR ($3 AND j.job_date < $2 AND j.status NOT IN ('done','failed')))
      ORDER BY j.job_date, j.seq NULLS LAST, j.window_start NULLS LAST, j.id`,
    [Number(userId), day, day === today]
  );

  const orderIds = rows.map((r) => r.order_id);
  const [balances, invoices, tradeIns, reported, scopes] = await Promise.all([
    balancesForOrders(orderIds),
    // What was charged, line by line: the answer to "but I paid for install".
    invoicesForOrders(orderIds),
    tradeInsForOrders(orderIds),
    // What this driver has already said they took here. The balance behind it
    // stays owing until the office confirms the money — so without this the
    // phone would go on shouting COLLECT $500 at a stop they had just handed
    // five hundred dollars over for.
    pendingCollectionsForJobs(rows.map((r) => r.id)),
    scopeForOrders(orderIds)
  ]);
  // Pictures are never allowed to cost a driver the stop list.
  const about = details
    ? await itemDetails(rows.flatMap((r) => (Array.isArray(r.items) ? r.items : [])))
      .catch((e) => { console.error('item details failed', e?.message || e); return new Map(); })
    : new Map();
  const shape = (r) => {
    const bal = r.order_id ? balances.get(r.order_id) : null;
    return {
      id: r.id, jobNumber: r.job_number, type: r.type, status: r.status, seq: r.seq,
      jobDate: r.job_date ? r.job_date.toISOString().slice(0, 10) : null,
      overdue: !!(r.job_date && r.job_date.toISOString().slice(0, 10) < day),
      windowStart: r.window_start ? String(r.window_start).slice(0, 5) : null,
      windowEnd: r.window_end ? String(r.window_end).slice(0, 5) : null,
      customerName: r.customer_name, phone: r.phone,
      address: r.address, city: r.city, postal: r.postal,
      pickupAddress: r.pickup_address, pickupCity: r.pickup_city, pickupPostal: r.pickup_postal,
      pickupCompany: r.pickup_company, pickupName: r.pickup_name, pickupPhone: r.pickup_phone,
      vendorOrderId: r.vendor_order_id || null,
      mateName: r.mate_name || null,
      // The second seat doesn't own the running order; the primary's seq does.
      helping: !!(r.driver2_id && Number(r.driver2_id) === Number(userId)),
      notes: r.notes, shipmentType: r.shipment_type,
      collectCash: r.collect_cash == null ? null : Number(r.collect_cash),
      collectCashNote: r.collect_cash_note || null,
      services: Array.isArray(r.services) ? r.services : [],
      orderNumber: r.order_number || null, clientName: r.client_name || null,
      ticketNumber: r.ticket_number || null, appliance: r.appliance || null, issue: r.issue || null,
      items: (Array.isArray(r.items) ? r.items : [])
        .map((i) => (about.has(i.id) ? { ...i, unit: about.get(i.id) } : i)),
      startedAt: iso(r.started_at), arrivedAt: iso(r.arrived_at), completedAt: iso(r.completed_at),
      timeIn: iso(r.time_in), timeOut: iso(r.time_out),
      hasSignature: !!r.signature_path, photoCount: Number(r.photo_count) || 0,
      closedBy: r.closed_by || null,
      balanceDue: bal ? bal.balanceDue : 0,
      // The balance lookup only sees unpaid invoices; a paid one keeps its number.
      invoiceNumber: bal?.invoiceNumber || r.invoice_number || null,
      invoices: (r.order_id ? invoices.get(r.order_id) : null) || [],
      // Reported at the door, waiting on the office. Not deducted from the
      // balance: nothing has been paid off until somebody confirms it.
      reported: (reported.get(r.id) || []).reduce((a, c) => a + (Number(c.amount) || 0), 0),
      // The old appliance we've bought and have to come back with.
      tradeIns: (r.order_id ? tradeIns.get(r.order_id) : null) || [],
      scope: (r.order_id ? scopes.get(r.order_id) : null) || null,
      tradeInCollected: r.trade_in_collected ? r.trade_in_collected.toISOString() : null
    };
  };

  const dayAfter = (() => {
    const d = new Date(`${day}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  })();
  const on = (r) => (r.job_date ? r.job_date.toISOString().slice(0, 10) : null);
  // Looking at an earlier day is looking at the RECORD of it. Tomorrow's
  // planning list and the unfinished pile both belong to today, and showing
  // them stapled to last Tuesday would make that day's page a lie.
  const isToday = day === today;

  // Service requests given to this technician with no day yet. Shown so they know
  // what is waiting; the office sets the date.
  const requests = day === today ? (await query(
    `SELECT j.id, j.job_number, j.customer_name, j.phone, j.address, j.city, t.appliance, t.issue,
            (SELECT COALESCE(json_agg(p.id ORDER BY p.id), '[]'::json) FROM job_photos p WHERE p.job_id = j.id) AS photos
       FROM jobs j LEFT JOIN service_tickets t ON t.id = j.ticket_id
      WHERE (j.driver_id = $1 OR j.driver2_id = $1) AND j.type = 'service_call' AND j.job_date IS NULL
        AND j.status NOT IN ('done','failed','cancelled')
      ORDER BY j.id`, [Number(userId)]).catch((e) => { console.error('driver requests', e.message); return { rows: [] }; })).rows
    .map((r) => ({ id: r.id, jobNumber: r.job_number, customerName: r.customer_name, phone: r.phone, address: [r.address, r.city].filter(Boolean).join(', '), appliance: r.appliance, issue: r.issue, photos: r.photos || [] })) : [];

  return {
    requests,
    date: day,
    today,
    viewingToday: isToday,
    stops: rows.filter((r) => on(r) === day).map(shape),
    tomorrow: isToday ? rows.filter((r) => on(r) === dayAfter).map(shape) : [],
    earlier: isToday ? rows.filter((r) => on(r) && on(r) < day).map(shape) : []
  };
}

// Tick (or untick) one item onto the van. `at` is when the driver tapped, which
// from a basement is not when it arrived. Safe to replay. `gone` means the office
// rewrote the stop's items since the phone last looked, which is not an error the
// driver can do anything about.
export async function setItemLoaded(jobId, itemId, loaded, { by, at } = {}) {
  await ensureDriverPodSchema();
  const when = new Date(at || '');
  const stamp = Number.isNaN(when.getTime()) || when.getTime() > Date.now() + 60_000 ? null : when.toISOString();
  const { rows } = await query(
    `UPDATE job_items i
        SET loaded_at = CASE WHEN $3::boolean THEN COALESCE(
              CASE WHEN i.loaded_for IS NOT DISTINCT FROM j.job_date THEN i.loaded_at END,
              $5::timestamptz, now()) END,
            loaded_by = CASE WHEN $3::boolean THEN COALESCE(
              CASE WHEN i.loaded_for IS NOT DISTINCT FROM j.job_date THEN i.loaded_by END, $4::text) END,
            loaded_for = CASE WHEN $3::boolean THEN j.job_date END
       FROM jobs j
      WHERE j.id = i.job_id AND i.id = $2 AND i.job_id = $1
      RETURNING i.id, i.loaded_at, i.loaded_by`,
    [Number(jobId), Number(itemId), !!loaded, by || null, stamp]
  );
  if (!rows.length) return { gone: true };
  return { loadedAt: iso(rows[0].loaded_at), loadedBy: rows[0].loaded_by };
}

// The gate on every driver mutation.
// The gate on every driver mutation — and it must let BOTH people through, or
// the second driver can see the stop and not finish it, which is worse than not
// seeing it at all.
export async function jobBelongsToDriver(jobId, userId) {
  if (!hasDb() || !jobId || !userId) return false;
  const { rows } = await query(
    'SELECT 1 FROM jobs WHERE id = $1 AND ($2 IN (driver_id, driver2_id))',
    [Number(jobId), Number(userId)]
  );
  return rows.length > 0;
}

// Has this exact completion already been recorded? Answering yes to a replayed
// upload is what makes finishing a stop offline safe: the phone can send the
// same completion twice and the customer still has one set of photos.
//
// The status test is the whole point, and it was missing. `pod_ref` is stamped
// on the way IN, before the photos are uploaded and before the job is closed —
// so if anything after it failed (a blob upload, a timeout on a run of eight
// pictures over one bar of LTE), the phone's retry was answered "already done",
// the queue dropped it, and the stop was never completed and never emailed.
// Nobody found out: the driver's screen said Done and the board said nothing.
//
// A ref that is stamped on a stop that never reached done/failed is therefore
// NOT a replay — it is unfinished business, and the retry is allowed through to
// finish it. Stops already jammed this way heal on the next attempt.
export async function podAlreadyRecorded(jobId, ref) {
  if (!hasDb() || !ref) return false;
  await ensureDriverPodSchema();
  const { rows } = await query(
    "SELECT 1 FROM jobs WHERE id = $1 AND pod_ref = $2 AND status IN ('done','failed')",
    [Number(jobId), String(ref)]
  );
  return rows.length > 0;
}

export async function saveJobSignature(jobId, pathname, ref) {
  await ensureDriverPodSchema();
  await query('UPDATE jobs SET signature_path = $2, pod_ref = $3 WHERE id = $1', [Number(jobId), pathname, ref || null]);
}

export async function addJobPhoto(jobId, url, pathname, ref = null) {
  await ensureDriverPodSchema();
  await query(
    'INSERT INTO job_photos (job_id, url, pathname, ref) VALUES ($1,$2,$3,$4)',
    [Number(jobId), url, pathname, ref || null]
  );
}

// Has this batch of photos already landed? Asked BEFORE any of it is written,
// because one batch is several rows and a half-written replay is worse than a
// refused one. Photos added after close-out carry their own ref rather than the
// completion's pod_ref — the stop can be added to more than once.
export async function photoBatchRecorded(jobId, ref) {
  if (!hasDb() || !ref) return false;
  await ensureDriverPodSchema();
  const { rows } = await query(
    'SELECT 1 FROM job_photos WHERE job_id = $1 AND ref = $2 LIMIT 1', [Number(jobId), String(ref)]
  );
  return rows.length > 0;
}

// How many of this batch already landed. A completion that failed halfway
// through eight photos is retried with all eight, and without this the ones that
// did make it are stored a second time — the customer's proof of delivery ends
// up with the same picture three times over.
export async function jobPhotosWithRef(jobId, ref) {
  if (!hasDb() || !ref) return 0;
  await ensureDriverPodSchema();
  const { rows } = await query(
    'SELECT count(*)::int AS n FROM job_photos WHERE job_id = $1 AND ref = $2', [Number(jobId), String(ref)]
  );
  return rows[0]?.n || 0;
}

// How many pictures a stop has now — what the driver's card counts back to them
// after a late addition.
export async function jobPhotoCount(jobId) {
  if (!hasDb()) return 0;
  await ensureDriverPodSchema();
  const { rows } = await query('SELECT count(*)::int AS n FROM job_photos WHERE job_id = $1', [Number(jobId)]);
  return rows[0]?.n || 0;
}

// A Bargain Bay delivery that's been done is a DELIVERED ORDER as far as the
// customer, their order page and the storefront are concerned. The job records
// the visit; this keeps the order side saying the same thing, exactly as the old
// order-based driver screen did.
//
// Best-effort throughout: the driver's completion is already saved, and none of
// this is allowed to fail it. A stop with no order behind it (a service call for
// another company) simply has nothing to do here.
export async function markOrderDeliveredForJob(jobId) {
  if (!hasDb()) return null;
  try {
    const { rows } = await query(
      `SELECT o.id, o.status FROM jobs j JOIN orders o ON o.id = j.order_id WHERE j.id = $1`,
      [Number(jobId)]
    );
    const order = rows[0];
    if (!order) return null;
    // Already finished, or called off — leave it alone. Note that a deposit sale
    // still sitting in 'pending_payment' IS moved: the goods physically left, and
    // markInvoicePaid only ever promotes pending_payment/confirmed, so settling
    // the balance later can't drag the order backwards.
    if (['delivered', 'cancelled', 'refunded'].includes(order.status)) return null;

    // Did everything on the van go in? If the driver unticked an item on the
    // form, this is a PARTIAL delivery: the order stays open, only what arrived
    // is marked sold, the customer is not told "delivered", and what is left
    // gets a stop of its own for the office to assign.
    const part = await recordJobItemDelivery(jobId).catch((e) => { console.error('item delivery record failed', e.message); return null; });
    if (part && part.remaining.length) {
      try {
        const skus = part.delivered.map((r) => r.sku).filter(Boolean);
        if (skus.length) await markUnitsSold(skus, { channel: 'order', ref: null });
      } catch (e) { console.error('markUnitsSold (partial) failed', e.message); }
      await createPartialFollowUp(jobId, { by: { name: 'Driver app' } })
        .catch((e) => console.error('partial follow-up failed', e.message));
      return null;
    }

    const updated = await updateOrderStatus(order.id, 'delivered');
    await query('UPDATE orders SET delivered_at = now() WHERE id = $1', [order.id]).catch(() => {});
    const { rows: items } = await query('SELECT sku, title, price, kind FROM order_items WHERE order_id = $1', [order.id]);
    try {
      // Only appliances go in the sold ledger. A discount or a trade-in credit
      // is a line on the order, not a unit that left the warehouse.
      const sold = items.filter((r) => isUnitLine(r.kind) && r.sku);
      const prices = Object.fromEntries(sold.map((r) => [r.sku, Number(r.price) || null]));
      await markUnitsSold(sold.map((r) => r.sku), { channel: 'order', ref: updated?.order_number, prices });
    } catch (e) { console.error('markUnitsSold (driver job) failed', e.message); }
    if (updated) {
      // Awaited. This was the LAST thing before the route returned, so the send
      // was in a straight race with the response — and losing it meant a
      // customer who was told nothing about a delivery that had already
      // happened. Still best-effort: the catch keeps a mail problem out of the
      // driver's way.
      await sendOrderStatusEmail({ ...updated, status: 'delivered' }, items.map((r) => ({ title: r.title, price: Number(r.price) })))
        .catch((e) => console.error('delivered email failed', e.message));
    }
    return updated;
  } catch (e) {
    console.error('order delivered from job failed', e.message);
    return null;
  }
}

export async function jobPhotoPath(id) {
  if (!hasDb()) return null;
  await ensureDriverPodSchema();
  const { rows } = await query('SELECT pathname FROM job_photos WHERE id = $1', [Number(id)]);
  return rows[0]?.pathname || null;
}

export async function jobSignaturePath(jobId) {
  if (!hasDb()) return null;
  await ensureDriverPodSchema();
  const { rows } = await query('SELECT signature_path FROM jobs WHERE id = $1', [Number(jobId)]);
  return rows[0]?.signature_path || null;
}

export { JOB_STATUSES, FAIL_REASONS, SERVICE_OUTCOMES };
