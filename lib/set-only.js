// Units the owner will not sell on their own online: buying the key means buying
// its partner in the same order. The partner can still be bought by itself.
// No imports: the cart (browser) and checkout (server) both read this.
export const SOLD_WITH = {
  'S-ORD116266-023': 'S-ORD116266-024' // Electrolux ELFW7437AW washer -> ELFE743CAW dryer (owner, 2026-12-03)
};

export const partnerOf = (sku) => SOLD_WITH[sku] || null;

// The cart with every missing partner added, right after the unit that needs it.
export function withPartners(skus) {
  const out = [];
  for (const s of skus) {
    if (!out.includes(s)) out.push(s);
    const p = partnerOf(s);
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

export const missingPartners = (skus) => skus.filter((s) => partnerOf(s) && !skus.includes(partnerOf(s)));
