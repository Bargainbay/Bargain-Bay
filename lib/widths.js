// How wide an appliance is, for the "will it fit" filter. Pure and client-safe.
//
// A wrong width is a delivery that does not go in, so a width is only ever one somebody STATED: the
// listing title, the unit's spec sheet (data/specs.json), or data/model-specs.json (confirmed per
// model from a manufacturer or retailer page, with the source kept). It is never read off a model
// number. A unit with no stated width is left out of a width filter, and the page says how many.
import { parseTitle } from './specs';

export const WIDTH_OPTIONS = [24, 28, 30, 33, 36];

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

// "Fits up to 30 in.": a 29.9 in. range fits, and so does a 30. A quarter inch of rounding in a
// stated width (30.25 sold as a 30) is not allowed through: it would not fit a 30 in. gap.
export const fitsWidth = (widthIn, max) => !!widthIn && Number(widthIn) <= Number(max) + 0.01;
