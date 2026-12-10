// Pedestals: 10% off a pedestal bought with a washer or dryer it fits (owner, 2026-12-10, to clear them).
// Pure, so the fit rules can be tested on their own.
//
// One pedestal per washer/dryer in the cart. It comes ON TOP of whatever other
// discount the order earns, and never takes a pedestal under its floor.
import { round2 } from './constants';

export const PEDESTAL_PCT = 10;
export const PEDESTAL_CODE = 'PEDESTAL';

const model = (u) => String(u?.model || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const make = (u) => String(u?.make || '').trim().toLowerCase();

// Which washers/dryers a pedestal fits, by the maker's own families.
export function pedestalFamily(u) {
  if (!/pedestal/i.test(u?.category || '')) return null;
  const m = model(u);
  if (make(u) === 'lg' && /^(WDP[456]|WD[123]00)/.test(m)) return 'lg-27';
  if (make(u) === 'electrolux' && /^(EPWD257|ELPWD27)/.test(m)) return 'electrolux-27';
  if (make(u) === 'samsung' && /^WE402/.test(m)) return 'samsung-27';
  if (make(u) === 'samsung' && /^WE502/.test(m)) return 'samsung-bespoke';
  return null;
}

// The 27" front loads we can name with confidence. Anything else (24" compacts,
// top loads, towers, other brands) gets no offer rather than a pedestal that won't fit.
export function applianceFamily(u) {
  if (!['washer', 'dryer'].includes(String(u?.category || '').toLowerCase())) return null;
  const m = model(u);
  if (make(u) === 'lg' && /^(WM[34568]\d{3}|DL[EG]X?(34|35|36|37|38|39|4|5|6|8|9)\d)/.test(m)) return 'lg-27';
  if (make(u) === 'electrolux' && /^ELF[WEG][4-8]\d{2}/.test(m)) return 'electrolux-27';
  if (make(u) === 'samsung' && /^(WF|DVE|DVG)\d{2}(BB|BG)\d/.test(m)) return 'samsung-bespoke';
  if (make(u) === 'samsung' && /^(WF|DVE|DVG)(45|50)[RT]\d/.test(m)) return 'samsung-27';
  return null;
}

export const fits = (pedestal, appliance) => {
  const f = pedestalFamily(pedestal);
  return !!f && f === applianceFamily(appliance);
};

// lines: [{ id, make, model, category, price, floor, eligible }] with authoritative prices.
export function quotePedestals(lines) {
  const spots = new Map();
  for (const u of lines || []) {
    const f = applianceFamily(u);
    if (f) spots.set(f, (spots.get(f) || 0) + 1);
  }
  let discount = 0;
  const skus = [];
  for (const u of [...(lines || [])].sort((a, b) => b.price - a.price)) {
    const f = pedestalFamily(u);
    if (!f || u.eligible === false || !(spots.get(f) > 0)) continue;
    const spare = Math.max(0, round2(u.price - Math.max(0, Number(u.floor) || 0)));
    const off = Math.min(round2(u.price * (PEDESTAL_PCT / 100)), spare);
    if (off <= 0) continue;
    spots.set(f, spots.get(f) - 1);
    discount = round2(discount + off);
    skus.push(u.id);
  }
  return { discount, skus };
}
