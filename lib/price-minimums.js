// The lowest we sell washers, dishwashers and ELECTRIC stoves for, as a share of retail
// (owner, 2026-12-11): 80% to the public, 70% to members. Electric stoves over $2,000 retail may go
// "a bit cheaper": 70% / 60% (our figure, his to change). Dryers, fridges, gas stoves and everything
// else sell at regular pricing. lib/pricing.js applies it to every price.
import { hasDb } from './db';
import { kindOf } from './build-bundle-rules';
import { money, round2 } from './constants';

export const STOVE_BIG_RETAIL = 2000;
export const MINIMUMS = { usual: { public: 0.80, member: 0.70 }, bigStove: { public: 0.70, member: 0.60 } };

// A stove counts only where something says it is electric: its name, or a model number we know.
// Gas and dual fuel never do, and nor does one we cannot tell.
const ELECTRIC_MODEL = /^(Y?WFE|Y?WEE|MER|JB|JCB|JS6|CES|CCES|CHS|CCHS|PCHS|PHS|NE\d|LRE|LSE|LTE|FCFE|FCRE|GCRE|Y?KSE|Y?MER)/;
export function isElectricStove(unit) {
  const text = `${unit.title || ''} ${unit.description || ''}`;
  if (/dual[- ]?fuel|\bgas\b|propane/i.test(text)) return false;
  if (/\belectric\b|\binduction\b/i.test(text)) return true;
  return ELECTRIC_MODEL.test(String(unit.model || '').trim().toUpperCase());
}

// Units the owner wants left at their own price (2026-12-11).
const NO_MINIMUM = new Set([
  'SS-114240-002', // Café dishwasher
  'S-ORD116275-019', // Forno commercial dishwasher
  'S-ORD116275-020', // Forno commercial dishwasher
  'S-ORD116266-022', // Café electric stove
  'S-ORD116275-048', // Café induction stove
  'S-ORD116275-049', // Café induction stove
]);

// Midea top-load washers are one price everywhere (owner, 2026-12-24), under the usual washer minimum.
// Members keep paying what 70% of their $599 retail came to.
export const MIDEA_TOP_LOAD_PRICE = 499.99;
const MIDEA_TOP_LOAD_MEMBER = 419.30;
// Midea's 18 cu ft French door fridge is one price everywhere too (owner, 2026-12-25).
export const MIDEA_18_FRIDGE_PRICE = 699.99;
export function fixedPriceFor(unit) {
  const make = String(unit.make || '').trim();
  const model = String(unit.model || '').trim().toUpperCase();
  if (!/^midea$/i.test(make)) return null;
  if (/^MRF18B4/.test(model)) return MIDEA_18_FRIDGE_PRICE;
  return /^ML(TW|V)\d/.test(model) ? MIDEA_TOP_LOAD_PRICE : null;
}

// Prices end in .49 / .99, so being short by under a dollar is not a breach.
const SLACK = 1;

// { public, member } in dollars, or null where no rule applies or there is no retail to measure against.
export function minimumFor(unit) {
  if (NO_MINIMUM.has(unit.id) || NO_MINIMUM.has(unit.sku)) return null;
  const fixed = fixedPriceFor(unit);
  const kind = kindOf(unit);
  const stove = kind === 'range' && isElectricStove(unit);
  if (kind !== 'washer' && kind !== 'dishwasher' && !stove) return null;
  const retail = unit.retailAuto ? 0 : Number(unit.compareAt ?? unit.compare_at) || 0;
  if (!(retail > 0)) return null;
  const share = stove && retail > STOVE_BIG_RETAIL ? MINIMUMS.bigStove : MINIMUMS.usual;
  const min = { retail, public: round2(retail * share.public), member: round2(retail * share.member), share };
  if (fixed) return { ...min, public: Math.min(min.public, fixed), member: Math.min(min.member, MIDEA_TOP_LOAD_MEMBER) };
  return min;
}

export const isUnder = (price, minimum) => Number(price) < Number(minimum) - SLACK;

// The refusal for a tool about to set a price too low; '' when it is fine. who: 'public' | 'member'.
export function minimumProblem(unit, price, who = 'public') {
  const m = minimumFor(unit);
  if (!m || !isUnder(price, m[who])) return '';
  const name = `${unit.make || ''} ${unit.model || ''}`.trim() || unit.sku || unit.id;
  return `${name} retails at ${money(m.retail)}, so ${who === 'member' ? 'a member' : 'the public'} price cannot go under ${money(m[who])} (${Math.round(m.share[who] * 100)}%). Nothing was changed.`;
}

// Pure. rows: [{ unit, price, memberPrice }].
export function findUnder(rows) {
  const out = { public: [], member: [], checked: 0 };
  for (const { unit, price, memberPrice } of rows) {
    const m = minimumFor(unit);
    if (!m) continue;
    out.checked++;
    const base = { sku: unit.id, name: `${unit.make || ''} ${unit.model || ''}`.trim(), retail: m.retail };
    if (isUnder(price, m.public)) out.public.push({ ...base, price, minimum: m.public });
    if (memberPrice != null && isUnder(memberPrice, m.member)) out.member.push({ ...base, price: memberPrice, minimum: m.member });
  }
  const worst = (a, b) => (b.minimum - b.price) - (a.minimum - a.price);
  out.public.sort(worst); out.member.sort(worst);
  return out;
}

// Our own stock on sale now, priced exactly as the shop and a member would see it.
export async function priceMinimumReport() {
  if (!hasDb()) return findUnder([]);
  const { getAvailable } = await import('./inventory');
  const { unitPrices } = await import('./pricing');
  const { clearanceMap } = await import('./clearance');
  const { consignmentFloors } = await import('./consignment');
  const { getMemberRates } = await import('./member-rates');
  const units = (await getAvailable()).filter((u) => !u.comingSoon && !u.marketplace && !u.vesta);
  const cmap = await clearanceMap();
  const floors = await consignmentFloors(units.map((u) => u.id));
  const { rates, overrides } = await getMemberRates();
  const rows = units.map((unit) => {
    const p = unitPrices(unit, { cl: cmap.get(unit.id), floor: floors.get(unit.id)?.floor || 0, member: true, rates, overrides });
    return { unit, price: p.clientPrice, memberPrice: p.price };
  });
  return findUnder(rows);
}
