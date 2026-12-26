// What the animated Boxing banners show (owner, 2026-12-25). Every price is read from the units on sale, so a banner
// can never quote something checkout won't charge, and a product drops off by itself when it sells out.
import { money, productPath } from './constants.js';

const CUT = (n) => `/banners/cut/${n}.webp`;
const model = (re) => (u) => re.test(String(u.model || '').trim());

export const ITEMS = {
  washer: { name: 'Midea Top Load Washer', img: CUT('washer'), match: model(/^MLTW52M2BG/i) },
  bertazzoni: { name: 'Bertazzoni 24" Column Freezer', img: CUT('bertazzoni'), match: model(/^REF24FCIPIXL/i) },
  columns: { name: 'Column Freezers', img: CUT('freezer'), match: model(/^(FPFU19F8WF|EI33AF80WS)/i) },
  midea30: { name: 'Midea 30" Fridge', img: CUT('midea30'), match: model(/^MRT21B2BST/i) },
  frig24: { name: 'Frigidaire 24" Bottom Freezer', img: CUT('frig24'), match: model(/^FRBG1224AV/i) },
  portable: { name: 'Portable Washer', img: CUT('portable'), match: model(/^XPB50/i) },
  blender: { name: 'Ninja Deluxe Blender', img: CUT('blender'), match: model(/^Deluxe Kitchen System/i) },
  crispi: { name: 'Ninja Crispi', img: CUT('crispi'), match: model(/^Crispi/i) },
  ecovacs: { name: 'Ecovacs X2 Omni', img: CUT('ecovacs'), match: model(/^Deebot X2/i) },
  shark: { name: 'Shark SmoothStyle', img: CUT('shark'), match: model(/^(Smoothstyle|Dual Mode Heated Comb)/i) }
};

export const BOARDS = {
  bwmain: { tone: 'blue', kicker: 'On now', lines: ['BOXING WEEK', 'SALE'], chip: 'DEC 21 – JAN 3', items: ['bertazzoni', 'washer', 'columns'] },
  bwhome: { tone: 'green', kicker: 'Boxing Week', lines: ['FRIDGES &', 'WASHERS'], chip: 'DEC 21 – JAN 3', items: ['midea30', 'frig24', 'portable'] },
  bwgifts: { tone: 'plum', kicker: 'Boxing Week', lines: ['SMALL', 'WONDERS'], chip: 'DEC 21 – JAN 3', items: ['blender', 'crispi', 'ecovacs', 'shark'] },
  boxingday: { tone: 'red', kicker: '2 days only', lines: ['BOXING DAY', 'BLOWOUT'], chip: 'SAT DEC 26 & SUN DEC 27', items: ['dryer', 'pedestal'] }
};

// The Boxing Day board is artwork only: its offer is by category, not one model's price.
const PLAIN = {
  dryer: { name: 'Dryers', img: CUT('dryer'), href: '/shop' },
  pedestal: { name: 'Pedestals', img: CUT('pedestal'), href: '/shop' }
};

/** The products for one board with today's price, or null when nothing on it is left to sell. */
export function boardItems(id, units = []) {
  const items = (BOARDS[id]?.items || []).map((key) => {
    if (PLAIN[key]) return { key, ...PLAIN[key] };
    const { name, img, match } = ITEMS[key];
    const left = units.filter((u) => !u.marketplace && !u.vesta && !u.comingSoon && u.price > 0 && match(u))
      .sort((a, b) => a.price - b.price);
    if (!left.length) return null;
    return {
      key, name, img, href: productPath(left[0]),
      price: money(left[0].price), from: left[0].price < left[left.length - 1].price
    };
  }).filter(Boolean);
  return items.length ? items : null;
}
