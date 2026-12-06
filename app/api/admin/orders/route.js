import { NextResponse } from 'next/server';
import { audit } from '../../../../lib/audit';
import { getSession, isStaff, isAdmin } from '../../../../lib/auth';
import { hasDb, query } from '../../../../lib/db';
import { ORDER_STATUSES, updateOrderStatus, orderCounts } from '../../../../lib/orders';
import { loadOrders } from '../../../../lib/order-board';
import { markUnitsSold } from '../../../../lib/catalog-sync';
import { sendOrderStatusEmail } from '../../../../lib/email';

export const dynamic = 'force-dynamic';

// Later pages of the board, and the date-filtered window.
//
// The board's first paint is server-rendered; this is what the pager and
// the From/To filter call. Same gate as the PATCH below (staff — the people who
// take the orders are the people who work them), and the same loader the page
// itself uses, so a row fetched here carries the items, POD photos and warehouse
// locations exactly as a row from the first paint does.
export async function GET(req) {
  const session = await getSession();
  if (!session || !isStaff(session)) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }
  if (!hasDb()) return NextResponse.json({ error: 'Database not configured' }, { status: 503 });

  const sp = req.nextUrl.searchParams;
  // Every one of these is clamped/validated in lib/orders.js (limit capped, a
  // date that isn't YYYY-MM-DD is ignored), so a hand-typed query string can
  // neither pull the whole table nor reach the SQL.
  const opts = {
    limit: sp.get('limit'),
    offset: sp.get('offset'),
    from: sp.get('from'),
    to: sp.get('to'),
    q: sp.get('q')
  };

  try {
    const { orders, degraded } = await loadOrders(opts);
    let total = null;
    let byStatus = null;
    try { ({ total, byStatus } = await orderCounts(opts)); }
    catch (e) { console.error('order counts failed', e.message); }
    return NextResponse.json({ orders, total, byStatus, degraded });
  } catch (e) {
    console.error('admin orders load failed', e);
    return NextResponse.json({ error: 'Could not load orders' }, { status: 500 });
  }
}

// Staff, not admin. An order's own lifecycle — taking the money, saying it's
// ready, sending it out, and cancelling the one that fell through — belongs to
// whoever sold it, the same as an invoice does. What stays admin is the other
// half of the business: cost, profit, client billing and pay.
export async function PATCH(req) {
  const session = await getSession();
  if (!session || !isStaff(session)) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }
  if (!hasDb()) return NextResponse.json({ error: 'Database not configured' }, { status: 503 });

  let body;
  try { body = await req.json(); } catch { body = {}; }
  const id = Number(body.id);
  const status = String(body.status || '');
  const notify = body.notify !== false; // default true; false = change status without emailing the customer
  if (!id || !ORDER_STATUSES.includes(status)) {
    return NextResponse.json({ error: 'Invalid id or status' }, { status: 400 });
  }
  try {
    // Cancelling an order whose invoice has money against it makes the sale vanish from revenue with no refund
    // on record. Only the owner may do that; staff refund the invoice instead (which cancels the order itself).
    if ((status === 'cancelled' || status === 'refunded') && !isAdmin(session)) {
      const { rows: paid } = await query(
        `SELECT number FROM invoices WHERE order_id = $1 AND status IN ('paid','partial') LIMIT 1`, [id]).catch(() => ({ rows: [] }));
      if (paid.length) {
        await audit(session, { action: 'order.cancel_refused', entity: 'order', entityId: id, summary: `Refused: ${paid[0].number} has money against it` });
        return NextResponse.json({ error: `${paid[0].number} has been paid. Refund the invoice instead of cancelling the order, or ask the owner.` }, { status: 403 });
      }
    }
    const order = await updateOrderStatus(id, status);
    if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    await audit(session, { action: 'order.status', entity: 'order', entityId: order.order_number || id, summary: `Status set to ${status}${notify ? '' : ' (customer not emailed)'}` });
    const { rows: its } = await query('SELECT sku, title, price, kind FROM order_items WHERE order_id = $1', [id]);

    if (status === 'cancelled') {
      await query('DELETE FROM reservations WHERE order_id = $1', [id]).catch(() => {});
    }
    // Moving an order past pending_payment = payment received. Record its units
    // in the sold ledger (drops them off the storefront durably + onto the
    // reconciliation list) and release the long hold. markUnitsSold is idempotent,
    // so re-firing on later status changes is harmless. Online card orders are
    // marked sold by the webhook; this covers offline e-transfer / pay-on-pickup.
    if (['confirmed', 'ready', 'out_for_delivery', 'delivered'].includes(status)) {
      try {
        const prices = Object.fromEntries(its.map((r) => [r.sku, Number(r.price) || null]));
        await markUnitsSold(its.map((r) => r.sku), { channel: 'order', ref: order.order_number, prices });
        await query('DELETE FROM reservations WHERE order_id = $1', [id]).catch(() => {});
      } catch (e) {
        console.error('mark order confirmed -> sold failed', e.message);
      }
    }
    // Email the customer about the status change (best-effort; never blocks),
    // unless the owner chose to do it silently (e.g. a quiet in-person payment).
    if (notify) {
      sendOrderStatusEmail(order, its.map((r) => ({ title: r.title, price: Number(r.price) })))
        .catch((e) => console.error('order status email failed', e.message));
    }
    return NextResponse.json({ order });
  } catch (e) {
    console.error('admin status update failed', e);
    return NextResponse.json({ error: 'Update failed' }, { status: 500 });
  }
}
