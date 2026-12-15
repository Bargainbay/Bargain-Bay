// Wholesale lots and truckloads (owner, 2026-12-14). No imports: the lots page runs this in the browser.
export const LOT_MIN = 10;
export const TRUCKLOAD_MIN = 50;
export const LOT_RATE = 0.5;         // of retail, 10 to 49 units
export const TRUCKLOAD_RATE = 0.42;  // of retail, 50 units and up
export const LOT_MAX = 150;

export const LOT_TERMS = [
  'Tested working.',
  '7 days to report a unit that does not work: we swap it or give you credit.',
  'Pickup in Pickering, or delivery quoted separately.',
  'Paid in full before pickup or delivery. Plus HST.',
  'These terms replace our retail warranty and return policy for lot sales.'
];

export const tierFor = (count) =>
  count >= TRUCKLOAD_MIN ? { key: 'truckload', label: 'Truckload', rate: TRUCKLOAD_RATE }
    : count >= LOT_MIN ? { key: 'lot', label: 'Mixed lot', rate: LOT_RATE }
      : null;

const cents = (n) => Math.round(n * 100) / 100;

// What one unit costs inside a lot: the rate on retail, never more than it sells for on its own today,
// and never under what it cost us.
export function lotUnitPrice({ retail, sitePrice, cost = 0 }, rate) {
  return cents(Math.max(Math.min(retail * rate, sitePrice), cost || 0));
}

// units carry { retail, lot, truckload }. Under LOT_MIN there is no lot price yet.
export function priceLot(units) {
  const tier = tierFor(units.length);
  const retail = cents(units.reduce((a, u) => a + u.retail, 0));
  const total = tier ? cents(units.reduce((a, u) => a + u[tier.key], 0)) : 0;
  return { count: units.length, tier, retail, total };
}

// A mixed selection of n units: one of each type in turn, so it is not fifty range hoods.
export function mixedPick(units, n) {
  const by = new Map();
  for (const u of units) {
    if (!by.has(u.category)) by.set(u.category, []);
    by.get(u.category).push(u);
  }
  const queues = [...by.values()].sort((a, b) => b.length - a.length);
  const out = [];
  while (out.length < n && queues.some((q) => q.length)) {
    for (const q of queues) {
      if (out.length >= n) break;
      if (q.length) out.push(q.shift());
    }
  }
  return out.map((u) => u.id);
}
