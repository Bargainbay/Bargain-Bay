// The catalogue figures for a pair sold only as a set. Pure: the feed does the reading.
const money2 = (n) => Math.round(n * 100) / 100;

/** What both cost together on the site (authoritative prices less a live package), and the pair's retail. */
export function setFigures(a, b, priced, off = 0) {
  const price = (u) => Number(priced.get(u.id)?.price ?? u.price) || 0;
  const current = money2(price(a) + price(b) - (Number(off) || 0));
  const retail = money2((Number(a.compareAt) || price(a)) + (Number(b.compareAt) || price(b)));
  return { current, regular: Math.max(retail, current) };
}
