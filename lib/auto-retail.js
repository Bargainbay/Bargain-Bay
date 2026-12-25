// Market prices found by lib/retail-finder.js, for models whose tracker row has none. Held in memory and refreshed with
// the stock photos. It only fills a BLANK market price and marks it `retailAuto`: it never changes what anyone is charged,
// so the price floors and member rates ignore it (lib/price-minimums.js, lib/pricing.js).
import checked from '../data/model-retail.json';

let auto = {};
export function setAutoRetail(map) { auto = map && typeof map === 'object' ? map : {}; }
export function withAutoRetail(u) {
  if (!u || u.vesta || u.marketplace || Number(u.compareAt) > 0) return u;
  const found = Number(checked[u.model]?.price || auto[u.model]?.price);
  return found > Number(u.price) ? { ...u, compareAt: found, retailAuto: true } : u;
}
