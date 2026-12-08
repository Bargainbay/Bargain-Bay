// Free delivery on a STAFF invoice (owner, 2026-11-30): the same rule checkout applies (lib/delivery-zones.js), for the
// owner and the reps alike. PURE — the invoice screens preview it in the browser and the server applies it again.
//
// Only a PLAIN delivery charge is waived: "Delivery", "Local delivery", "Delivery – Zone A". A line that sells more than
// delivery ("Delivery and installation", "Delivery up the stairs") stays exactly as typed.
import { freeDeliveryApplies, freeDeliveryOver } from './delivery-zones';

// Sales dated before this are left alone, so correcting an old invoice never takes a delivery charge off it.
export const FREE_DELIVERY_AUTO_FROM = '2026-11-30';

const PLAIN = /^(local\s+)?delivery(\s+(fee|charge))?(\s*(?:[-–—:]\s*|\(\s*)zone\b.*)?$/i;
const FREE = /^delivery — (free|included) \(order over/i;
const text = (li) => String(li?.description || '').trim();
export const isPlainDeliveryLine = (li) => li?.kind === 'service' && PLAIN.test(text(li));
export const isFreeDeliveryLine = (li) => li?.kind === 'service' && FREE.test(text(li));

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

const cents = (n) => Math.round(n * 100) / 100;

/**
 * Free delivery puts NO line on the invoice (owner, 2026-12-08). Sales saved before that carry a "Delivery — included"
 * line with the same money taken off the dearest appliance: this puts the money back and drops the line, so the total
 * does not change. With no appliance to put it back on, the lines are left alone.
 */
export function withoutIncludedLine(items = [], { taxInclusive = false } = {}) {
  if (!items.some(isFreeDeliveryLine)) return items;
  const rest = items.filter((li) => !isFreeDeliveryLine(li));
  const carried = items.filter(isFreeDeliveryLine).reduce((a, li) => a + (Number(li.amount) || 0), 0);
  if (!carried) return rest;
  let dearest = -1;
  rest.forEach((li, i) => {
    if ((li.kind || 'unit') !== 'unit') return;
    if (dearest < 0 || Number(li.amount) > Number(rest[dearest].amount)) dearest = i;
  });
  if (dearest < 0) return items;
  const back = taxInclusive ? cents(carried * 1.13) : carried;
  return rest.map((li, i) => (i === dearest ? { ...li, amount: cents(Number(li.amount) + back) } : li));
}

/**
 * A qualifying delivery is free: a plain delivery charge comes off and nothing is shown in its place. Appliance prices
 * are not touched.
 *
 * @returns {{ items: object[], applied: boolean, over: number }} — `items` is the same array when nothing changes.
 */
export function applyFreeDelivery(items = [], { quote, now = new Date(), taxInclusive = false } = {}) {
  const over = freeDeliveryOver(quote, now);
  const clean = withoutIncludedLine(items, { taxInclusive });
  // A sale already carrying free delivery stays free, whatever today's threshold is.
  const carried = clean !== items;
  const same = { items: clean, applied: carried, over };
  if (!carried && !freeDeliveryApplies(goodsBeforeTax(clean, { taxInclusive }), quote, now)) return same;
  // A line selling more than delivery ("Delivery and installation") stays exactly as typed.
  if (clean.some((li) => li.kind === 'service' && /deliver/i.test(text(li)) && !isPlainDeliveryLine(li))) return same;
  const out = clean.some(isPlainDeliveryLine) ? clean.filter((li) => !isPlainDeliveryLine(li)) : clean;
  return { items: out, applied: true, over };
}
