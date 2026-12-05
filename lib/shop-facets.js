// The /shop filters, and the number beside each choice. Pure and client-safe.
//
// A choice's count is of the units you would get by ticking it with every OTHER filter left as it
// is. The Brand list used to count the whole store, so "Frigidaire (45)" showed inside Ranges &
// Ovens, which had 10 (2026-11-30).
import { COLLECTIONS, collectionFilter } from './constants';
import { matchesQuery } from './search-terms';
import { SIZE_SETS } from './widths';

export const PRICE_BANDS = [
  { id: '0-500', label: 'Under $500', min: 0, max: 500 },
  { id: '500-1000', label: '$500 – $1,000', min: 500, max: 1000 },
  { id: '1000-2000', label: '$1,000 – $2,000', min: 1000, max: 2000 },
  { id: '2000+', label: '$2,000+', min: 2000, max: Infinity }
];

// Filters you can tick several of -> the unit field each one reads. Within one, any tick matches;
// across them, all must. Features are the exception: each tick must be there.
export const MULTI = {
  size: 'sizeIn', type: 'style', depth: 'depth', fuel: 'fuel', cap: 'capBand',
  feature: 'features', band: 'price', make: 'make', cond: 'condition', finish: 'finish'
};
// Cleared when the kind of appliance changes: a 28 in. fridge tick means nothing on dryers.
export const PER_APPLIANCE = ['size', 'type', 'depth', 'fuel', 'cap', 'feature'];

export const emptyFilters = () => ({ q: '', collection: '', cat: '', ...Object.fromEntries(Object.keys(MULTI).map((k) => [k, []])) });

// From the address (?size=30,36&type=French%20Door) and back.
export function parseFilters(params = {}, base = {}) {
  const f = emptyFilters();
  const one = (v) => String((Array.isArray(v) ? v[0] : v) || '');
  f.q = one(params.q);
  const col = one(params.collection) || base.collection || '';
  f.collection = COLLECTIONS.some((c) => c.slug === col) ? col : '';
  f.cat = one(params.cat);
  for (const k of Object.keys(MULTI)) f[k] = one(params[k]).split(',').filter(Boolean);
  // Links sent before sizes could be picked said ?width=30.
  if (!f.size.length && one(params.width)) f.size = [one(params.width)];
  return f;
}

export function filterParams(f, base = {}) {
  const out = {};
  if (f.q) out.q = f.q;
  if ((f.collection || '') !== (base.collection || '')) out.collection = f.collection || 'all';
  if (f.cat) out.cat = f.cat;
  for (const k of Object.keys(MULTI)) if (f[k]?.length) out[k] = f[k].join(',');
  return out;
}

export function matchesPick(u, key, value) {
  if (key === 'band') {
    const b = PRICE_BANDS.find((x) => x.id === value);
    return !!b && u.price >= b.min && u.price < b.max;
  }
  if (key === 'feature') return !!u.features?.includes(value);
  return String(u[MULTI[key]] ?? '') === value;
}

// `skip` names the filters to leave out — the one being counted.
export function filterUnits(units, f = {}, skip = []) {
  const on = (key) => (skip.includes(key) ? '' : f[key] || '');
  let l = units.filter(collectionFilter(on('collection')));
  if (on('cat')) l = l.filter((u) => u.category === on('cat'));
  for (const key of Object.keys(MULTI)) {
    const picks = on(key);
    if (!picks || !picks.length) continue;
    const test = (u) => (v) => matchesPick(u, key, v);
    l = l.filter((u) => (key === 'feature' ? picks.every(test(u)) : picks.some(test(u))));
  }
  // Synonym + plural aware ("tvs" finds Televisions, "fridges" finds
  // Refrigerators) — see lib/search-terms.
  if ((on('q') || '').trim()) l = l.filter((u) => matchesQuery(u.kw || '', on('q')));
  return l;
}

// [{ value, count }] for one filter. Anything ticked stays listed (at 0 if need be), so it can
// always be unticked.
export function facet(units, f, key) {
  const field = key === 'cat' ? 'category' : MULTI[key];
  const skip = key === 'cat' ? ['cat', ...PER_APPLIANCE] : key === 'feature' ? [] : [key];
  const base = filterUnits(units, f, skip);
  const counts = new Map();
  const add = (v, n = 1) => { if (v !== null && v !== undefined && v !== '') counts.set(String(v), (counts.get(String(v)) || 0) + n); };
  if (key === 'band') {
    for (const b of PRICE_BANDS) add(b.id, base.filter((u) => matchesPick(u, key, b.id)).length);
  } else {
    for (const u of base) {
      if (key === 'feature') (u.features || []).forEach((x) => add(x));
      else add(u[field]);
    }
  }
  const picked = key === 'cat' ? (f.cat ? [f.cat] : []) : f[key] || [];
  for (const v of picked) if (!counts.has(v)) counts.set(v, 0);
  const out = [...counts].map(([value, count]) => ({ value, count }));
  if (key === 'band') return out.filter((o) => o.count || picked.includes(o.value));
  return out.sort((a, b) => a.value.localeCompare(b.value, undefined, { numeric: true }));
}

// The width buttons for the appliance(s) being looked at: its standard sizes (greyed out when
// none is in stock) plus any other size actually here. Empty when no kind of appliance is chosen.
export function sizeChoices(units, f) {
  const col = COLLECTIONS.find((c) => c.slug === f.collection);
  const cats = f.cat ? [f.cat] : col?.cats;
  if (!cats) return [];
  const counts = new Map(facet(units, f, 'size').map((o) => [o.value, o.count]));
  const here = new Set(units.filter(collectionFilter(f.collection)).map((u) => u.category));
  for (const c of cats) if (f.cat || here.has(c)) for (const s of SIZE_SETS[c] || []) if (!counts.has(String(s))) counts.set(String(s), 0);
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => a.value - b.value);
}

// Slugs of the appliance collections with nothing in them, so menus can leave them
// out. A price collection ("Deals under $500") is not judged here. With no units
// at all nothing is called empty: that is a failed read, not an empty shop.
export function emptyCollectionSlugs(units = []) {
  if (!units.length) return [];
  return COLLECTIONS.filter((c) => c.cats && !units.some(collectionFilter(c.slug))).map((c) => c.slug);
}
