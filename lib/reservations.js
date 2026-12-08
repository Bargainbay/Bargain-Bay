// Reservation / availability layer on Postgres.
// Every unit is one-of-a-kind (qty 1), so "available" means:
//   - not on any order whose status is past pending_payment and not cancelled, AND
//   - no active (unexpired) reservation row.
// Orders stuck in pending_payment free their units automatically when the
// 30-minute reservation expires, so abandoned checkouts never strand stock.
import { ensureCardSchema } from './card-schema';
import { query, hasDb } from './db';
import { sendOrderStatusEmail } from './email';
import { voidWebInvoicesForOrders } from './web-invoices';
import { releaseCouponForOrder } from './coupons';
import { ensureAbuseSchema } from './antifraud';
import { VERIFY_WINDOW_HOURS } from './order-verify';
import { OFFER_PAYMENT_HOURS } from './member-offer-rules';

export const RESERVATION_MINUTES = 30;

// Two different long holds, and collapsing them into one is a way to put an
// appliance somebody has already paid a deposit on back on sale.
//
// CHECKOUT_HOLD_MINUTES — a STOREFRONT offline order (e-transfer /
// pay-on-pickup). Not abandoned the way an unfinished card checkout is, so
// longer than 30 minutes. This was 60 days, which — with card payments off, so
// EVERY storefront order is offline — meant one junk order took a sellable
// one-of-a-kind unit off the site for two months. A week is long enough for a
// real e-transfer to land, after which the order self-cancels and the unit
// relists.
//
// OFFLINE_HOLD_MINUTES — a hold placed by an INVOICE (holdInvoiceSkus,
// updateOrderItems). Deliberately left long. The shop's flow is deposit now,
// balance on delivery, and a delivery is routinely booked weeks out: cutting
// this to a week would expire the reservation on a sale that is going perfectly
// well, and the unit would quietly go back on the storefront underneath the
// customer. Note the order itself is safe either way — the sweep below refuses
// to cancel anything carrying a manual invoice — but the ORDER and its
// RESERVATION are separate things, and only the reservation keeps the unit off
// the site (see `unavailableSkus`: pending_payment alone does not).
//
// This split only became necessary when invoices started raising their own
// orders (2026-08-26), three weeks after the shorter hold was written.
export const OFFLINE_HOLD_DAYS = Number(process.env.UNPAID_ORDER_DAYS || 7);
export const CHECKOUT_HOLD_MINUTES = OFFLINE_HOLD_DAYS * 24 * 60;
export const OFFLINE_HOLD_MINUTES = 60 * 24 * 60;

// Set of SKUs that are NOT purchasable right now.
// Degrades gracefully: with no database configured everything reads available.
export async function unavailableSkus(skus = null) {
  if (!hasDb()) return new Set();
  try {
    const params = [];
    let skuAnd = '';
    if (skus && skus.length) {
      params.push(skus);
      skuAnd = 'AND oi.sku = ANY($1)';
    }
    const sold = await query(
      `SELECT DISTINCT oi.sku
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
        WHERE o.status NOT IN ('cancelled','pending_payment','refunded') AND oi.sku NOT LIKE 'VS-%' ${skuAnd}`,
      params
    );
    const reserved = await query(
      `SELECT sku FROM reservations
        WHERE expires_at > now() ${skus && skus.length ? 'AND sku = ANY($1)' : ''}`,
      params
    );
    return new Set([...sold.rows, ...reserved.rows].map((r) => r.sku));
  } catch (e) {
    console.error('unavailableSkus failed (treating all as available):', e.message);
    return new Set();
  }
}

export async function isUnavailable(sku) {
  const set = await unavailableSkus([sku]);
  return set.has(sku);
}

// Atomically reserve a list of SKUs for an order inside an existing
// transaction (pass the pg client from withTransaction). Each SKU is claimed
// with a single race-safe statement: the upsert only steals an existing row
// when it has expired; concurrent inserts on the same PK serialize, so the
// loser's WHERE clause fails and we throw → the whole transaction rolls back.
export async function reserveWithClient(client, skus, orderId, minutes = RESERVATION_MINUTES) {
  for (const sku of skus) {
    if (/^VS-\d+$/.test(sku)) continue; // Vesta's stock is Vesta's, not a one-of-a-kind unit of ours
    const res = await client.query(
      `INSERT INTO reservations (sku, order_id, expires_at)
       VALUES ($1, $2, now() + ($3 || ' minutes')::interval)
       ON CONFLICT (sku) DO UPDATE
         SET order_id = EXCLUDED.order_id, expires_at = EXCLUDED.expires_at
         WHERE reservations.expires_at < now()
       RETURNING sku`,
      [sku, orderId, String(minutes)]
    );
    if (res.rowCount === 0) {
      const err = new Error(`Unit ${sku} is currently held by another checkout`);
      err.code = 'SKU_HELD';
      err.sku = sku;
      throw err;
    }
  }
}

// Free reservations (e.g. order cancelled or Stripe session failed to start).
export async function releaseForOrder(orderId) {
  if (!hasDb()) return;
  await query('DELETE FROM reservations WHERE order_id = $1', [orderId]);
}


// What every automatic cancellation does afterwards: free the unit, void the storefront invoice, hand the promo code
// back, and tell the customer.
async function afterAutoCancel(rows) {
  if (!rows.length) return;
  const ids = rows.map((r) => r.id);
  await query('DELETE FROM reservations WHERE order_id = ANY($1)', [ids]);
  // Void the storefront invoice behind each cancelled order, so an abandoned
  // checkout stops showing as an open receivable the moment it's cancelled.
  await voidWebInvoicesForOrders(ids);
  // Hand the promo code back. A checkout nobody finished must not burn a use
  // of an affiliate's limited-run code. (An order a HUMAN cancels keeps its
  // redemption — that was a real order — and simply reports no revenue.)
  for (const id of ids) await releaseCouponForOrder(id);
  for (const o of rows) {
    sendOrderStatusEmail({ ...o, status: 'cancelled' }, [])
      .catch((e) => console.error('auto-cancel email failed', o.order_number, e.message));
  }
}

// An order made from an ACCEPTED OFFER has OFFER_PAYMENT_HOURS to be paid (an admin marks it confirmed when the money lands).
// After that it is cancelled, its web invoice voided and the unit relisted: whoever's offer we accepted should pay right away.
// Same safety guard as the sweep above (never an order raised by a manual invoice). A separate statement, so a database
// without the offers table cannot break the main sweep. Also run hourly by /api/cron/offer-orders: the daily sweep alone
// would turn "12 hours" into "up to 36".
export async function cancelUnpaidOfferOrders() {
  if (!hasDb()) return 0;
  const { rows } = await query(
    `UPDATE orders o SET status = 'cancelled'
      WHERE o.status = 'pending_payment'
        AND o.created_at < now() - ($1 || ' hours')::interval
        AND EXISTS (SELECT 1 FROM member_offers mo WHERE mo.order_id = o.id)
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id AND COALESCE(i.channel, 'manual') <> 'web')
      RETURNING o.id, o.order_number, o.name, o.email, o.delivery_method, o.total`,
    [String(OFFER_PAYMENT_HOURS)]
  ).catch((e) => { if (/member_offers/.test(e.message || '')) return { rows: [] }; throw e; });
  await afterAutoCancel(rows);
  if (rows.length) {
    await query(`UPDATE member_offers SET admin_note = COALESCE(admin_note || ' | ', '') || 'Order cancelled: not paid within ${OFFER_PAYMENT_HOURS} hours' WHERE order_id = ANY($1)`,
      [rows.map((r) => r.id)]).catch(() => {});
  }
  return rows.length;
}

// Housekeeping: drop expired reservation rows (they no longer block anything,
// this is hygiene) and cancel pending_payment orders older than 24h so
// abandoned checkouts don't pile up. Called by /api/cron/expire-reservations
// and opportunistically (fire-and-forget) from /api/checkout.
export async function expireReservations() {
  if (!hasDb()) return { expiredReservations: 0, cancelledOrders: 0 };
  // The unverified-order clock below reads verify_token/verified_at, so make
  // sure those columns exist even if nobody has run the admin migration yet.
  await ensureAbuseSchema();
  await ensureCardSchema();
  const expired = await query(
    `DELETE FROM reservations r
      WHERE r.expires_at < now()
        AND (r.order_id IS NULL OR EXISTS (
              SELECT 1 FROM orders o
               WHERE o.id = r.order_id AND o.status IN ('pending_payment','cancelled')))
      RETURNING r.sku`
  );
  // Auto-cancel genuinely abandoned unpaid orders. Three separate clocks:
  //
  //  a) CARD orders after 24h — an unfinished card checkout is abandoned, and
  //     this is the original rule.
  //  b) OFFLINE orders (e-transfer / pay-in-person) after OFFLINE_HOLD_DAYS.
  //     These legitimately settle later than 24h — the owner marks them
  //     confirmed when the money lands — so they used to be excluded entirely.
  //     With card payments off that exclusion meant NOTHING ever released a
  //     junk order's unit. A week is long enough for a real e-transfer.
  //     DELIBERATELY scoped to orders created after this feature shipped, which
  //     are exactly the ones carrying a verify_token or a verified_at stamp.
  //     Without that guard the first run would cancel every historical unpaid
  //     order at once and email all of them — including genuine slow payers the
  //     owner is still waiting on. Pre-existing junk is cleared by hand from the
  //     order board or in one click via the blocklist.
  //  c) UNVERIFIED orders after VERIFY_WINDOW_HOURS — nobody clicked the "yes,
  //     this is really me" link, so the email address behind the order is not
  //     reachable. Only applies to orders that were actually issued a token
  //     (verify_token IS NOT NULL), so orders placed before this shipped, and
  //     logged-in customers' auto-verified orders, are never swept.
  //
  // All three free the held unit and email the customer an apology.
  const cancelled = await query(
    `UPDATE orders o SET status = 'cancelled'
      WHERE o.status = 'pending_payment'
        AND (
          (COALESCE(o.payment_method,'') NOT IN ('etransfer','in_person','card')
             AND o.created_at < now() - interval '24 hours')
          -- Clover's payment page lasts 15 minutes, so an unpaid card order is dead within the hour.
          OR (o.payment_method = 'card' AND o.created_at < now() - interval '2 hours')
          OR (COALESCE(o.payment_method,'') IN ('etransfer','in_person')
             AND (o.verify_token IS NOT NULL OR o.verified_at IS NOT NULL)
             AND o.created_at < now() - ($1 || ' days')::interval
             -- A pre-order's hold starts when the unit is due, not when it was ordered.
             AND (o.preorder_eta IS NULL OR o.preorder_eta + ($1 || ' days')::interval < now()))
          OR (o.verify_token IS NOT NULL AND o.verified_at IS NULL
             AND o.created_at < now() - ($2 || ' hours')::interval)
        )
        -- ...and never an order raised by a MANUAL invoice. Those sit in
        -- pending_payment on purpose while the balance is collected (a deposit
        -- now, the rest on delivery), carry no payment_method until they settle,
        -- and would otherwise all be cancelled a day after being written —
        -- taking the sale off the dashboard and relisting a unit the customer
        -- has already put money on. The owner voids or refunds these by hand.
        --
        -- This guard now matters MORE, not less, than when it was written:
        -- clock (b) above sweeps offline orders after a week, and a deposit sale
        -- IS an offline order sitting in pending_payment for exactly that long.
        --
        -- A 'web' invoice must NOT grant that protection. Every storefront
        -- checkout now gets one, so shielding on "has an invoice" would stop this
        -- sweep dead and let abandoned card checkouts hold their unit forever.
        -- The web invoice mirrors its order, so cancelling the order voids it.
        AND NOT EXISTS (
          SELECT 1 FROM invoices i
           WHERE i.order_id = o.id AND COALESCE(i.channel, 'manual') <> 'web')
        -- ...nor one with card money taken and waiting for a person.
        AND NOT EXISTS (
          SELECT 1 FROM card_checkouts c WHERE c.order_id = o.id AND c.status IN ('paid','review'))
      RETURNING o.id, o.order_number, o.name, o.email, o.delivery_method, o.total`,
    [String(OFFLINE_HOLD_DAYS), String(VERIFY_WINDOW_HOURS)]
  );
  await afterAutoCancel(cancelled.rows);
  const offerCancelled = await cancelUnpaidOfferOrders().catch((e) => { console.error('offer-order sweep failed', e.message); return 0; });
  return { expiredReservations: expired.rowCount, cancelledOrders: cancelled.rowCount, cancelledOfferOrders: offerCancelled };
}
