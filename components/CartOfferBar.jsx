'use client';
// The countdown for a claimed cart offer. The server decides whether the offer still stands;
// this only shows the time left.
import { useEffect, useState } from 'react';
import { CART_OFFER_KEY, CART_OFFER_EVENT, CART_OFFER_PCT, clock } from '../lib/cart-offer-rules';

export function readCartOffer() {
  try {
    const o = JSON.parse(localStorage.getItem(CART_OFFER_KEY) || 'null');
    return o && o.until > Date.now() ? o : null;
  } catch { return null; }
}

export default function CartOfferBar() {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    const tick = () => { const o = readCartOffer(); setLeft(o ? o.until - Date.now() : 0); };
    tick();
    const timer = setInterval(tick, 1000);
    window.addEventListener(CART_OFFER_EVENT, tick);
    return () => { clearInterval(timer); window.removeEventListener(CART_OFFER_EVENT, tick); };
  }, []);
  if (left <= 0) return null;
  return (
    <div role="timer" style={{ position: 'sticky', top: 0, zIndex: 60, background: '#b3261e', color: '#fff', textAlign: 'center', padding: '10px 12px', fontWeight: 700 }}>
      Extra {CART_OFFER_PCT}% off your cart ends in{' '}
      <span style={{ display: 'inline-block', background: '#111', color: '#ffd24a', borderRadius: 6, padding: '2px 10px', fontVariantNumeric: 'tabular-nums', fontSize: 20 }}>{clock(left)}</span>{' '}
      <a href="/checkout" style={{ color: '#fff', textDecoration: 'underline' }}>Check out</a>
    </div>
  );
}
