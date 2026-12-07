// Create-your-own package: the discount a shopper earns by putting different
// appliances together, growing with each piece. Imports only pure modules: the
// server prices with this and the browser prints the ladder from it.
//
//   · A "piece" is a different KIND of appliance (fridge, range, dishwasher…).
//     Three fridges are one piece; accessories and small appliances are none.
//   · One unit per kind is discounted: the dearest one that qualifies.
//   · Two or more counted units of the same brand earn the matching-brand extra.
//   · No unit gives up more than it can spare above its floor (cost; cost + 20%
//     for consigned stock). The floor is worked out on the server and never sent.
import { normalizeCategory } from './category';
import { normalizeMake } from './make';
import { round2 } from './constants';

export const KINDS = {
  fridge:     { label: 'Fridge',      cats: ['Refrigerator'],     room: 'kitchen' },
  freezer:    { label: 'Freezer',     cats: ['Freezer'],          room: 'kitchen' },
  range:      { label: 'Range',       cats: ['Range'],            room: 'kitchen' },
  cooktop:    { label: 'Cooktop',     cats: ['Cooktop'],          room: 'kitchen' },
  oven:       { label: 'Wall oven',   cats: ['Wall Oven'],        room: 'kitchen' },
  dishwasher: { label: 'Dishwasher',  cats: ['Dishwasher'],       room: 'kitchen' },
  microwave:  { label: 'Microwave',   cats: ['Microwave'],        room: 'kitchen' },
  hood:       { label: 'Range hood',  cats: ['Range Hood'],       room: 'kitchen' },
  beverage:   { label: 'Beverage & wine', cats: ['Beverage Center', 'Wine Cooler'], room: 'kitchen' },
  washer:     { label: 'Washer',      cats: ['Washer'],           room: 'laundry' },
  dryer:      { label: 'Dryer',       cats: ['Dryer'],            room: 'laundry' },
  combo:      { label: 'Laundry centre', cats: ['Laundry Centre', 'Washer Dryer Combo', 'All in One'], room: 'laundry' }
};

export const ROOMS = { kitchen: 'kitchen', laundry: 'laundry room' };

const BY_CAT = new Map(Object.entries(KINDS).flatMap(([k, v]) => v.cats.map((c) => [c, k])));
export const kindOf = (u) => BY_CAT.get(normalizeCategory(u?.category, u || {})) || null;

// "Café" and "GE Café" are one make; accents and punctuation don't split a brand.
export function brandKey(make) {
  const k = normalizeMake(make).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  return k === 'gecafe' ? 'cafe' : k;
}

export const DEFAULT_BUILD_RULES = {
  enabled: true,
  tiers: [{ pieces: 2, pct: 5 }, { pieces: 3, pct: 8 }, { pieces: 4, pct: 10 }, { pieces: 5, pct: 12 }],
  brandPct: 3,
  minPrice: 200,          // a unit listed under this does not count as a piece
  includeClearance: false // a unit already marked down earns nothing extra
};

export const BUILD_LIMITS = { pct: 30, brandPct: 10, minPrice: 5000 };

const num = (v, lo, hi, fallback) => {
  if (v === '' || v == null) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, round2(n))) : fallback;
};

// Whatever was saved or typed, as rules that can be priced with. A bigger package
// never earns less than a smaller one.
export function cleanBuildRules(input) {
  const d = DEFAULT_BUILD_RULES;
  const r = input && typeof input === 'object' ? input : {};
  let best = 0;
  const tiers = d.tiers.map((t) => {
    const given = Array.isArray(r.tiers) ? r.tiers.find((x) => Number(x?.pieces) === t.pieces) : null;
    best = Math.max(best, num(given?.pct, 0, BUILD_LIMITS.pct, t.pct));
    return { pieces: t.pieces, pct: best };
  });
  return {
    enabled: r.enabled === undefined ? d.enabled : !!r.enabled,
    tiers,
    brandPct: num(r.brandPct, 0, BUILD_LIMITS.brandPct, d.brandPct),
    minPrice: num(r.minPrice, 0, BUILD_LIMITS.minPrice, d.minPrice),
    includeClearance: r.includeClearance === undefined ? d.includeClearance : !!r.includeClearance
  };
}

export const tierFor = (pieces, rules) => [...rules.tiers].reverse().find((t) => pieces >= t.pieces)?.pct || 0;

// units: [{ id, category, make, price, eligible, floor }] with authoritative prices.
export function quoteBuild(units, rules) {
  const empty = { discount: 0, pieces: 0, pct: 0, brandPct: 0, counted: [], next: null };
  if (!rules?.enabled) return empty;
  const byKind = new Map();
  for (const u of units || []) {
    const kind = kindOf(u);
    const price = Number(u.price) || 0;
    if (!kind || u.eligible === false || price <= 0 || price < rules.minPrice) continue;
    if (!byKind.has(kind) || price > byKind.get(kind).price) byKind.set(kind, { ...u, price, kind });
  }
  const counted = [...byKind.values()];
  const pieces = counted.length;
  const pct = tierFor(pieces, rules);
  const next = rules.tiers.find((t) => t.pieces > pieces && t.pct > pct) || null;
  if (!pct) return { ...empty, pieces, next };
  const brands = new Map();
  for (const u of counted) {
    const b = brandKey(u.make);
    if (b) brands.set(b, (brands.get(b) || 0) + 1);
  }
  let discount = 0;
  let matched = false;
  for (const u of counted) {
    const same = rules.brandPct > 0 && brands.get(brandKey(u.make)) >= 2;
    const spare = Math.max(0, round2(u.price - Math.max(0, Number(u.floor) || 0)));
    const off = Math.min(round2(u.price * ((pct + (same ? rules.brandPct : 0)) / 100)), spare);
    if (same && off > 0) matched = true;
    discount = round2(discount + off);
  }
  return { discount, pieces, pct, brandPct: matched ? rules.brandPct : 0, counted: counted.map((u) => u.id), next };
}

// Which kinds to offer next, given what is already picked. `anchor` decides the room.
export function missingKinds(units, anchor = null) {
  const have = new Set((units || []).map(kindOf).filter(Boolean));
  const room = KINDS[kindOf(anchor) || [...have].pop()]?.room;
  if (!room) return [];
  if (room === 'laundry') {
    if (have.has('combo')) return [];
    return ['washer', 'dryer'].filter((k) => !have.has(k));
  }
  const out = ['fridge'];
  if (have.has('cooktop')) out.push('oven');
  else if (have.has('oven')) out.push('cooktop');
  else out.push('range');
  out.push('dishwasher', 'microwave', 'hood');
  return out.filter((k) => !have.has(k));
}

// Candidates of one kind, best first: the anchor's brand, then closest in price class.
export function rankPairs(candidates, anchor) {
  const brand = brandKey(anchor?.make);
  const price = Number(anchor?.price) || 0;
  const gap = (u) => (price > 0 && u.price > 0 ? Math.abs(Math.log(u.price / price)) : 0);
  const same = (u) => (brand && brandKey(u.make) === brand ? 0 : 1);
  return [...candidates].sort((a, b) => same(a) - same(b) || gap(a) - gap(b) || a.price - b.price);
}
