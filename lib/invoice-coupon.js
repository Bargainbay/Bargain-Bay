// A promo code on an invoice staff raise. Same rules as checkout (validateCoupon):
// goods only, clearance excluded where the code says so, vendor drop-offs keep
// their floor. It goes on the invoice as a discount LINE (never orders.discount),
// and booking the redemption is what counts the use and pays an affiliate.
import { getMany } from './inventory';
import { resolvePrices } from './pricing';
import { priceInvoice } from './invoices';
import { validateCoupon, typedCodeUnits, normalizeCode, redeemCouponWithClient, releaseCouponForOrder } from './coupons';
import { PROMO_PREFIX, isPromoLine, withoutPromoLines } from './promo-line';
import { query, withTransaction } from './db';
import { round2, HST_RATE, isUnitLine, isQuickSaleEmail } from './constants';

/**
 * { ok, items, coupon, discount, subtotal, amount } or { ok:false, error }.
 * `discount` is pre-tax; `amount` is what to type in the box (tax in on a tax-in
 * invoice). `items` are the caller's lines with the right promo line on them.
 */
export async function applyInvoiceCoupon(items, code, { email = '', addHst = false, taxInclusive = false, onDate = null, orderId = null } = {}) {
  const base = withoutPromoLines(items);
  const taxIn = !!taxInclusive && !!addHst;
  let lines;
  try { ({ lineItems: lines } = priceInvoice(base, { addHst, taxInclusive: taxIn, onDate })); }
  catch (e) { return { ok: false, error: e.message }; }
  const goods = lines.filter((li) => isUnitLine(li.kind));
  if (!goods.length) return { ok: false, error: 'Add the appliance first — a code comes off the goods, not delivery or services.' };

  // Which of them are on clearance. A unit not on the website is simply not.
  const skus = goods.map((li) => li.sku).filter(Boolean);
  const live = skus.length ? await getMany(skus) : [];
  const site = live.length ? await resolvePrices(live, null) : new Map();
  const priced = new Map(goods.filter((li) => li.sku).map((li) => [li.sku, { price: li.amount, onClearance: !!site.get(li.sku)?.onClearance }]));
  const units = await typedCodeUnits(goods.map((li) => ({ id: li.sku, price: li.amount })), priced);
  const subtotal = round2(units.reduce((a, u) => a + u.price, 0));
  const eligible = round2(units.filter((u) => u.eligible).reduce((a, u) => a + u.price, 0));

  const res = await validateCoupon(code, {
    subtotal, eligibleSubtotal: eligible, units, excludeOrderId: orderId,
    email: isQuickSaleEmail(email) ? '' : String(email || '').trim().toLowerCase()
  });
  if (!res.ok) return res;
  const amount = taxIn ? round2(res.discount * (1 + HST_RATE)) : res.discount;
  return {
    ok: true, coupon: res.coupon, discount: res.discount, subtotal, amount,
    items: [...base, { description: PROMO_PREFIX + normalizeCode(res.coupon.code), amount: -amount, kind: 'discount' }]
  };
}

/** Count the use (and the affiliate's sale) against the order the invoice raised. */
export async function bookInvoiceCoupon({ coupon, discount, subtotal }, { orderId, email }) {
  await withTransaction((client) => redeemCouponWithClient(client, coupon, {
    orderId, email: isQuickSaleEmail(email) ? null : email, subtotal, discount
  }));
  await query('UPDATE orders SET coupon_code = $2 WHERE id = $1', [orderId, coupon.code]);
}

/**
 * After an edit is saved: a newly applied code replaces whatever the order had
 * booked; a code whose line was taken off gives its use (and commission) back.
 * A line left alone books nothing new.
 */
export async function syncEditedCoupon({ orderId, previous, items, promo = null, email }) {
  if (!orderId) return;
  if (promo) {
    await releaseCouponForOrder(orderId);
    await bookInvoiceCoupon(promo, { orderId, email });
    return;
  }
  const codes = (list) => (list || []).filter(isPromoLine).map((l) => normalizeCode(l.description.slice(PROMO_PREFIX.length)));
  const kept = new Set(codes(items));
  const removed = codes(previous).filter((c) => !kept.has(c));
  if (!removed.length) return;
  const { rows: [o] } = await query('SELECT coupon_code FROM orders WHERE id = $1', [orderId]);
  if (!o?.coupon_code || !removed.includes(normalizeCode(o.coupon_code))) return;
  await releaseCouponForOrder(orderId);
  await query('UPDATE orders SET coupon_code = NULL WHERE id = $1', [orderId]);
}
