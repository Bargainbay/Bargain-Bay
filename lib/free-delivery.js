// Free delivery on a STAFF invoice (owner, 2026-11-30): the same rule checkout applies (lib/delivery-zones.js), for the
// owner and the reps alike. PURE — the invoice screens preview it in the browser and the server applies it again.
//
// Only a PLAIN delivery charge is waived: "Delivery", "Local delivery", "Delivery – Zone A". A line that sells more than
// delivery ("Delivery and installation", "Delivery up the stairs") stays exactly as typed.
import { freeDeliveryApplies, freeDeliveryOver } from './delivery-zones';
import { DELIVERY_FEE } from './constants';

// Sales dated before this are left alone, so correcting an old invoice never takes a delivery charge off it.
export const FREE_DELIVERY_AUTO_FROM = '2026-11-30';

const PLAIN = /^(local\s+)?delivery(\s+(fee|charge))?(\s*(?:[-–—:]\s*|\(\s*)zone\b.*)?$/i;
const FREE = /^delivery — (free|included) \(order over/i;
const text = (li) => String(li?.description || '').trim();
export const isPlainDeliveryLine = (li) => li?.kind === 'service' && PLAIN.test(text(li));
export const isFreeDeliveryLine = (li) => li?.kind === 'service' && FREE.test(text(li));
export const freeDeliveryLabel = (over) => `Delivery — included (order over $${Number(over).toLocaleString('en-CA')})`;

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
 * A qualifying delivery is free to the customer but still SHOWS as a $94.99 delivery (owner, 2026-11-30): the same
 * $94.99 comes off the dearest appliance, so the total does not change. A qualifying order with no delivery line
 * gets one.
 *
 * @returns {{ items: object[], applied: boolean, over: number }} — `items` is the same array when nothing changes.
 */
export function applyFreeDelivery(items = [], { quote, now = new Date(), taxInclusive = false } = {}) {
  const over = freeDeliveryOver(quote, now);
  const same = { items, applied: false, over };
  // Already carried on this sale: taking it off again would give money away on every edit.
  if (items.some((li) => isFreeDeliveryLine(li) && Number(li.amount) > 0)) return same;
  if (!freeDeliveryApplies(goodsBeforeTax(items, { taxInclusive }), quote, now)) return same;
  const waive = (li) => isPlainDeliveryLine(li) || isFreeDeliveryLine(li);
  // A line selling more than delivery ("Delivery and installation") stays exactly as typed.
  if (!items.some(waive) && items.some((li) => li.kind === 'service' && /deliver/i.test(text(li)))) return same;

  // Appliance prices may be typed with tax in them; the delivery line is always before tax.
  const off = taxInclusive ? Math.round(DELIVERY_FEE * 113) / 100 : DELIVERY_FEE;
  let dearest = -1;
  items.forEach((li, i) => {
    if ((li.kind || 'unit') !== 'unit' || !(Number(li.amount) > off)) return;
    if (dearest < 0 || Number(li.amount) > Number(items[dearest].amount)) dearest = i;
  });
  if (dearest < 0) return same;

  const line = { description: freeDeliveryLabel(over), amount: DELIVERY_FEE, kind: 'service' };
  const out = [];
  let placed = false;
  items.forEach((li, i) => {
    if (waive(li)) {
      if (!placed) { out.push({ ...li, ...line }); placed = true; }   // two plain delivery lines become one
      return;
    }
    out.push(i === dearest ? { ...li, amount: Math.round((Number(li.amount) - off) * 100) / 100 } : li);
  });
  if (!placed) out.push(line);
  return { items: out, applied: true, over };
}
