// Market prices found by lib/retail-finder.js, for models whose tracker row has none. Held in memory and refreshed with
// the stock photos. It only fills a BLANK market price: it never changes what we charge, which comes from the tracker.
let auto = {};
export function setAutoRetail(map) { auto = map && typeof map === 'object' ? map : {}; }
export function withAutoRetail(u) {
  if (!u || u.vesta || u.marketplace || Number(u.compareAt) > 0) return u;
  const found = Number(auto[u.model]?.price);
  return found > Number(u.price) ? { ...u, compareAt: found } : u;
}
