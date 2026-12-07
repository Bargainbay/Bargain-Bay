// What the shop filters on, worked out for each unit: size, type, depth, fuel, colour, capacity,
// features. Pure and client-safe. Same rule as widths: only what somebody STATED (the listing
// title or the confirmed spec for the model). Unstated stays blank, never guessed.
import { styleFor } from './styles';
import { sizeClass } from './widths';
import { parseTitle } from './specs';

export const CAPACITY_BANDS = ['Under 15 cu. ft.', '15 – 19.9 cu. ft.', '20 – 24.9 cu. ft.', '25 cu. ft. & up'];

const COOKS_BY_FUEL = ['Range', 'Cooktop', 'Dryer'];
const COLD = ['Refrigerator', 'Freezer'];

function fuelOf(category, text) {
  if (!COOKS_BY_FUEL.includes(category)) return null;
  if (/dual[- ]fuel/.test(text)) return 'Dual Fuel';
  if (/induction/.test(text)) return 'Induction';
  if (/\bgas\b|propane/.test(text)) return 'Gas';
  if (/electric|smoothtop|radiant/.test(text)) return 'Electric';
  return null;
}

// "Counter-depth" only when stated. A free-standing fridge 33 in. deep or more is standard depth
// whatever the listing says; anything shallower that doesn't say is left blank.
function depthOf(category, text, spec, style) {
  if (category !== 'Refrigerator') return null;
  if (/counter[- ]?depth/.test(text)) return 'Counter-depth';
  if (/standard[- ]?depth/.test(text)) return 'Standard depth';
  if (Number(spec?.depth_in) >= 33 && !['Built-In', 'Compact & Bar', 'Beverage & Wine'].includes(style)) return 'Standard depth';
  return null;
}

export function colourOf(finish) {
  const f = String(finish || '').toLowerCase();
  if (!f) return null;
  if (/panel[- ]ready/.test(f)) return 'Panel Ready';
  if (/black stainless|black steel/.test(f)) return 'Black Stainless';
  if (/stainless|brushed steel|clean touch steel/.test(f)) return 'Stainless Steel';
  if (/white/.test(f)) return 'White';
  if (/black/.test(f)) return 'Black';
  return 'Other';
}

function capacityOf(category, unit, spec) {
  if (!COLD.includes(category)) return null;
  const n = parseFloat(spec?.capacity || parseTitle(unit.title).capacity);
  if (!(n > 0)) return null;
  return CAPACITY_BANDS[n < 15 ? 0 : n < 20 ? 1 : n < 25 ? 2 : 3];
}

const OVENS = ['Range', 'Wall Oven'];
const WASH = ['Washer', 'Dryer', 'Laundry Centre', 'Washer Dryer Combo', 'All in One'];
// [label, categories, what says yes, what takes it back]
const FEATURES = [
  ['Water dispenser', ['Refrigerator'], /water[^;]*dispenser|dispenser for water/, /\bno\b[^;]*dispenser|dispenser[- ]ready/],
  ['Ice maker', COLD, /ice ?maker|ice and water dispenser|craft ice/, /\bno\b[^;]*\bice\b|ice ?maker[- ]ready|sold separately|optional|\bkit\b/],
  ['Garage ready', COLD, /garage[- ]ready/],
  ['Convection', [...OVENS, 'Microwave'], /convection/, /no convection/],
  ['Air fry', OVENS, /air[- ]?fry/, /no air[- ]?fry/],
  ['Self-clean', OVENS, /self[- ]?clean/, /no self[- ]?clean/],
  ['Steam', [...WASH], /steam/, /no steam/],
  ['Panel ready', ['Refrigerator', 'Dishwasher'], /panel[- ]ready|custom panel/],
  ['Stainless tub', ['Dishwasher'], /stainless( steel)? (tub|interior)/],
  ['Wi-Fi', [...COLD, ...OVENS, ...WASH, 'Dishwasher', 'Range Hood', 'Microwave'], /wi-?fi|thinq/, /no wi-?fi/],
  ['ENERGY STAR', [...COLD, ...WASH, 'Dishwasher'], /energy star/, /not energy star/]
];

function featuresOf(category, lines) {
  return FEATURES
    .filter(([, cats, yes, no]) => cats.includes(category) && lines.some((l) => yes.test(l) && !(no && no.test(l))))
    .map(([label]) => label);
}

export function attributesFor(unit, spec, widthIn) {
  const category = unit.category;
  const head = [spec?.configuration, unit.title].filter(Boolean).join(' ').toLowerCase();
  const extra = spec?.features || spec?.key_features || [];
  const lines = [spec?.configuration, unit.title, spec?.finish, ...(Array.isArray(extra) ? extra : [extra])]
    .filter(Boolean).map((l) => String(l).toLowerCase());
  // A Vesta item carries its maker's own subcategory; ours is used first so the names match.
  const style = styleFor(unit, spec) || (unit.vesta ? unit.style || null : null);
  return {
    widthIn: widthIn || null,
    sizeIn: sizeClass(category, widthIn),
    style,
    depth: depthOf(category, head, spec, style),
    fuel: fuelOf(category, `${head} ${String(spec?.fuel || '').toLowerCase()}`),
    finish: colourOf(spec?.finish || parseTitle(unit.title).finish),
    capBand: capacityOf(category, unit, spec),
    features: featuresOf(category, lines)
  };
}
