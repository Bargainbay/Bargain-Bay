'use client';
import { useState } from 'react';

// The Call button when recorded calling is on: the office line rings this phone
// and joins the client. If that fails the driver can still reach them, and is
// told that call is not recorded.
export default function DriverCall({ jobId, phone, end = 'customer', label = '📞 Call' }) {
  const [state, setState] = useState('');
  const [error, setError] = useState('');
  async function go() {
    setState('busy'); setError('');
    try {
      const res = await fetch('/api/driver/call', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobId, end })
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'The call could not be started.');
      setState('ringing');
      setTimeout(() => setState(''), 20000);
    } catch (e) {
      setState('');
      setError(e.message === 'Failed to fetch' ? 'No signal.' : e.message);
    }
  }
  return (
    <span style={{ display: 'contents' }}>
      <button type="button" className="drv-btn" onClick={go} disabled={!!state}>
        {state === 'busy' ? 'Calling…' : state === 'ringing' ? 'Answer your phone, press 1' : label}
      </button>
      {error && (
        <span className="drv-note" style={{ flexBasis: '100%' }}>
          {error} <a href={`tel:${phone}`}>Call from my phone (not recorded)</a>
        </span>
      )}
    </span>
  );
}
