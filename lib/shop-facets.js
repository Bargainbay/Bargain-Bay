// The /shop filters, and the number beside each choice. Pure and client-safe.
//
// A dropdown's counts are of the units you would get by picking that choice with
// every OTHER filter left as it is. The Brand list used to count the whole store,
// so "Frigidaire (45)" showed inside Ranges & Ovens, which had 10 (2026-11-30).
import { COLLECTIONS, collectionFilter } from './constants';
import { matchesQuery } from './search-terms';
import { fitsWidth } from './widths';

export const PRICE_BANDS = [
  { id: '', label: 'Any price' },
  { id: '0-500', label: 'Under $500', min: 0, max: 500 },
  { id: '500-1000', label: '$500 – $1,000', min: 500, max: 1000 },
  { id: '1000-2000', label: '$1,000 – $2,000', min: 1000, max: 2000 },
  { id: '2000+', label: '$2,000+', min: 2000, max: Infinity }
];

// `skip` names the filters to leave out — the dropdown being counted.
export function filterUnits(units, f = {}, skip = []) {
  const on = (key) => (skip.includes(key) ? '' : f[key] || '');
  let l = units.filter(collectionFilter(on('collection')));
  if (on('cat')) l = l.filter((u) => u.category === on('cat'));
  if (on('style')) l = l.filter((u) => u.style === on('style'));
  if (on('cond')) l = l.filter((u) => u.condition === on('cond'));
  if (on('make')) l = l.filter((u) => u.make === on('make'));
  const band = PRICE_BANDS.find((b) => b.id && b.id === on('band'));
  if (band) l = l.filter((u) => u.price >= band.min && u.price < band.max);
  if (on('width')) l = l.filter((u) => fitsWidth(u.widthIn, on('width')));
  // Synonym + plural aware ("tvs" finds Televisions, "fridges" finds
  // Refrigerators) — see lib/search-terms.
  if (on('q').trim()) l = l.filter((u) => matchesQuery(u.kw || '', on('q')));
  return l;
}

// [{ value, count }] for one field, alphabetical. The current pick stays listed
// (at 0 if need be) so its dropdown never silently goes blank.
export function facet(units, f, key, field, skip = [key]) {
  const counts = new Map();
  for (const u of filterUnits(units, f, skip)) {
    if (u[field]) counts.set(u[field], (counts.get(u[field]) || 0) + 1);
  }
  if (f[key] && !counts.has(f[key])) counts.set(f[key], 0);
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => a.value.localeCompare(b.value));
}

// Slugs of the appliance collections with nothing in them, so menus can leave them
// out. A price collection ("Deals under $500") is not judged here. With no units
// at all nothing is called empty: that is a failed read, not an empty shop.
export function emptyCollectionSlugs(units = []) {
  if (!units.length) return [];
  return COLLECTIONS.filter((c) => c.cats && !units.some(collectionFilter(c.slug))).map((c) => c.slug);
}
