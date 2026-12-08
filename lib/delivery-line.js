// Every delivery invoice carries a delivery line (owner, 2026-11-30): a delivery sold with none showed $0 on its
// stop and nobody could say whether it was charged. Pickups carry none. PURE: the invoice screens use it in the
// browser and the server applies the same rule.
import { DELIVERY_FEE } from './constants';
import { isFreeDeliveryLine } from './free-delivery';

// Sales dated before this stay editable as they were.
export const DELIVERY_LINE_FROM = '2026-11-30';

const mentions = (li) => /deliver/i.test(String(li?.description || ''));

/** A priced delivery line, or the automatic free-delivery one. */
export const hasDeliveryLine = (items = []) => items.some((li) =>
  li?.kind === 'service' && mentions(li) && (Number(li.amount) > 0 || isFreeDeliveryLine(li)));

export function deliveryLineProblem(items, deliveryMethod, { date = null, free = false } = {}) {
  if (deliveryMethod !== 'delivery' || free) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(String(date || '')) && String(date).slice(0, 10) < DELIVERY_LINE_FROM) return '';
  if (hasDeliveryLine(items || [])) return '';
  return `A delivery invoice needs a Delivery line with its price ($${DELIVERY_FEE} within 50 km). `
    + 'If you quoted one all-in price, take the delivery out of the appliance price. If they are collecting it, choose Pickup.';
}

/** Form rows when Delivery is picked: add the line if there is none to see and price. */
export function withDeliveryLine(rows = []) {
  if (rows.some((li) => li.kind === 'service' && mentions(li))) return rows;
  return [...rows, { description: 'Delivery', amount: String(DELIVERY_FEE), kind: 'service', warrantyMonths: null, autoDelivery: true }];
}

/** Form rows when Pickup is picked: take back only a line we added and nobody changed. */
export const withoutAutoDeliveryLine = (rows = []) => rows.filter((li) =>
  !(li.autoDelivery && li.description === 'Delivery' && String(li.amount) === String(DELIVERY_FEE)));
