// What happens to an online card payment: remember each session we open, and when Clover says it was
// paid, prove it and record it on the invoice. Anything that does not add up is HELD for a person
// ('review') and emailed to the office; money is never accepted or dropped in silence.
import { hasDb, query } from './db';
import { fetchPayment, verifyCloverSignature, cloverConfig } from './clover';
import { recordInvoicePayment } from './invoices';
import { updateOrderStatus } from './orders';
import { releaseCouponForOrder } from './coupons';
import { voidWebInvoicesForOrders } from './web-invoices';
import { ensureCardSchema } from './card-schema';
import { addNote } from './order-notes';
import { sendEmail } from './email';
import { SERVICE_EMAIL, money } from './constants';

export async function rememberCardCheckout({ sessionId, orderId = null, invoiceId = null, amountCents }) {
  await ensureCardSchema();
  await query('INSERT INTO card_checkouts (session_id, order_id, invoice_id, amount_cents) VALUES ($1,$2,$3,$4)',
    [sessionId, orderId, invoiceId, amountCents]);
}

export const CARD_TRIES_PER_HOUR = 5;
export async function tooManyCardTries(invoiceId) {
  await ensureCardSchema();
  const { rows } = await query(
    "SELECT count(*)::int AS n FROM card_checkouts WHERE invoice_id = $1 AND created_at > now() - interval '1 hour'", [invoiceId]);
  return rows[0].n >= CARD_TRIES_PER_HOUR;
}

// A shopper who backed out of the payment page and is trying again: let go of their own unpaid
// attempt, or their own 30 minute hold would tell them somebody else has the unit.
export async function releaseCardAttempt(orderNumber) {
  const { rows } = await query(
    `UPDATE orders SET status = 'cancelled'
      WHERE order_number = $1 AND status = 'pending_payment' AND payment_method = 'card' RETURNING id`, [orderNumber]);
  if (!rows.length) return false;
  await query('DELETE FROM reservations WHERE order_id = $1', [rows[0].id]);
  await voidWebInvoicesForOrders([rows[0].id]);
  await releaseCouponForOrder(rows[0].id);
  return true;
}

const tellOffice = (subject, lines) =>
  sendEmail({ to: SERVICE_EMAIL, subject, html: lines.filter(Boolean).map((l) => `<p>${l}</p>`).join('') })
    .catch((e) => console.error('card payment email failed', e.message));

// Every string a few levels deep: Clover does not document which field carries the session id.
function stringsIn(v, depth = 0, out = []) {
  if (typeof v === 'string') out.push(v);
  else if (depth < 3 && v && typeof v === 'object') for (const x of Object.values(v)) stringsIn(x, depth + 1, out);
  return out;
}

async function hold(row, why, paymentId) {
  await query("UPDATE card_checkouts SET status = 'review', payment_id = $2, note = $3 WHERE id = $1", [row.id, paymentId, why]);
  await tellOffice('CHECK THIS card payment (not recorded)', [
    `A card payment came in and was <b>not</b> recorded automatically: ${why}`,
    `Clover payment <b>${paymentId}</b>, expected ${money(row.amount_cents / 100)}${row.invoice_number ? `, invoice ${row.invoice_number}` : ''}${row.order_number ? `, order ${row.order_number}` : ''}.`,
    'Check it in Clover, then record it on the invoice or refund it.'
  ]);
  return { status: 200, matched: true, note: 'held' };
}

/** @returns {{status:number, matched:boolean, note:string}} */
export async function handleCloverWebhook(raw, signature) {
  const cfg = cloverConfig();
  if (!cfg || !hasDb()) return { status: 503, matched: false, note: 'not configured' };
  if (!verifyCloverSignature(raw, signature, cfg.webhookSecret)) return { status: 401, matched: false, note: 'bad signature' };
  let body;
  try { body = JSON.parse(raw); } catch { return { status: 400, matched: false, note: 'bad body' }; }
  const pick = (k) => String(body?.[k] ?? body?.[k[0].toUpperCase() + k.slice(1)] ?? '');
  const type = pick('type').toUpperCase();
  const outcome = pick('status').toUpperCase();
  const paymentId = pick('id');
  if (type !== 'PAYMENT') return { status: 200, matched: false, note: 'ignored' };

  await ensureCardSchema();
  const { rows } = await query(
    `SELECT c.*, i.number AS invoice_number, i.status AS invoice_status, o.order_number, o.status AS order_status
       FROM card_checkouts c
       LEFT JOIN invoices i ON i.id = c.invoice_id
       LEFT JOIN orders o ON o.id = c.order_id
      WHERE c.session_id = ANY($1) LIMIT 1`, [stringsIn(body)]);
  const row = rows[0];
  if (!row) return { status: 200, matched: false, note: 'not ours' };
  if (outcome !== 'APPROVED') return { status: 200, matched: true, note: 'declined' };
  if (row.status === 'paid' || row.status === 'review') return { status: 200, matched: true, note: 'already handled' };

  const payment = await fetchPayment(paymentId); // throws when Clover is down: the sender retries
  // One Clover payment pays for one thing, once.
  const used = await query('SELECT 1 FROM card_checkouts WHERE payment_id = $1 AND id <> $2 LIMIT 1', [paymentId, row.id]);
  if (used.rows.length) return hold(row, 'This Clover payment was already used on another sale.', paymentId);
  if (payment.unreadable) return hold(row, 'Clover would not let us read the payment back.', paymentId);
  if (!payment.ok) return hold(row, 'Clover does not show this payment as successful.', paymentId);
  if (payment.amountCents !== row.amount_cents) return hold(row, `The amount paid was ${money((payment.amountCents || 0) / 100)}.`, paymentId);
  if (!row.invoice_id) return hold(row, 'There is no invoice behind this payment.', paymentId);
  if (!['open', 'partial'].includes(row.invoice_status)) return hold(row, `The invoice is already ${row.invoice_status}.`, paymentId);

  if (row.order_id) {
    // Paid late, after the hold ran out and somebody else took a unit.
    const { rows: taken } = await query(
      `SELECT oi.sku FROM order_items oi
        WHERE oi.order_id = $1 AND oi.sku IS NOT NULL AND (
          EXISTS (SELECT 1 FROM reservations r WHERE r.sku = oi.sku AND r.expires_at > now() AND r.order_id IS DISTINCT FROM $1)
          OR EXISTS (SELECT 1 FROM order_items x JOIN orders o ON o.id = x.order_id
                      WHERE x.sku = oi.sku AND x.order_id <> $1 AND o.status NOT IN ('cancelled','pending_payment','refunded')))`,
      [row.order_id]);
    if (taken.length) return hold(row, `Another customer now has ${taken.map((t) => t.sku).join(', ')}.`, paymentId);
  }

  // Claim it, so two deliveries of one notice record one payment.
  const claim = await query("UPDATE card_checkouts SET status = 'paid', payment_id = $2, paid_at = now() WHERE id = $1 AND status = 'open'", [row.id, paymentId]);
  if (!claim.rowCount) return { status: 200, matched: true, note: 'already handled' };
  try {
    await recordInvoicePayment(row.invoice_id, { amount: row.amount_cents / 100, method: 'card_online', note: `Clover online payment ${paymentId}` });
  } catch (e) {
    console.error('card payment record failed', row.invoice_number, e.message);
    return hold(row, `Recording it failed: ${e.message}`, paymentId);
  }
  if (row.order_id && row.order_status === 'pending_payment') await updateOrderStatus(row.order_id, 'confirmed');
  // A typed card is the one that can be stolen: put the check where the person handing over the unit looks.
  if (!payment.wallet && row.order_id) {
    await addNote({
      orderId: row.order_id, by: { name: 'Card payment check' },
      body: `TYPED CARD${payment.last4 ? ` ending ${payment.last4}` : ''}: before this goes out, see photo ID matching the buyer and the card itself. If either is missing or does not match, do not release it and tell the office.`
    }).catch((e) => console.error('card check note failed', row.order_number, e.message));
  }
  await tellOffice(`Paid by card: ${row.order_number || row.invoice_number}, ${money(row.amount_cents / 100)}`, [
    `${money(row.amount_cents / 100)} paid online${payment.last4 ? ` with a card ending ${payment.last4}` : ''}, recorded on ${row.invoice_number}.`,
    !payment.wallet && '<b>Typed card:</b> check that the buyer’s ID and card match before the unit leaves.'
  ]);
  return { status: 200, matched: true, note: 'recorded' };
}
