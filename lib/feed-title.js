// Titles for the Google and Meta product feeds. Shoppers search by brand, size and kind of appliance, and Google shows
// only the first ~70 characters, so those lead and the model number and condition close.
// Built only from confirmed specs (lib/model-specs.js); without them the unit keeps its own name.
import { productName } from './model-specs';

const SERIES = /\b(Bespoke|Gallery|Professional)\b/i;
// Where shoppers pick by width. Elsewhere (vacuums, TVs, air conditioners) a width is noise or wrong.
const SIZED = new Set(['Refrigerator', 'Freezer', 'Range', 'Wall Oven', 'Cooktop', 'Range Hood', 'Dishwasher',
  'Washer', 'Dryer', 'Microwave', 'Laundry Pedestal', 'Laundry Centre', 'Warming Drawer']);
const NOUNS = new Set(['Refrigerator', 'Freezer', 'Range', 'Cooktop', 'Dishwasher', 'Washer', 'Dryer', 'Microwave']);
const INCHES = /(\d{2}(?:\.\d)?)\s*-?\s*(?:inch(?:es)?\b|in\.|in\b|["”])/i;
// A row with no make column sometimes still says it in the title.
const BRAND_IN_TITLE = /^(Miele|Bosch|LG|Samsung|Frigidaire|Electrolux|Whirlpool|Maytag|KitchenAid|GE)\b/i;
const has = (text, part) => text.toLowerCase().includes(String(part).toLowerCase());

export function feedTitle(u, spec) {
  const make = String(u.make || String(u.title || '').match(BRAND_IN_TITLE)?.[1] || '').trim();
  const model = String(u.model || '').trim();
  const tail = ` (${u.condition})`;
  let name = productName(u);

  if (spec?.configuration) {
    let type = spec.configuration.replace(/^\d+(\.\d+)?[- ]?inch\s+/i, '').replace(/\b[a-z]/g, (c) => c.toUpperCase());
    if (NOUNS.has(u.category) && !has(type, u.category)) type = `${type} ${u.category}`;
    // The size the maker sells it as ("30 Inch") beats rounding the measured cabinet (29.9").
    const nominal = spec.configuration.match(INCHES)?.[1] || String(u.title || '').match(INCHES)?.[1]
      || (Number(spec.width_in) > 0 ? Math.round(spec.width_in) : '');
    const width = SIZED.has(u.category) && nominal ? `${nominal} Inch` : '';
    const capacity = String(spec.capacity || '').match(/^([\d.]+) cu\.? ?ft\.?$/i);
    const series = String(u.title || '').match(SERIES)?.[1] || '';
    const finish = spec.finish && !/^none$/i.test(spec.finish) && !has(type, spec.finish) ? spec.finish : '';
    name = [make, has(type, series) ? '' : series, width, capacity ? `${capacity[1]} Cu Ft` : '', type]
      .filter(Boolean).join(' ') + (finish ? `, ${finish}` : '') + (model ? ` - ${model}` : '');
  } else if (make && !has(name, make)) {
    name = `${make} ${name}`;
  }
  return `${name.slice(0, 150 - tail.length)}${tail}`;
}
