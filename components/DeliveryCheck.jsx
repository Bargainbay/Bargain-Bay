'use client';
// Delivery price from a postal code alone, on the product page. Checkout prices the full address again.
import { useState } from 'react';
import { money, DELIVERY_FEE } from '../lib/constants';
import { freeDeliveryApplies } from '../lib/delivery-zones';

const POSTAL = /^[ABCEGHJ-NPRSTVXY]\d[A-Z] ?\d[A-Z]\d$/i;

export default function DeliveryCheck({ price }) {
  const [postal, setPostal] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  async function check(e) {
    e.preventDefault();
    if (!POSTAL.test(postal.trim())) { setMsg({ err: 'Enter a postal code like L1W 3T9.' }); return; }
    setBusy(true); setMsg(null);
    try {
      const r = await fetch('/api/delivery-quote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ postal: postal.trim().toUpperCase() }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) setMsg({ err: d.error || 'Could not check that. Call or text us.' });
      else setMsg({ quote: d });
    } catch { setMsg({ err: 'Network error. Please try again.' }); } finally { setBusy(false); }
  }

  const q = msg?.quote;
  return (
    <div className="delivery-check noprint">
      <form onSubmit={check}>
        <label htmlFor="dc-postal">Delivery cost to you</label>
        <div className="delivery-check-row">
          <input id="dc-postal" placeholder="Postal code" autoComplete="postal-code" maxLength={7} value={postal} onChange={(e) => setPostal(e.target.value)} />
          <button className="btn" disabled={busy}>{busy ? 'Checking…' : 'Check'}</button>
        </div>
      </form>
      {msg?.err && <p role="alert" className="sms-sub-err">{msg.err}</p>}
      {q && !q.verified && <p role="status">We couldn&apos;t place that postal code. Local delivery starts at {money(DELIVERY_FEE)}; call or text us to confirm yours.</p>}
      {q && q.verified && (
        <p role="status">
          {freeDeliveryApplies(price, q) ? <><b>Free delivery</b> on this unit to your area.</> : <><b>{money(q.fee)}</b> + HST, about {Math.round(q.km)} km from our warehouse.</>}
          {' '}Orders are usually ready in 1–3 business days, then we book your day with you.
        </p>
      )}
    </div>
  );
}
