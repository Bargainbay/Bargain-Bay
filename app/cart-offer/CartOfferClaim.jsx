'use client';
import { useState } from 'react';
import { addToCart } from '../../lib/cart';
import { CART_OFFER_KEY, CART_OFFER_EVENT, CART_OFFER_MINUTES } from '../../lib/cart-offer-rules';

export default function CartOfferClaim({ id, t }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function claim() {
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/cart-offer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'claim', id, t }) });
      const d = await res.json();
      if (!d.ok || d.state !== 'running') { setError('This offer has ended.'); setBusy(false); return; }
      d.skus.forEach(addToCart);
      localStorage.setItem(CART_OFFER_KEY, JSON.stringify({ id, t, until: Date.now() + d.msLeft }));
      window.dispatchEvent(new Event(CART_OFFER_EVENT));
      window.location.href = '/checkout';
    } catch { setError('Network error. Please try again.'); setBusy(false); }
  }
  return (
    <>
      <button type="button" className="btn accent block" disabled={busy} onClick={claim}>
        {busy ? 'Starting…' : `Start my ${CART_OFFER_MINUTES} minutes and check out`}
      </button>
      {error && <div className="error-box">{error}</div>}
    </>
  );
}
