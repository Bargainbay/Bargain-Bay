'use client';
// "Tell me when one arrives". Pressing the button, with the wording under it, is the yes.
import { useState } from 'react';
import HoneypotField, { HONEYPOT_FIELD } from './HoneypotField';
import { ALERT_COLLECTIONS, alertConsentText, alertSizes } from '../lib/stock-alert-rules';
import { gaEnquiry, gaUserData } from '../lib/gtag';

export default function StockAlertForm({ collection = '', sizes: picked = [], title = 'Don’t see the one you want? Get told when it arrives' }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState('');
  const [sizes, setSizes] = useState([]);
  const [price, setPrice] = useState('');
  const [contact, setContact] = useState('');
  const [trap, setTrap] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState('');

  const show = () => { setKind(collection); setSizes(picked.map(Number).filter((n) => alertSizes(collection).includes(n))); setOpen(true); setDone(''); };
  const toggleSize = (n) => setSizes((s) => (s.includes(n) ? s.filter((x) => x !== n) : [...s, n]));
  const channel = contact.includes('@') || !/\d{3}/.test(contact) ? 'email' : 'sms';

  async function submit(e) {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      const r = await fetch('/api/stock-alerts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contact, collection: kind, sizes, maxPrice: price, agree: true, [HONEYPOT_FIELD]: trap })
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.error || 'Could not save your alert.'); return; }
      setDone(d.already ? 'You already have that alert.' : 'Done. We’ll tell you when a matching one arrives.');
      gaUserData(channel === 'email' ? { email: contact } : { phone: contact });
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
            <select required value={kind} onChange={(e) => { setKind(e.target.value); setSizes([]); }} aria-label="Appliance">
              <option value="">Which appliance?</option>
              {ALERT_COLLECTIONS.map((c) => <option key={c.slug} value={c.slug}>{c.label}</option>)}
            </select>
            <input type="number" min="1" inputMode="numeric" placeholder="Max price (optional)" value={price} onChange={(e) => setPrice(e.target.value)} aria-label="Maximum price" />
            <input type="text" required placeholder="Email or mobile number" value={contact} onChange={(e) => setContact(e.target.value)} aria-label="Email or mobile number" />
            <button className="btn accent" disabled={busy}>{busy ? 'Saving…' : 'Alert me'}</button>
          </div>
          {alertSizes(kind).length > 0 && (
            <div className="alert-sizes" role="group" aria-label="Widths">
              <span>Width (pick any, or none):</span>
              {alertSizes(kind).map((n) => (
                <button key={n} type="button" className={'fchip' + (sizes.includes(n) ? ' on' : '')} aria-pressed={sizes.includes(n)} onClick={() => toggleSize(n)}>{n}&quot;</button>
              ))}
            </div>
          )}
          {err && <p role="alert" className="sms-sub-err">{err}</p>}
          <p className="hint">By pressing Alert me you agree: “{alertConsentText(channel)}”</p>
        </form>
      )}
    </div>
  );
}
