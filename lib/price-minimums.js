// The lowest we sell laundry and stoves for, as a share of retail (owner, 2026-12-10):
//   washers, dryers, laundry centres/combos, and stoves up to $2,000 retail: 80% public, 70% members.
//   stoves over $2,000 retail may go "a bit cheaper": 70% / 60% (our figure, his to change).
// This WATCHES and stops the Manager lowering a price past it. It does not change any price.
import { hasDb } from './db';
import { kindOf } from './build-bundle-rules';
import { money, round2 } from './constants';

export const STOVE_BIG_RETAIL = 2000;
export const MINIMUMS = { usual: { public: 0.80, member: 0.70 }, bigStove: { public: 0.70, member: 0.60 } };
const LAUNDRY = new Set(['washer', 'dryer', 'combo']);
// Prices end in .49 / .99, so being short by under a dollar is not a breach.
const SLACK = 1;

// { public, member } in dollars, or null where no rule applies or there is no retail to measure against.
export function minimumFor(unit) {
  const kind = kindOf(unit);
  if (!LAUNDRY.has(kind) && kind !== 'range') return null;
  const retail = Number(unit.compareAt ?? unit.compare_at) || 0;
  if (!(retail > 0)) return null;
  const share = kind === 'range' && retail > STOVE_BIG_RETAIL ? MINIMUMS.bigStove : MINIMUMS.usual;
  return { retail, public: round2(retail * share.public), member: round2(retail * share.member), share };
}

export const isUnder = (price, minimum, pieces = 1) => Number(price) < Number(minimum) - SLACK * pieces;

// The refusal for a tool about to set a price too low; '' when it is fine. who: 'public' | 'member'.
export function minimumProblem(unit, price, who = 'public') {
  const m = minimumFor(unit);
  if (!m || !isUnder(price, m[who])) return '';
  const name = `${unit.make || ''} ${unit.model || ''}`.trim() || unit.sku || unit.id;
  return `${name} retails at ${money(m.retail)}, so ${who === 'member' ? 'a member' : 'the public'} price cannot go under ${money(m[who])} (${Math.round(m.share[who] * 100)}%). Nothing was changed.`;
}

// Pure. rows: [{ unit, price, memberPrice }], sets: [{ title, price, units }].
export function findUnder(rows, sets = []) {
  const out = { public: [], member: [], sets: [], checked: 0 };
  for (const { unit, price, memberPrice } of rows) {
    const m = minimumFor(unit);
    if (!m) continue;
    out.checked++;
    const base = { sku: unit.id, name: `${unit.make || ''} ${unit.model || ''}`.trim(), retail: m.retail };
    if (isUnder(price, m.public)) out.public.push({ ...base, price, minimum: m.public });
    if (memberPrice != null && isUnder(memberPrice, m.member)) out.member.push({ ...base, price: memberPrice, minimum: m.member });
  }
  for (const s of sets) {
    const mins = (s.units || []).map(minimumFor);
    if (!mins.length || mins.some((m) => !m)) continue;
    const minimum = round2(mins.reduce((a, m) => a + m.public, 0));
    if (isUnder(s.price, minimum, mins.length)) out.sets.push({ name: s.title, price: s.price, minimum, retail: round2(mins.reduce((a, m) => a + m.retail, 0)) });
  }
  const worst = (a, b) => (b.minimum - b.price) - (a.minimum - a.price);
  out.public.sort(worst); out.member.sort(worst); out.sets.sort(worst);
  return out;
}

// Our own stock on sale now, priced exactly as the shop and a member would see it.
export async function priceMinimumReport() {
  if (!hasDb()) return findUnder([]);
  const { getAvailable } = await import('./inventory');
  const { unitPrices, decorate } = await import('./pricing');
  const { clearanceMap } = await import('./clearance');
  const { consignmentFloors } = await import('./consignment');
  const { getMemberRates } = await import('./member-rates');
  const { liveBundles } = await import('./bundles');
  const units = (await getAvailable()).filter((u) => !u.comingSoon && !u.marketplace && !u.vesta);
  const cmap = await clearanceMap();
  const floors = await consignmentFloors(units.map((u) => u.id));
  const { rates, overrides } = await getMemberRates();
  const rows = units.map((unit) => {
    const p = unitPrices(unit, { cl: cmap.get(unit.id), floor: floors.get(unit.id)?.floor || 0, member: true, rates, overrides });
    return { unit, price: p.clientPrice, memberPrice: p.price };
  });
  return findUnder(rows, await liveBundles(await decorate(units, null)));
}
