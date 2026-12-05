// New arrivals week (owner, 2026-11-30): what the three homepage banners say, worked out from the LIVE catalogue so the
// count, the saving and the pictures are always real units from the new lot. NO scarcity wording (owner's rule).
export const ARRIVALS_LOT = 'S-ORD116275-';

export const arrivalUnits = (units = []) =>
  units.filter((u) => String(u.id).startsWith(ARRIVALS_LOT) && u.condition === 'New Scratch & Dent' && !u.vendor);

const hasPhoto = (u) => !!u.image && !u.image.endsWith('.svg');
const pctOffRetail = (u) => (u.compareAt > u.price ? Math.round((1 - u.price / u.compareAt) * 100) : 0);

// The cheapest photographed unit of a kind; wine coolers are not what anybody means by a fridge.
function pick(units, category) {
  return units
    .filter((u) => u.category === category && hasPhoto(u) && !/wine|beverage|compact/i.test(u.title || ''))
    .sort((a, b) => a.price - b.price)[0]?.image;
}

function shelf(units, categories) {
  const chosen = categories.map((c) => pick(units, c)).filter(Boolean);
  // A kind that has sold out is replaced by any other photographed unit, so a banner is never left with a gap.
  for (const u of units) {
    if (chosen.length >= 3) break;
    if (hasPhoto(u) && !chosen.includes(u.image)) chosen.push(u.image);
  }
  return chosen.slice(0, 3);
}

/**
 * What a new-arrivals email shows: the cheapest unit of each kind of appliance (owner: cheapest first, never the most
 * expensive). Accessories and little coolers are not what leads an appliance advert.
 */
export function cheapestOfEachKind(units = []) {
  const best = new Map();
  for (const u of units) {
    if (!hasPhoto(u) || /pedestal/i.test(u.category || '') || /wine|beverage|compact/i.test(u.title || '')) continue;
    const had = best.get(u.category);
    if (!had || u.price < had.price) best.set(u.category, u);
  }
  return [...best.values()].sort((a, b) => a.price - b.price);
}

/**
 * The 12 Days of Giveaways slide, put in front of the arrivals slides while the giveaway runs (owner, 2026-12-04: the
 * giveaway must be in the hero from the day entries open, not only once this slideshow ends). The words match the rules
 * page; the picture is the grand prize model's manufacturer photo.
 */
export function giveawaySlide(prizeImage) {
  return { theme: 'twelve', kicker: 'No purchase necessary', line1: '12 Days of', line2: 'Giveaways.',
    sub: 'A new prize every day, December 13 to 24, with an LG Styler on December 24.', perk: 'Enter now on Instagram',
    href: '/giveaway', label: 'How to enter', twelve: true,
    images: prizeImage && !prizeImage.endsWith('.svg') ? [prizeImage] : [] };
}

/** The three slides, or null when there is nothing from the lot to show or no saving to claim. */
export function arrivalSlides(allUnits, perk) {
  const units = arrivalUnits(allUnits);
  if (!units.length) return null;
  // The SMALLEST saving in the lot, so "X% less" is true of every unit on it.
  const pct = Math.min(...units.map(pctOffRetail));
  if (pct < 5) return null;
  const count = units.length;
  const laundry = shelf(units, ['Refrigerator', 'Range', 'Dryer']);
  const kitchen = shelf(units, ['Refrigerator', 'Range', 'Wall Oven']);
  if (!laundry.length) return null;
  return [
    { theme: 'less', kicker: 'Just arrived', line1: 'Brand new.', line2: `${pct}% less.`,
      sub: `${count} appliances, priced off retail · 1-year warranty`, perk, images: laundry },
    { theme: 'optional', kicker: `${count} just arrived`, line1: 'Retail is', line2: 'optional.',
      sub: `New scratch & dent, ${pct}%+ off retail · 1-year warranty`, perk, images: laundry },
    { theme: 'host', kicker: 'New for the holidays', line1: 'Host like you', line2: 'paid full price.',
      sub: `New scratch & dent, ${pct}%+ off retail · 1-year warranty`, perk, images: kitchen }
  ];
}
