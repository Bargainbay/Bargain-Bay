// The checkout link Meta's shop (Facebook / Instagram) sends a buyer to:
//   /meta-checkout?products=SKU%3A1%2CSKU2%3A1&coupon=CODE&...
// The product ids are the feed's `id`, which is our SKU. Quantity is ignored:
// every unit is one of a kind. No imports, so the browser and the tests share it.
export function parseMetaCheckout(search) {
  const q = new URLSearchParams(search || '');
  const skus = [...new Set(
    String(q.get('products') || '')
      .split(',')
      .map((p) => p.slice(0, p.lastIndexOf(':') > 0 ? p.lastIndexOf(':') : p.length).trim())
      .filter(Boolean)
  )].slice(0, 50);
  const raw = String(q.get('coupon') || '').trim();
  const coupon = /^[A-Za-z0-9._-]{2,24}$/.test(raw) ? raw.toUpperCase() : '';
  q.delete('products');
  q.delete('coupon');
  const rest = q.toString(); // utm_*, fbclid, cart_origin: kept for attribution
  return { skus, coupon, rest: rest ? `?${rest}` : '' };
}
