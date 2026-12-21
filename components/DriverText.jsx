'use client';
import { useState } from 'react';

const first = (n) => String(n || '').trim().split(/\s+/)[0] || '';

// Text the client on a stop. Sent through the company number and kept on the
// stop's history. Never queued offline: a late "on my way" is worse than none.
export default function DriverText({ stop, me, end = 'customer', phone, label = '💬 Text' }) {
  const hello = `Hi${end === 'customer' && first(stop.customerName) ? ` ${first(stop.customerName)}` : ''}, this is ${first(me) || 'your driver'}`
    + `${stop.orderNumber ? ' from Bargain Bay' : ', your delivery driver'}.`;
  const lines = [
    ['On my way', `${hello} I'm on the way to you now.`],
    ['15 min away', `${hello} I'm about 15 minutes away.`],
    ["I'm outside", `${hello} I'm outside.`]
  ];
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState('');
  const [error, setError] = useState('');

  async function go() {
    setBusy(true); setError(''); setSent('');
    try {
      const res = await fetch('/api/driver/text', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId: stop.id, end, message })
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'The text could not be sent.');
      setSent(message); setOpen(false);
    } catch (e) {
      setError(e.message === 'Failed to fetch' ? 'No signal.' : e.message);
    } finally { setBusy(false); }
  }

  return (
    <span style={{ display: 'contents' }}>
      <button type="button" className="drv-btn" aria-expanded={open} onClick={() => {
        if (!open) { setMessage(lines[0][1]); setSent(''); setError(''); }
        setOpen(!open);
      }}>{label}</button>
      {open && (
        <div style={{ flexBasis: '100%', order: 1 }}>
          <div className="drv-row" style={{ flexWrap: 'wrap', marginTop: 0 }}>
            {lines.map(([name, text]) => (
              <button key={name} type="button" className="drv-btn small" onClick={() => setMessage(text)}>{name}</button>
            ))}
          </div>
          <textarea rows={3} maxLength={400} value={message} onChange={(e) => setMessage(e.target.value)}
            aria-label="Message to the client" style={{ width: '100%', fontSize: 16, marginTop: 8 }} />
          <button type="button" className="drv-btn done" disabled={busy || !message.trim()} onClick={go}>
            {busy ? 'Sending…' : 'Send text'}
          </button>
        </div>
      )}
      {sent && <span className="drv-note" style={{ flexBasis: '100%', order: 1 }}>Text sent: {sent}</span>}
      {error && (
        <span className="drv-note" style={{ flexBasis: '100%', order: 1 }}>
          {error} <a href={`sms:${phone}?&body=${encodeURIComponent(message)}`}>Text from my phone (not saved)</a>
        </span>
      )}
    </span>
  );
}
