'use client';
import { useEffect, useRef } from 'react';

// While a CRM screen is in front, ask the phone system for new calls once a minute.
export function useLiveCalls(onNew) {
  const cb = useRef(onNew);
  cb.current = onNew;
  useEffect(() => {
    const tick = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const r = await fetch('/api/admin/crm-hub', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'calls' }) });
        const d = await r.json();
        if (d.logged > 0) cb.current();
      } catch { /* the next minute tries again */ }
    };
    tick();
    const t = setInterval(tick, 60000);
    return () => clearInterval(t);
  }, []);
}

/** "Called 2 h ago by Sam" or that nobody has, on one line. */
export function CallStatus({ call, ago }) {
  if (!call) return <span style={{ color: 'var(--red, #c33)', fontWeight: 700 }}>No call on record</span>;
  const theyRang = call.kind === 'inbound';
  const tried = /^Tried calling/.test(call.note || '');
  return (
    <span style={{ color: tried ? '#a86b00' : '#1d7a3a', fontWeight: 700 }}>
      {theyRang ? 'They called, we answered' : tried ? 'Tried calling' : 'Called'} {ago(call.at)}{!theyRang && call.by ? ` by ${call.by}` : ''}
    </span>
  );
}
