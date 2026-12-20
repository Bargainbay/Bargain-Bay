// The holiday season's three price stages (owner, 2026-12-14). Each stage starts and ends by itself on
// Toronto days, so nobody has to change a price on the night.
//
// The PRICES are not in this file: the repository is public and a list of next week's prices would be too.
// They are the `holiday_stage_prices` setting, { SKU: [preBoxing, boxingDay, boxingWeek] }, saved through
// /api/admin/stage-prices. A stage price only ever LOWERS what a unit already costs, and lib/pricing.js
// still holds it above the price minimums and a vendor's floor.
import { torontoToday } from './constants';
import { getSetting } from './settings';

export const STAGE_KEY = 'holiday_stage_prices';
export const STAGES = [
  { id: 'pre', name: 'Pre-Boxing Week', from: '2026-12-17', to: '2026-12-20', banner: 'PRE-BOXING WEEK  \u00b7  DEC 17\u201320', priceLabel: 'PRE-BOXING WEEK\nPRICE' },
  { id: 'boxingDay', name: 'Boxing Day Blowout', from: '2026-12-26', to: '2026-12-27', banner: 'BOXING DAY BLOWOUT  \u00b7  DEC 26\u201327', priceLabel: 'BOXING DAY\nPRICE' },
  { id: 'boxingWeek', name: 'Boxing Week', from: '2026-12-21', to: '2027-01-03', banner: 'BOXING WEEK SALE  \u00b7  DEC 21 \u2013 JAN 3', priceLabel: 'BOXING WEEK\nPRICE' }
];

// Boxing Week opens on Dec 21 (owner, 2026-12-20) with Boxing Day's two days inside it. Until Boxing Day a unit takes
// the lower of its Boxing Week and Pre-Boxing prices, so moving the date can never put a price up.
const EARLY_WEEK_ENDS = '2026-12-25';
export const stageIndex = (day) => STAGES.findIndex((s) => day >= s.from && day <= s.to);

// Pure: the saved list and a day give { SKU (upper case): price } for that day.
export function pricesFor(saved, day) {
  const i = stageIndex(day);
  const out = new Map();
  if (i < 0) return out;
  for (const [sku, list] of Object.entries(saved || {})) {
    let price = Number(list?.[i]);
    const early = Number(list?.[0]);
    if (i === 2 && day <= EARLY_WEEK_ENDS && early > 0) price = price > 0 ? Math.min(price, early) : early;
    if (price > 0) out.set(sku.toUpperCase(), price);
  }
  return out;
}

// Read at most once a minute per instance. Soft-fails to "no stage price", which is the ordinary price.
let cache = null;
export const clearStageCache = () => { cache = null; };
// `now` lets the sticker page price a unit as it will be on a future day.
export async function stagePrices(now = new Date()) {
  const day = torontoToday(now);
  if (stageIndex(day) < 0) return new Map();
  if (!cache || Date.now() - cache.at > 60_000) cache = { at: Date.now(), saved: await getSetting(STAGE_KEY, {}) };
  return pricesFor(cache.saved, day);
}
