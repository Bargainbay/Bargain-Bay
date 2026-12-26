// One card per model: identical make + model collapse into a single listing that
// shows the cheapest unit, "from" its price, and "N available" — the product
// page then lists every unit of that model to pick from (getSiblings).
//
// NO IMPORTS — the shop grid groups in the browser, the home page and clearance
// on the server, and all three must group the same way. The grouping used to be
// written inline in ShopClient only, so /shop showed one "4 available" card
// while the home page's New arrivals showed the same four Hisense fridges as four
// identical tiles (2026-09-17).
//
// A vendor's units group WITHIN that vendor, never across: two sellers' condition, warranty and
// price are different offers, and a "from $X" card spanning them would hide who is selling it.
export const modelKey = (u) =>
  `${String(u?.make || '').trim()}|${String(u?.pageModel || u?.model || '').trim()}|${u?.vendor?.id ?? ''}`.toLowerCase();

// Groups in order of first appearance. Each group: { rep, count, minPrice,
// maxPrice, units } with rep = the cheapest unit. A unit with no model number
// can't be told apart from a different appliance, so it is never grouped.
export function groupByModel(units = []) {
  const map = new Map();
  let loose = 0;
  for (const u of units) {
    const key = String(u?.model || '').trim() ? modelKey(u) : `__${loose++}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(u);
  }
  return [...map.values()].map((arr) => {
    const sorted = [...arr].sort((a, b) => a.price - b.price);
    // A "Coming soon" label on a model card means ALL of it is still on the way.
    const rep = sorted[0].comingSoon && !sorted.every((u) => u.comingSoon) ? { ...sorted[0], comingSoon: null } : sorted[0];
    return { rep, count: sorted.length, minPrice: sorted[0].price, maxPrice: sorted[sorted.length - 1].price, units: sorted };
  });
}

// Vesta's range (SKU "VS-<id>") is mirrored in, not our own stock, so it always sits BELOW
// everything else on a grid whatever the sort. Stable: order inside each half is kept.
export const isVestaUnit = (u) => /^VS-\d+$/.test(String(u?.id || ''));
export function vestaLast(groups = []) {
  const ours = [];
  const vesta = [];
  for (const g of groups) (isVestaUnit(g.rep) ? vesta : ours).push(g);
  return vesta.length ? [...ours, ...vesta] : groups;
}

// Which shelf a unit sits on: 'now' (buyable today), 'soon' (on the way, pre-order) or 'vesta'.
export const SHELVES = ['now', 'soon', 'vesta'];
export const shelfOf = (u) => (isVestaUnit(u) ? 'vesta' : u?.comingSoon ? 'soon' : 'now');

// What can be bought today first, then what is on the way, then Vesta. Stable inside each shelf.
// A model with any unit already here counts as here (groupByModel drops the label on it).
export function readyFirst(groups = []) {
  return [...groups].sort((a, b) => SHELVES.indexOf(shelfOf(a.rep)) - SHELVES.indexOf(shelfOf(b.rep)));
}

// The newest models, one card each: `units` is in catalogue order (newest last), so a model's
// position is where its most recent unit arrived. Stock that is here leads: a truck on the way
// used to fill every "New arrivals" slot with things nobody could take home.
export function newestModels(units = [], n = 12) {
  return readyFirst(groupByModel([...units].reverse())).slice(0, n);
}
