// Free delivery on a STAFF invoice (owner, 2026-11-30): the same rule checkout applies (lib/delivery-zones.js), for the
// owner and the reps alike. PURE — the invoice screens preview it in the browser and the server applies it again.
//
// Only a PLAIN delivery charge is waived: "Delivery", "Local delivery", "Delivery – Zone A". A line that sells more than
// delivery ("Delivery and installation", "Delivery up the stairs") stays exactly as typed.
import { freeDeliveryApplies, freeDeliveryOver } from './delivery-zones';

// Sales dated before this are left alone, so correcting an old invoice never takes a delivery charge off it.
export const FREE_DELIVERY_AUTO_FROM = '2026-11-30';

const PLAIN = /^(local\s+)?delivery(\s+(fee|charge))?(\s*(?:[-–—:]\s*|\(\s*)zone\b.*)?$/i;
const FREE = /^delivery — free \(order over/i;
const text = (li) => String(li?.description || '').trim();
export const isPlainDeliveryLine = (li) => li?.kind === 'service' && PLAIN.test(text(li));
export const isFreeDeliveryLine = (li) => li?.kind === 'service' && FREE.test(text(li));
export const freeDeliveryLabel = (over) => `Delivery — FREE (order over $${Number(over).toLocaleString('en-CA')})`;

/** What the appliances come to before tax, after discounts. A trade-in is a credit against the sale, not a discount. */
export function goodsBeforeTax(items = [], { taxInclusive = false } = {}) {
  let sum = 0;
  for (const li of items) {
    const kind = li.kind || 'unit';
    const amount = Number(li.amount) || 0;
    if (kind === 'unit') sum += amount;
    else if (kind === 'discount') sum -= Math.abs(amount);
  }
  return Math.round((taxInclusive ? sum / 1.13 : sum) * 100) / 100;
}

/**
 * @returns {{ items: object[], applied: boolean, over: number }} — `items` is the same array when nothing changes.
 * A delivery order that qualifies and carries no delivery line at all gets a free one, so the customer sees it.
 */
export function applyFreeDelivery(items = [], { quote, now = new Date(), taxInclusive = false } = {}) {
  const over = freeDeliveryOver(quote, now);
  if (!freeDeliveryApplies(goodsBeforeTax(items, { taxInclusive }), quote, now)) return { items, applied: false, over };
  const label = freeDeliveryLabel(over);
  const waive = (li) => isPlainDeliveryLine(li) || isFreeDeliveryLine(li);
  if (items.some(waive)) {
    let done = false;
    const out = [];
    for (const li of items) {
      if (!waive(li)) { out.push(li); continue; }
      if (done) continue;           // two plain delivery lines become one free one
      done = true;
      out.push({ ...li, description: label, amount: 0 });
    }
    return { items: out, applied: true, over };
  }
  if (items.some((li) => li.kind === 'service' && /deliver/i.test(text(li)))) return { items, applied: false, over };
  return { items: [...items, { description: label, amount: 0, kind: 'service' }], applied: true, over };
}
