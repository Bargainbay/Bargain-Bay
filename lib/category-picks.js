// How a category is chosen without scrolling a list of fifty. No imports: the browser and the tests both run this.

// Main categories. Each line keeps the category it was filed under: that is its SUBCATEGORY. The main category is
// worked out from the name, so nothing is refiled, the books route a line exactly as before, and a new category
// lands under the right main one by itself. First match wins.
export const GROUPS = [
  ['Stock from a supplier', (c) => /^\s*supplier payment/i.test(c)],
  ['Owner draw', (c) => /^owner draw/i.test(c)],
  ['Taxes paid to CRA', (c) => /\(to CRA\)\s*$/i.test(c)],
  ['Refunds & paybacks', (c) => /refund|receipt payback|passed on|auction hold/i.test(c)],
  ['Wages', (c) => /^(wages|commission)$/i.test(c)],
  ['Contractors', (c) => /contractor|tech$/i.test(c)],
  ['Fuel', (c) => /^fuel/i.test(c)],
  ['Truck & delivery', (c) => /^(truck|delivery|product pick up|garbage)/i.test(c)],
  ['Rent & bills', (c) => /^(rent|utilities|insurance|software)/i.test(c)],
  ['Ads', (c) => /^(advertising|marketing)|indeed/i.test(c)],
  ['Parts & repairs', (c) => /tools|parts|repair|meals/i.test(c)],
  ['Bank fees & loans', (c) => /bank fees|interest|^loan/i.test(c)]
];
export const REST = 'Other';

export const mainOf = (c) => GROUPS.find(([, match]) => match(String(c || '')))?.[0] || REST;

// The subcategory's name once its main category is already on screen.
const SPELLING = { 'supplier payment ourr homw': 'Our Home' };
export function subName(c) {
  const s = String(c || '').trim();
  if (SPELLING[s.toLowerCase()]) return SPELLING[s.toLowerCase()];
  const main = mainOf(s);
  if (main === 'Stock from a supplier') return s.replace(/^supplier payment[\s-]*/i, '') || s;
  if (main === 'Owner draw') return s.replace(/^owner draw[\s-]*/i, '') || 'Unnamed';
  if (main === 'Fuel') return /^fuel$/i.test(s) ? 'General' : s.replace(/^fuel\s*[-/]\s*/i, '').replace(/^./, (x) => x.toUpperCase());
  if (main === 'Ads') return /^advertising$/i.test(s) ? 'General' : s.replace(/^(advertising|marketing)\s*-\s*/i, '');
  return s;
}

/** The main-category buttons for this list. Every category is under exactly one, so nothing is unreachable. */
export function groupsFor(categories = []) {
  return [...GROUPS.map(([label]) => label), REST]
    .map((label) => [label, categories.filter((c) => mainOf(c) === label)])
    .filter(([, list]) => list.length);
}

const cents = (v) => Math.round((Number(v) || 0) * 100) / 100;

/** [{ category, amount }] folded into main categories, biggest first, each with its subcategories. */
export function rollUp(rows = []) {
  const by = new Map();
  for (const r of rows) {
    const main = mainOf(r.category);
    const m = by.get(main) || { main, amount: 0, subs: [] };
    m.amount = cents(m.amount + (Number(r.amount) || 0));
    m.subs.push({ ...r, sub: subName(r.category) });
    by.set(main, m);
  }
  for (const m of by.values()) m.subs.sort((a, b) => b.amount - a.amount);
  return [...by.values()].sort((a, b) => b.amount - a.amount);
}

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
