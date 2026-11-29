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
/** A discount bigger than this share of the listed price needs the owner's OK. */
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
 * How far below the listed price a set of invoice lines is, as a share (0..1).
 * `lines` are PRE-TAX and signed: { kind, amount, list }. A unit line with no
 * known listed price counts at what is charged (nothing to compare it with).
 * Discount lines come off; trade-ins and services are not discounts.
 */
export function discountShare(lines = []) {
  let list = 0, charged = 0;
  for (const l of lines) {
    const kind = l.kind || 'unit';
    if (kind === 'unit') {
      const amount = Number(l.amount) || 0;
      list += Number(l.list) > 0 ? Number(l.list) : amount;
      charged += amount;
    } else if (kind === 'discount') {
      charged -= Math.abs(Number(l.amount) || 0);
    }
  }
  if (list <= 0) return 0;
  return Math.max(0, (list - charged) / list);
}

// Half a cent of rounding on a tax-inclusive invoice must not trip the limit.
export const overDiscountLimit = (lines) => discountShare(lines) > MAX_DISCOUNT + 0.0005;
