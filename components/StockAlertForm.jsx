'use client';
// "Tell me when one arrives". Pressing the button, with the wording under it, is the yes.
import { useState } from 'react';
import HoneypotField, { HONEYPOT_FIELD } from './HoneypotField';
import { ALERT_COLLECTIONS, alertConsentText } from '../lib/stock-alert-rules';
import { WIDTH_OPTIONS } from '../lib/widths';
import { gaEnquiry } from '../lib/gtag';

export default function StockAlertForm({ collection = '', maxWidth = '', title = 'Don’t see the one you want? Get told when it arrives' }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState('');
  const [width, setWidth] = useState('');
  const [price, setPrice] = useState('');
  const [contact, setContact] = useState('');
  const [trap, setTrap] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');

  const show = () => { setKind(collection); setWidth(String(maxWidth || '')); setOpen(true); setDone(''); };
  const channel = contact.includes('@') || !/\d{3}/.test(contact) ? 'email' : 'sms';

  async function submit(e) {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      const r = await fetch('/api/stock-alerts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contact, collection: kind, maxWidth: width, maxPrice: price, agree: true, [HONEYPOT_FIELD]: trap })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.error || 'Could not save your alert.'); return; }
      setDone(d.already ? 'You already have that alert.' : 'Done. We’ll tell you when a matching one arrives.');
      if (!d.already) gaEnquiry('stock_alert');
    } catch { setErr('Network error. Please try again.'); } finally { setBusy(false); }
  }

  return (
    <div className="panel stock-alert noprint">
      <strong>{title}</strong>
      {!open ? (
        <div><button type="button" className="btn accent" onClick={show}>🔔 Alert me</button></div>
      ) : done ? (
        <p role="status">✓ {done}</p>
      ) : (
        <form onSubmit={submit}>
          <HoneypotField value={trap} onChange={(e) => setTrap(e.target.value)} />
          <div className="stock-alert-row">
            <select required value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Appliance">
              <option value="">Which appliance?</option>
              {ALERT_COLLECTIONS.map((c) => <option key={c.slug} value={c.slug}>{c.label}</option>)}
            </select>
            <select value={width} onChange={(e) => setWidth(e.target.value)} aria-label="Width">
              <option value="">Any width</option>
              {WIDTH_OPTIONS.map((w) => <option key={w} value={w}>Up to {w}&quot; wide</option>)}
            </select>
            <input type="number" min="1" inputMode="numeric" placeholder="Max price (optional)" value={price} onChange={(e) => setPrice(e.target.value)} aria-label="Maximum price" />
            <input type="text" required placeholder="Email or mobile number" value={contact} onChange={(e) => setContact(e.target.value)} aria-label="Email or mobile number" />
            <button className="btn accent" disabled={busy}>{busy ? 'Saving…' : 'Alert me'}</button>
          </div>
          {err && <p role="alert" className="sms-sub-err">{err}</p>}
          <p className="hint">By pressing Alert me you agree: “{alertConsentText(channel)}”</p>
        </form>
      )}
    </div>
  );
}
