// The flat sales plan (owner, 2026-11-28). PURE — no imports — so the screen and
// the server say the same thing.
//
//  · OWN LEADS pay a set amount per sale, to whoever brought the lead, even when
//    somebody else closes it.
//  · THE DAY'S TOTAL pays the closer on top, on the same day tiers as the
//    business-development rep's plan (lib/commission-tiers.js, set on
//    /admin/sales-commission). Company leads earn only this.
//  · A monthly bonus for collecting enough from own leads.
//  · Everything is before tax and counts only once paid in full.
//
// No profit and no cost anywhere in this plan, on purpose: a rep can work it out
// from the invoice total. The $800 weekly base is not calculated here.

// [sale at or above, pays]. Highest row that the sale reaches wins; capped at the last.
export const PER_SALE_TIERS = [
  { from: 0, pays: 25 },
  { from: 1000, pays: 50 },
  { from: 2000, pays: 100 },
  { from: 3000, pays: 150 },
  { from: 4000, pays: 200 },
  { from: 5000, pays: 250 }
];
export const MONTHLY_BONUS = 1000;
export const MONTHLY_BONUS_AT = 100000;
/** No item may go more than this share under its website price without the owner's OK. */
export const MAX_DISCOUNT = 0.10;

const cents = (n) => Math.round((Number(n) || 0) * 100);

/** What one own-lead sale pays, on its before-tax total. Nothing for an empty or negative sale. */
export function perSaleCommission(amount) {
  const c = cents(amount);
  if (c <= 0) return 0;
  let pays = 0;
  for (const t of PER_SALE_TIERS) if (c >= t.from * 100) pays = t.pays;
  return pays;
}

export const monthlyBonus = (ownCollected) => (cents(ownCollected) >= MONTHLY_BONUS_AT * 100 ? MONTHLY_BONUS : 0);

/**
 * The first unit sold more than the limit under its website price, or null.
 *
 * `lines` are PRE-TAX and signed: { kind, amount, list, sku, description }. EACH
 * ITEM is judged on its own — a full-price fridge does not buy room to give the
 * stove away. A discount line comes off the units in proportion to their price.
 * Trade-ins and services are not discounts. A unit with no website price cannot
 * be judged. `only` limits the check to some of the lines (an edit).
 */
export function itemOverLimit(lines = [], only = null) {
  const units = lines.filter((l) => (l.kind || 'unit') === 'unit');
  const gross = units.reduce((a, l) => a + (Number(l.amount) || 0), 0);
  const off = lines.filter((l) => l.kind === 'discount').reduce((a, l) => a + Math.abs(Number(l.amount) || 0), 0);
  for (const l of units) {
    const list = Number(l.list) || 0;
    if (list <= 0 || (only && !only(l))) continue;
    const amount = Number(l.amount) || 0;
    const charged = amount - (gross > 0 ? off * (amount / gross) : 0);
    const lowest = list * (1 - MAX_DISCOUNT);
    // Two cents of slack: backing HST out of a tax-inclusive price can move a cent.
    if (charged + 0.02 < lowest) {
      return { description: l.description || l.sku || 'Item', list, charged: cents(charged) / 100, lowest: Math.ceil(cents(lowest)) / 100 };
    }
  }
  return null;
}
