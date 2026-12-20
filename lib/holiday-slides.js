// The holiday season homepage slideshow, Dec 17 to Jan 3 (owner, 2026-12-20): a banner for every Boxing stage that has
// not ended, with the 12 Days giveaway as one of the slides until its last day. It comes from the DATES in deals-config,
// so nothing has to be switched on by hand. NO scarcity wording (owner's rule).
import { torontoToday } from './constants.js';
import { DEALS } from './deals-config.js';
import { cheapestOfEachKind, giveawaySlide } from './arrivals.js';

const PERK = 'Free delivery over $1,500, within 50 km';
const HOLIDAY = [
  { id: 'pre-boxing', theme: 'preboxing', line1: 'Pre-Boxing', line2: 'Week.', dates: 'Dec 17 to 25', sub: 'Lower prices are on' },
  { id: 'boxing-day', theme: 'blowout', line1: 'Boxing Day', line2: 'Blowout.', dates: 'Saturday Dec 26 and Sunday Dec 27', sub: 'Our lowest prices on pedestals, dryers and more' },
  { id: 'boxing-week', theme: 'bweek', line1: 'Boxing', line2: 'Week.', dates: 'Monday Dec 28 to Sunday Jan 3', sub: 'Holiday season prices across the store' }
];

const deal = (id) => DEALS.find((d) => d.id === id);
const hasPhoto = (u) => !!u.image && !u.image.endsWith('.svg');

// Three pictures from live stock, cheapest first. The blowout leads with what it names: a pedestal and a dryer.
function pictures(units, theme) {
  const own = units.filter((u) => !u.vendor);
  const kinds = cheapestOfEachKind(own);
  let chosen = kinds;
  if (theme === 'blowout') {
    const cheapest = (test) => own.filter((u) => hasPhoto(u) && test(u.category || '')).sort((a, b) => a.price - b.price)[0];
    chosen = [cheapest((c) => /pedestal/i.test(c)), cheapest((c) => c === 'Dryer'), ...kinds].filter(Boolean);
  } else {
    const main = kinds.filter((u) => ['Refrigerator', 'Range', 'Washer', 'Dryer', 'Dishwasher'].includes(u.category));
    chosen = [...main, ...kinds];
  }
  return [...new Set(chosen.map((u) => u.image))].slice(0, 3);
}

/** The slides for a Toronto day, or null outside the holiday season. */
export function holidaySlides(units = [], day = torontoToday()) {
  if (day < deal('pre-boxing').from || day > deal('boxing-week').to) return null;
  const slides = HOLIDAY.filter((h) => day <= deal(h.id).to).map((h) => {
    const running = day >= deal(h.id).from;
    return { theme: h.theme, kicker: running ? 'On now' : 'Coming up', line1: h.line1, line2: h.line2,
      sub: `${h.sub} \u00b7 ${h.dates}`, perk: PERK, href: '/shop', label: running ? 'Shop now' : 'Shop all appliances',
      images: pictures(units, h.theme), running };
  });
  // Whatever is running today leads.
  slides.sort((a, b) => Number(b.running) - Number(a.running));
  if (day <= deal('twelve-days').to) slides.splice(1, 0, giveawaySlide());
  return slides;
}
