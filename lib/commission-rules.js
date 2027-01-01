// The pay rules for commission, in one place with NO imports (the dashboard cards
// run in the browser too).
//
// REPS (in-house, owner 2026-10-26): 10% of the day's gross profit, but only on a day
// that reaches $3,000. It is a CLIFF, not a marginal rate: $2,999 pays nothing,
// $3,000 pays $300, $4,200 pays $420. That is the owner's wording of the plan
// ("10% over $3000" meaning once the day is over $3,000) and the arithmetic in the
// job post ($3,000 a day = $300). If the plan changes, change it HERE and the
// card, the month figure and the team table all follow.
export const REP_COMMISSION_PCT = 10;
export const REP_COMMISSION_THRESHOLD = 3000;

const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** What a rep earns for one day, from that day's gross profit. */
export function repCommission(grossProfit) {
  const gp = cents(grossProfit);
  return gp >= REP_COMMISSION_THRESHOLD ? cents(gp * REP_COMMISSION_PCT / 100) : 0;
}

// AFFILIATES: paid on the goods (pre-tax, after any discount, delivery excluded). The
// standard pay is the flat tiers below; this percentage is the per-affiliate alternative.
export const AFFILIATE_DEFAULT_PCT = 5;
// Returns policy: a change-of-mind return is allowed for 14 days after receipt, so
// a commission only becomes payable once that window has closed. Paying on the
// day of delivery means clawing money back from a person who owes us nothing.
export const AFFILIATE_HOLD_DAYS = 14;
// What the customer who types an affiliate's code gets by default. The coupon
// system will not hold a code that takes nothing off, so there has to be SOME
// discount; admin can change it per affiliate when approving.
export const AFFILIATE_CUSTOMER_PCT = 3;
// Lowest payout worth an e-transfer. Below it the balance simply carries.
export const AFFILIATE_MIN_PAYOUT = 50;

export const affiliateCommission = (base, pct = AFFILIATE_DEFAULT_PCT) =>
  cents(Math.max(0, Number(base) || 0) * (Number(pct) || 0) / 100);

// The FLAT tiers (owner 2026-12-10) - the STANDARD affiliate pay, advertised on /affiliate:
// $25 on a purchase under $1,000, $50 from $1,000 to under $2,000, $100 at $2,000 or more.
// "Purchase" is the same goods figure the percentage uses. A percentage is still possible
// per affiliate, and anyone approved on one keeps it.
export const AFFILIATE_FLAT_THRESHOLD = 1000;
export const AFFILIATE_FLAT_TOP = 2000;
export const AFFILIATE_FLAT_SMALL = 25;
export const AFFILIATE_FLAT_MID = 50;
export const AFFILIATE_FLAT_BIG = 100;

const isFlat = (p) => p?.flatBig != null;
const n0 = (n) => `$${Number(n).toLocaleString('en-CA')}`;

/** What one sale earns, on whichever plan it was made under. */
export function affiliatePay(base, plan) {
  if (!isFlat(plan)) return affiliateCommission(base, plan?.pct);
  const b = cents(base);
  if (b <= 0) return 0;
  if (b < AFFILIATE_FLAT_THRESHOLD) return cents(plan.flatSmall);
  // No middle amount = the two-tier plan that ran for part of 2026-12-10.
  if (plan.flatMid != null && b < AFFILIATE_FLAT_TOP) return cents(plan.flatMid);
  return cents(plan.flatBig);
}

/** "You earn ..." in words. */
export const affiliatePlanText = (plan) => {
  if (!isFlat(plan)) return `${plan?.pct}% of the goods on every sale`;
  if (plan.flatMid == null) return `${n0(plan.flatBig)} on every purchase of ${n0(AFFILIATE_FLAT_THRESHOLD)} or more and ${n0(plan.flatSmall)} on every purchase under that`;
  return `${n0(plan.flatSmall)} on every purchase under ${n0(AFFILIATE_FLAT_THRESHOLD)}, ${n0(plan.flatMid)} from ${n0(AFFILIATE_FLAT_THRESHOLD)} to under ${n0(AFFILIATE_FLAT_TOP)}, and ${n0(plan.flatBig)} on ${n0(AFFILIATE_FLAT_TOP)} or more`;
};

/** Does this coupon owe somebody money when it is used? */
export const earnsCommission = (coupon) => !!coupon && (coupon.commissionPct > 0 || coupon.flatBig != null);

/**
 * Where one affiliate sale stands. Pure, so the dashboard, the admin screen and
 * the payout all say the same thing.
 *   void       the order was cancelled or refunded: nothing is owed
 *   waiting    the order is not settled/delivered yet
 *   hold       delivered, still inside the return window (payableOn says when)
 *   payable    delivered and the window has closed
 */
export function affiliateSaleState({ status, deliveredOn, today }) {
  if (status === 'cancelled' || status === 'refunded') return { state: 'void', payableOn: null };
  if (status !== 'delivered' || !deliveredOn) return { state: 'waiting', payableOn: null };
  const d = new Date(`${String(deliveredOn).slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + AFFILIATE_HOLD_DAYS);
  const payableOn = d.toISOString().slice(0, 10);
  return { state: String(today) >= payableOn ? 'payable' : 'hold', payableOn };
}

// The old plan (10% of a day's gross profit) is retired: commission is tracked only for reps on the flat
// sales plan (owner, 2027-01-01). The company card stays; no per-person profit commission is shown.
export const withoutOldPlan = (p) => (p ? { ...p, me: null, team: null } : p);
