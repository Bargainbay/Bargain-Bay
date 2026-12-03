// Units the owner will not sell on their own online: buying the key means buying
// its partner in the same order. List both directions to lock a pair together.
// No imports: the cart (browser) and checkout (server) both read this.
export const SOLD_WITH = {
  // Electrolux ELFW7437AW washer + ELFE743CAW dryer: neither sells alone (owner, 2026-12-03)
  'S-ORD116266-023': 'S-ORD116266-024',
  'S-ORD116266-024': 'S-ORD116266-023'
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
