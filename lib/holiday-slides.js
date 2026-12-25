// The holiday season homepage slideshow, Dec 17 to Jan 3 (owner, 2026-12-20): a designed banner for every Boxing stage
// that has not ended, with the 12 Days giveaway hero as one of the slides until its last day. It comes from the DATES in
// deals-config, so nothing is switched on by hand. The artwork is public/banners/<id>-{wide,phone}.jpg, built by
// marketing-agency/clients/bargain-bay/assets/src/banners-2026-12.py.
import { torontoToday } from './constants.js';
import { DEALS } from './deals-config.js';
import { boardItems } from './boxing-banners.js';

const BANNERS = [
  { id: 'pre', deal: 'pre-boxing', alt: 'Pre-Boxing Week, December 17 to 20. Lower prices are on. Free delivery over $1,500 within 50 km of Pickering. Shop now.' },
  { id: 'boxingday', deal: 'boxing-day', alt: 'Boxing Day Blowout, Saturday December 26 and Sunday December 27. Our lowest prices on pedestals, dryers and more. Shop now.' },
  { id: 'boxingweek', deal: 'boxing-week', alt: 'Boxing Week Sale, December 21 to January 3. Sales on fridges, dryers and stoves. Shop now.' }
];

const deal = (id) => DEALS.find((d) => d.id === id);

// The stages with animated boards (owner, 2026-12-25). A stage whose boards have nothing left to sell keeps its picture.
const ANIMATED = { boxingweek: ['bwmain', 'bwhome', 'bwgifts'], boxingday: ['boxingday'] };

/** Swap the flat Boxing pictures for the animated boards, priced from the units on sale. */
export function animateSlides(slides, units) {
  return slides && slides.flatMap((s) => {
    const boards = (ANIMATED[s.id] || []).map((board) => ({ ...s, id: board, board, items: boardItems(board, units) }))
      .filter((b) => b.items);
    return boards.length ? boards : [s];
  });
}

/** The slides for a Toronto day, or null outside the holiday season. */
export function holidaySlides(day = torontoToday()) {
  if (day < deal('pre-boxing').from || day > deal('boxing-week').to) return null;
  const slides = BANNERS.filter((b) => day <= deal(b.deal).to)
    .map((b) => ({ id: b.id, deal: b.deal, alt: b.alt, href: '/shop', running: day >= deal(b.deal).from }));
  // Whatever is running today leads.
  slides.sort((a, b) => Number(b.running) - Number(a.running));
  const giveaway = deal('twelve-days');
  if (day <= giveaway.to) slides.splice(1, 0, { id: 'twelve', deal: giveaway.id, hero: giveaway.hero, title: giveaway.title, ends: giveaway.to });
  return slides;
}
