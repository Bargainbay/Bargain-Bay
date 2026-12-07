'use client';
import { useEffect, useState } from 'react';

// Operations: the lots listed as "Coming soon", and the button for when the truck lands.
export default function ComingSoonPanel() {
  const [lots, setLots] = useState(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  async function load() {
    const r = await fetch('/api/admin/coming-soon');
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setMsg(d.error || 'Could not load.'); return; }
    setLots(d.lots);
  }
  useEffect(() => { load(); }, []);
  async function arrived(lot, n) {
    if (!window.confirm(`${n} units in ${lot} will lose the "Coming soon" label and sell as ordinary stock. Have they arrived?`)) return;
    setBusy(true); setMsg('');
    const r = await fetch('/api/admin/coming-soon', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'arrived', lot }) });
    const d = await r.json().catch(() => ({}));
    setMsg(r.ok ? `${d.arrived} units marked as arrived.` : d.error || 'That did not work.');
    setBusy(false); load();
  }
  return (
    <div>
      <p className="hint">Customers can pre-order these. A unit leaves this list by itself once RS Ops tests or grades it. Use the button when a truck has arrived, to drop the &quot;Coming soon&quot; label before the units are processed.</p>
      {msg && <p>{msg}</p>}
      {lots && !lots.length && <p className="hint">Nothing is listed as coming soon.</p>}
      {(lots || []).map((l) => (
        <div key={l.lot} style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
          <b>{l.lot || 'No lot'}</b>
          <span>{l.soon.length} coming soon{l.eta ? ` (due ${l.eta})` : ''} · {l.processing.length} arrived, not yet processed</span>
          {l.soon.length > 0 && <button className="btn" disabled={busy} onClick={() => arrived(l.lot, l.soon.length)}>Mark arrived</button>}
        </div>
      ))}
    </div>
  );
}
