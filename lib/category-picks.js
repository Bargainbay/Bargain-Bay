// How a category is chosen without scrolling a list of fifty. No imports: the browser and the tests both run this.

// Plain-words buttons. Each picks categories out of the real list, so nothing here can invent one.
export const GROUPS = [
  ['Stock from a supplier', (c) => /^\s*supplier payment/i.test(c)],
  ['Wages', (c) => /^(wages|commission)$|contractor|tech$/i.test(c)],
  ['Fuel', (c) => /^fuel/i.test(c)],
  ['Truck & delivery', (c) => /^(truck|delivery|product pick up|garbage)/i.test(c)],
  ['Rent & bills', (c) => /^(rent|utilities|insurance|software)/i.test(c)],
  ['Ads', (c) => /advertising|marketing|indeed/i.test(c)],
  ['Parts & supplies', (c) => /tools|parts|repair|meals/i.test(c)],
  ['Bank fees & loans', (c) => /fees$|bank fees|interest|loan/i.test(c)],
  ['Owner draw', (c) => /^owner draw/i.test(c)],
  ['Not a cost', (c) => /refund|receipt payback|passed on|auction hold/i.test(c)]
];
export const REST = 'Everything else';

/** The group buttons for this list. Anything no group claims is under "Everything else", so nothing is unreachable. */
export function groupsFor(categories = []) {
  const out = GROUPS.map(([label, match]) => [label, categories.filter(match)]).filter(([, list]) => list.length);
  const rest = categories.filter((c) => !GROUPS.some(([, match]) => match(c)));
  if (rest.length) out.push([REST, rest]);
  return out;
}

export const shortName = (c, group) => group === 'Stock from a supplier' ? c.replace(/^\s*supplier payment[\s-]*/i, '') || c
  : group === 'Owner draw' ? c.replace(/^owner draw[\s-]*/i, '') || 'Unnamed' : c;

// A catch-all is never offered as a one-tap button: it would become the easiest wrong answer.
const VAGUE = /^(other|expense, not itemised)$/i;

/** The most used categories, most used first. `counts` is [{ category, count }]. */
export function topPicks(counts = [], categories = [], n = 6) {
  const real = new Set(categories);
  return [...counts]
    .filter((x) => real.has(x.category) && !VAGUE.test(x.category))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category))
    .slice(0, n)
    .map((x) => x.category);
}

/** Type to find. Every typed word has to appear; names starting with what was typed come first. */
export function findCategories(categories = [], text = '') {
  const words = String(text).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const rank = (c) => {
    const l = c.toLowerCase();
    return l.startsWith(words[0]) ? 0 : l.split(/[^a-z0-9]+/).some((w) => w.startsWith(words[0])) ? 1 : 2;
  };
  return categories.filter((c) => words.every((w) => c.toLowerCase().includes(w)))
    .map((c, i) => [rank(c), i, c]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
}
