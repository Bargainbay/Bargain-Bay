'use client';
// Fills the cart with what the buyer picked in the Facebook / Instagram shop and
// moves on to checkout. A unit that has since sold is flagged by the cart page.
import { useEffect } from 'react';
import { addToCart, clearCart, getCart } from '../../lib/cart';
import { parseMetaCheckout } from '../../lib/meta-checkout';

export default function MetaCheckout() {
  useEffect(() => {
    const { skus, coupon, rest } = parseMetaCheckout(window.location.search);
    if (!skus.length) { window.location.replace(`/shop${rest}`); return; }
    (async () => {
      let gone = [];
      try {
        const r = await fetch(`/api/availability?skus=${encodeURIComponent(skus.join(','))}`);
        if (r.ok) gone = (await r.json()).unavailable || [];
      } catch { /* checkout checks again */ }
      try {
        clearCart();
        skus.forEach(addToCart);
        if (coupon) localStorage.setItem('bb_ref', JSON.stringify({ code: coupon, at: Date.now() }));
      } catch { /* storage blocked: the product page still works */ }
      const filled = getCart().length > 0;
      if (!filled) { window.location.replace(`/product/${encodeURIComponent(skus[0])}${rest}`); return; }
      window.location.replace(`${gone.length ? '/cart' : '/checkout'}${rest}`);
    })();
  }, []);
  return <p style={{ textAlign: 'center', padding: '60px 0' }}>Taking you to checkout…</p>;
}
