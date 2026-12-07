// What we pay Vesta for each product: the wholesale column of their price list, before HST.
// THE PRICES ARE NOT IN THIS REPO (it is public). An admin loads them into the `vesta_costs` setting
// (POST /api/admin/vesta/costs, { listDated, models: { 'VRH-NAME-30SS': 123.45 } }).
// Vesta's public feed carries no model numbers, so a product is matched on NAME + SIZE + COLOUR read from its title.
// It never guesses: a title the list does not cover exactly (a clearance colour, an accessory, a size not listed) gets no cost.

const entriesOf = (models) => Object.entries(models || {}).map(([model, cost]) => {
  const [, name, tail] = model.split('-');
  const t = /^(\d*)([A-Z]*)$/.exec(tail || '') || [null, '', tail];
  return { model, name, size: t[1] || null, colour: t[2] || null, cost: Number(cost) };
}).filter((e) => e.name && e.cost > 0);

/** { model, cost } for a Vesta product title against the loaded list, or null. Pure. */
export function matchVesta(title, models) {
  const ENTRIES = entriesOf(models);
  const NAMES = [...new Set(ENTRIES.map((e) => e.name))];
  const raw = String(title || '');
  if (/^\s*(chimney|baffle filter|charcoal filter|led\b)|\bparts\b|backsplash|trim kit/i.test(raw)) return null;
  if (/rose gold|gold|bronze|copper|matte|navy|blue|green|red\b/i.test(raw)) return null;
  const flat = raw.toUpperCase().replace(/[^A-Z]/g, '');
  const names = NAMES.filter((n) => (n === 'BC' ? /\bBC\b/i.test(raw) : flat.includes(n)));
  if (names.length !== 1) return null;
  let found = ENTRIES.filter((e) => e.name === names[0]);
  // Size: the number written as inches or cubic feet. A listed size must be the one in the title.
  const inch = /(\d+)(?:\.\d+)?\s*(?:"|”|″|-?\s?inch)/i.exec(raw);
  const cuft = /(\d+(?:\.\d+)?)\s*cu/i.exec(raw);
  const sized = found.filter((e) => e.size);
  if (sized.length) {
    const wanted = inch ? inch[1] : null;
    if (wanted) found = found.filter((e) => e.size === wanted || (cuft && e.size === cuft[1]));
    else if (cuft) found = found.filter((e) => e.size === cuft[1] || found.length === 1);
  }
  const colour = /black stainless/i.test(raw) ? ['BS'] : /silver|stainless/i.test(raw) ? ['SS', 'GS'] : /white/i.test(raw) ? ['WH'] : /black/i.test(raw) ? ['BK', 'BS', 'GS'] : /beige/i.test(raw) ? ['BG'] : null;
  if (colour) found = found.filter((e) => !e.colour || colour.includes(e.colour));
  else if (found.length > 1) return null;
  return found.length === 1 ? { model: found[0].model, cost: found[0].cost } : null;
}
