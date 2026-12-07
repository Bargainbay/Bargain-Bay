// Listing content helpers: title parsing (specs table), condition explainers,
// lead sentences and SEO descriptions. Pure functions, safe everywhere.
import { REFURBISHED_WARRANTY_MONTHS } from './constants';
import { specFor, sizeLine } from './model-specs.js';

// The warranty a listing promises, in words. Ours is one year unless a clearance
// row says otherwise (3 or 6 months): a page must never promise more than the
// unit carries, so every one-year sentence is re-worded for those units.
export function warrantyPhrase(months) {
  const m = Number(months);
  return m === 3 || m === 6 ? `${m}-month warranty` : 'one-year warranty';
}

// The months a listing may promise. Pages get this from decorate() (lib/pricing); the product feeds do not, so our own
// refurbished stock is capped here too. A seller's or Vesta's unit carries its own term.
export function listedWarrantyMonths(unit) {
  const m = Number(unit?.warrantyMonths) || 12;
  return unit?.condition === 'Refurbished' && !unit.vendor && !unit.marketplace && !unit.vesta
    ? Math.min(REFURBISHED_WARRANTY_MONTHS, m)
    : m;
}

// Re-words the one-year sentences of a piece of listing copy for a unit that
// carries a shorter warranty. "the same one-year warranty as everything else we
// sell" must not become "the same 3-month warranty as everything else": that
// would claim the whole shop is on 3 months, so the sentence is rewritten.
export function withWarranty(text, months) {
  const m = Number(months);
  if (m !== 3 && m !== 6) return text;
  return String(text)
    .replace(/the same one-year warranty as everything else we sell/gi, `a ${m}-month warranty`)
    .replace(/one-year warranty/gi, `${m}-month warranty`);
}

// One short, honest paragraph per condition tier.
export const CONDITION_COPY = {
  'New in Box':
    'This unit is brand new and unused, still in its original factory packaging. Our technicians verify every unit before it ships, and like everything at Bargain Bay it’s backed by our one-year warranty on top of any remaining manufacturer coverage.',
  'New Open Box':
    'This unit is new and never used — the box was opened (a floor model, repackaged unit, or customer return). Our technicians have bench-tested it and confirmed full functionality, and it’s backed by our one-year warranty. Full performance, big savings.',
  'New Scratch & Dent':
    'This unit is brand new and never used, with a cosmetic blemish from transit or handling — typically a scratch or dent, often on a side or back panel that hides against a wall or cabinet. Our technicians have bench-tested it and confirmed performance is not affected, and it’s backed by our one-year warranty.',
  // Kept for listings that carry the older wording.
  'Scratch & Dent':
    'This unit is fully functional with a cosmetic blemish — typically a scratch or dent, often on a side or back panel that hides against a wall or cabinet. Our technicians have bench-tested it and confirmed performance is not affected, and it’s backed by our one-year warranty.',
  'Like New':
    'Like New units may show small signs of use, but every one is certified tested by our technicians and confirmed fully working. It’s backed by our one-year warranty.',
  'Refurbished':
    'This unit has been professionally inspected, repaired where needed, and bench-tested back to full working order by our technicians. It carries a 3-month warranty — restored performance without the new-unit price.',
  'Used':
    'This unit is previously owned. Expect normal signs of use, but no guesswork: our technicians have bench-tested it and confirmed it works as it should, and it’s backed by our one-year warranty — not sold "as-is."',
  'Tested & Working':
    'This unit has been bench-tested by our technicians and confirmed fully functional before listing, and it’s backed by our one-year warranty. Any cosmetic notes are called out in the listing.'
};

export function conditionCopy(condition) {
  return CONDITION_COPY[condition] || CONDITION_COPY['Tested & Working'];
}

const FINISHES = [
  'Monochromatic Stainless',
  'Black Stainless',
  'Stainless Steel',
  'Radiant Silver',
  'Chrome Shadow',
  'Midnight Steel',
  'White',
  'Black'
];

export function parseTitle(title) {
  const t = String(title || '');
  const out = {};
  // The digits after a decimal point ("28.14 in.") are never a width of their own: such a title states no whole width.
  const w = t.match(/(?<![\d.])(\d{2})[ -]?(?:Inch|in\b|")/i);
  if (w) out.width = `${w[1]}"`;
  const cap = t.match(/([\d.]+)\s*cu\.?\s*ft/i);
  if (cap) out.capacity = `${cap[1]} cu. ft.`;
  const lower = t.toLowerCase();
  for (const f of FINISHES) {
    if (lower.includes(f.toLowerCase())) { out.finish = f; break; }
  }
  return out;
}

// Rows for the specs table. Rows that don't parse are skipped.
export function specRows(unit) {
  const parsed = parseTitle(unit.title);
  const spec = specFor(unit);
  const rows = [
    ['Brand', unit.make],
    ['Model', unit.model],
    ['SKU', unit.id],
    ['Category', unit.category],
    ['Condition', unit.condition],
    ['Type', spec?.configuration],
    // The confirmed dimensions have their own table; a title's width is only used without them.
    ['Width', spec?.width_in ? null : unit.widthIn ? `${unit.widthIn}"` : parsed.width],
    ['Capacity', spec?.capacity || parsed.capacity],
    ['Fuel', spec?.fuel],
    ['Finish / Colour', spec?.finish || parsed.finish]
  ];
  return rows.filter(([, v]) => v);
}

// Lead sentence: make / category / standout details pulled from the title.
export function leadSentence(unit) {
  const parsed = parseTitle(unit.title);
  const bits = [];
  if (parsed.width) bits.push(parsed.width.replace('"', '-inch'));
  if (parsed.capacity) bits.push(parsed.capacity);
  if (parsed.finish) bits.push(parsed.finish.toLowerCase());
  const detail = bits.length ? ` — ${bits.join(', ')}` : '';
  const cat = String(unit.category || 'appliance').toLowerCase();
  return `The ${unit.make} ${unit.model} is a name-brand ${cat}${detail}, at a genuine liquidation price.`;
}

// SEO description for product pages. Size comes early: "will it fit" is what people search.
export function seoDescription(unit) {
  const price = '$' + Number(unit.price).toLocaleString('en-CA', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  const spec = specFor(unit);
  const size = sizeLine(spec);
  const cap = spec?.capacity ? `${spec.capacity}, ` : '';
  return `${unit.make} ${unit.model} ${unit.category}: ${cap}${size ? `${size}. ` : ''}${unit.condition}, ${price} CAD. ${unit.comingSoon ? 'Coming soon' : 'Tested & working'}, ${warrantyPhrase(listedWarrantyMonths(unit))}. Pickering, Scarborough & GTA delivery.`;
}
