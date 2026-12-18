import { charmPrice } from './constants';
// A lowest share of retail for a particular lot (owner, 2026-12-15: price this load a bit higher than
// standard). It only ever RAISES a price, so a grade uplift or a higher condition tier stands. It runs in
// the inventory sync, before typed list-price overrides (which still win). Refurbished units are left alone.
export const LOT_FLOORS = Object.freeze({
  'S-ORD116361': { under: 0.75, over: 0.70, threshold: 1000 }
});

// A condition the owner priced outright for a lot: that share of retail, up or down, on a .49 / .99 ending
// (2026-12-18: S-ORD116361 New in Box at 75%).
export const LOT_EXACT = Object.freeze({
  'S-ORD116361': { 'New in Box': 0.75 }
});

const SKIP = new Set(['Refurbished', 'Like New']);

// PURE. Returns the units and how many moved.
export function applyLotPricing(units, floors = LOT_FLOORS, exact = LOT_EXACT) {
  let raised = 0;
  const out = (units || []).map((u) => {
    const lot = String(u.id || '').toUpperCase().replace(/-\d+$/, '');
    const rule = floors[lot];
    const retail = Number(u.compareAt) || 0;
    const share = exact[lot]?.[u.condition];
    if (share && retail > 0 && Number(u.price) > 0) return { ...u, price: charmPrice(retail * share) };
    if (!rule || !(retail > 0) || !(Number(u.price) > 0) || SKIP.has(u.condition)) return u;
    const floor = Math.round(retail * (retail < rule.threshold ? rule.under : rule.over) * 100) / 100;
    if (floor <= Number(u.price)) return u;
    raised++;
    return { ...u, price: floor };
  });
  return { units: out, raised };
}
