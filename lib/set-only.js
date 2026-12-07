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

// The refusal staff see on an invoice, quote or order edit that carries half a pair; '' when it is fine.
export function setProblem(skus) {
  const list = skus.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean);
  const alone = missingPartners(list);
  if (!alone.length) return '';
  return alone.map((s) => `${s} is only sold as a set. Add ${partnerOf(s)} as well.`).join(' ');
}

// The one catalogue listing for each pair, keyed by the unit it is listed under (feed id == SKU, as always).
// The cart adds the partner by itself, so buying this listing buys both.
export const SET_LISTINGS = {
  'S-ORD116266-023': { title: 'Electrolux Washer and Electric Dryer Set, White (ELFW7437AW + ELFE743CAW)' }
};
