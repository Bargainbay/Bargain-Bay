// How wide an appliance is, and which SIZE a shopper would call it. Pure and client-safe.
//
// A wrong width is a delivery that does not go in, so a width is only ever one somebody STATED: the
// listing title, the unit's spec sheet (data/specs.json), or data/model-specs.json (confirmed per
// model from a manufacturer or retailer page, with the source kept). It is never read off a model
// number. A unit with no stated width is left out of a size filter, and the page says how many.
import { parseTitle } from './specs';

// The sizes each kind of appliance is sold in (owner, 2026-12-05). Shoppers need THAT size, not
// "up to" it. A unit in a size not listed here (a 42 in. fridge) still gets its own button.
const LAUNDRY = [24, 27, 29];
const FRIDGE = [24, 28, 30, 33, 36];
const COOKING = [24, 30, 36, 48];
export const SIZE_SETS = {
  Refrigerator: FRIDGE, Freezer: FRIDGE,
  Range: COOKING, Cooktop: COOKING, 'Range Hood': COOKING,
  'Wall Oven': [24, 27, 30], 'Warming Drawer': [24, 27, 30],
  Microwave: [24, 30],
  Dishwasher: [18, 24],
  Washer: LAUNDRY, Dryer: LAUNDRY, 'Laundry Centre': LAUNDRY, 'Washer Dryer Combo': LAUNDRY,
  'All in One': LAUNDRY, 'Laundry Pedestal': LAUNDRY,
  'Beverage Center': [15, 24], 'Wine Cooler': [15, 24]
};

// The size class of a stated width: a 29.875 in. range is a 30, a 35.75 in. fridge is a 36, a
// 27.625 in. fridge is a 28. Up to half an inch over and two inches under a standard size counts
// as it; anything else keeps its own whole number. null: no stated width, or not sold by size.
export function sizeClass(category, widthIn) {
  const set = SIZE_SETS[category];
  const w = Number(widthIn);
  if (!set || !(w > 0)) return null;
  const hit = set.find((s) => w <= s + 0.5 && w >= s - 2);
  return hit || Math.round(w);
}

const key = (s) => String(s || '').trim().toUpperCase();

const sane = (n) => (Number.isFinite(n) && n >= 10 && n <= 100 ? n : null);

export function widthIndex(specs = {}, modelWidths = {}) {
  const byModel = new Map();
  for (const s of Object.values(specs)) {
    if (s?.model && sane(Number(s.width_in))) byModel.set(key(s.model), Number(s.width_in));
  }
  for (const [model, v] of Object.entries(modelWidths)) {
    if (sane(Number(v?.width))) byModel.set(key(model), Number(v.width));
  }
  return byModel;
}

export function widthInches(unit, { specs = {}, byModel = new Map() } = {}) {
  const own = sane(Number(specs[unit?.id]?.width_in));
  if (own) return own;
  const model = byModel.get(key(unit?.model));
  if (model) return model;
  return sane(parseInt(parseTitle(unit?.title).width, 10));
}

// "Fits up to 30 in.": only for arrival alerts saved before sizes could be picked.
export const fitsWidth = (widthIn, max) => !!widthIn && Number(widthIn) <= Number(max) + 0.01;
