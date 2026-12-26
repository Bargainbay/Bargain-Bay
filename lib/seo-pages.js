// Permanent search pages: one per category, per brand and per model. A unit's own page dies when
// the unit sells; these stay. NO server imports, so the sitemap, pages and tests share one rule.
import { COLLECTIONS } from './constants';
import { normalizeMake } from './make';

export const slugify = (s) => String(s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export const categoryPath = (slug) => `/category/${slug}`;
export const categoryBySlug = (slug) => COLLECTIONS.find((c) => c.slug === slug) || null;

export const CATEGORY_INTROS = {
  'refrigerators': 'Fridges and freezers at liquidation prices: French door, bottom mount, top mount, side by side and counter depth. Measure your opening and doorways before you choose.',
  'washers-dryers': 'Washers, dryers, laundry centres and pairs from name brands. Check your space, venting and whether you need an electric or gas dryer.',
  'dishwashers': 'Built-in dishwashers from name brands, well under retail. Check your cabinet opening and the finish you want.',
  'ranges-ovens': 'Electric, induction and gas ranges, wall ovens and cooktops. Confirm your fuel type and width before you buy.',
  'microwaves-hoods': 'Over-the-range and countertop microwaves and range hoods. Check the width above your stove and how it vents.',
  'massage-chairs': 'Massage chairs priced well under retail. Book a visit to try one before you buy.',
  'tvs': 'Televisions at liquidation prices, with pickup in Pickering and delivery across the GTA.',
  'small-appliances': 'Small appliances, vacuums, air conditioners, dehumidifiers and more.',
  'under-500': 'Everything priced under $500 right now. Stock changes often, so check back.'
};

// A make is a brand page only if it looks like a name, not a typed description.
export function brandName(make) {
  const m = normalizeMake(make);
  return m && m.length <= 24 && !/["\d]/.test(m) && slugify(m) ? m : '';
}
export const brandPath = (make) => (brandName(make) ? `/brands/${slugify(brandName(make))}` : null);

// A model needs a real model number: letters and digits, no sentence.
export function modelSlug(unit) {
  const model = String(unit?.pageModel || unit?.model || '').trim();
  if (unit?.vesta || unit?.marketplace || !brandName(unit?.make)) return null;
  if (model.length < 4 || model.length > 30 || !/\d/.test(model) || model.split(/\s+/).length > 2) return null;
  return slugify(`${brandName(unit.make)} ${model}`);
}
export const modelPath = (unit) => (modelSlug(unit) ? `/models/${modelSlug(unit)}` : null);

export function brandList(units = []) {
  const map = new Map();
  for (const u of units) {
    const name = brandName(u.make);
    if (!name) continue;
    const slug = slugify(name);
    if (!map.has(slug)) map.set(slug, { slug, name, units: [] });
    map.get(slug).units.push(u);
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function modelList(units = []) {
  const map = new Map();
  for (const u of units) {
    const slug = modelSlug(u);
    if (!slug) continue;
    if (!map.has(slug)) map.set(slug, { slug, units: [] });
    map.get(slug).units.push(u);
  }
  return [...map.values()];
}
