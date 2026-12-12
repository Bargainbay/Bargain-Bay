// What an appliance IS: description, features and size, by MODEL number.
// data/model-specs.json holds only facts confirmed from a manufacturer or retailer page
// (each entry keeps its source_url). The older data/specs.json (by SKU) is the fallback.
// Pure, safe on the server and in the browser. A field nobody confirmed stays absent:
// a guessed width sends a fridge back from the doorway.
import byModel from '../data/model-specs.json';
import bySku from '../data/specs.json';

const skuByModel = new Map();
for (const s of Object.values(bySku)) if (s?.model) skuByModel.set(s.model, s);

const fromOld = (s) => s && ({
  // Not s.sales_note: that was written for staff ("strong add-on", "confirm model before listing").
  configuration: s.configuration, features: s.key_features,
  width_in: s.width_in, height_in: s.height_in, depth_in: s.depth_in,
  capacity: s.capacity, finish: s.finish, fuel: s.fuel, source_url: s.source_url
});

// Filled by the Manager (lib/spec-finder.js); warmed with the model photos.
let auto = {};
export function setAutoSpecs(map) { auto = map && typeof map === 'object' ? map : {}; }

export function specFor(unit) {
  const model = unit?.model;
  if (!model || unit.vesta) return null;
  return byModel[model] || auto[model] || fromOld(skuByModel.get(model)) || null;
}

const num = (v) => (Number(v) > 0 ? Number(v) : null);

export function dimensions(spec) {
  const out = [['Width', num(spec?.width_in)], ['Height', num(spec?.height_in)], ['Depth', num(spec?.depth_in)]]
    .filter(([, v]) => v);
  return out.map(([label, inches]) => ({ label, inches, cm: Math.round(inches * 25.4) / 10 }));
}

// "29.8\" W x 68.9\" H x 31.4\" D", only the sides we know.
export function sizeLine(spec) {
  return dimensions(spec).map((d) => `${d.inches}" ${d.label[0]}`).join(' x ');
}

// Some tracker titles are just the make and model ("ELECTROLUX EPWD257UTT"), which says nothing
// to a shopper or to Google. Those, and only those, are built from the confirmed configuration.
export function productName(unit) {
  const title = String(unit?.title || '').trim();
  const make = String(unit?.make || '').trim();
  const model = String(unit?.model || '').trim();
  const rest = [make, model].filter(Boolean)
    .reduce((t, part) => t.split(new RegExp(part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')).join(' '), title)
    .replace(/[^a-z0-9]+/gi, ' ').trim();
  if (title && rest) return title;
  const spec = specFor(unit);
  const what = spec?.configuration || unit?.category || 'Appliance';
  return [make, what, model].filter(Boolean).join(' ');
}

export function modelsWithoutSpecs(units) {
  const out = new Set();
  for (const u of units || []) {
    if (!u?.model || u.vesta || u.marketplace) continue;
    if (!dimensions(specFor(u)).length) out.add(`${u.make || ''} ${u.model}`.trim());
  }
  return [...out].sort();
}
