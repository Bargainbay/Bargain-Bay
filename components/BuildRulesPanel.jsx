'use client';
import { useState } from 'react';

// The rates behind "Build your own package" and the add-to-cart suggestions.
export default function BuildRulesPanel({ initial }) {
  const [r, setR] = useState(initial);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const setTier = (pieces, pct) => setR({ ...r, tiers: r.tiers.map((t) => (t.pieces === pieces ? { ...t, pct } : t)) });

  async function save(e) {
    e.preventDefault(); setBusy(true); setMsg('');
    try {
      const res = await fetch('/api/admin/build-bundle', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(r) });
      const d = await res.json();
      if (!res.ok) { setMsg(d.error || 'Could not save.'); return; }
      setR(d.rules); setMsg('Saved.');
    } catch { setMsg('Could not save.'); }
    finally { setBusy(false); }
  }

  const box = (value, onChange, label) => (
    <label key={label} style={{ display: 'grid', gap: 4, fontSize: 13 }}>{label}
      <input type="number" min="0" step="0.5" value={value} onChange={(e) => onChange(e.target.value)} style={{ width: 110 }} />
    </label>
  );

  return (
    <form className="panel" onSubmit={save} style={{ maxWidth: 720 }}>
      <h3 style={{ marginTop: 0 }}>Build your own package</h3>
      <p className="hint">Shoppers save more with each different appliance they add. One discount per order: this, a package below, or a promo — whichever is biggest. Never below cost (cost + 20% on consigned units).</p>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
        <input type="checkbox" checked={r.enabled} onChange={(e) => setR({ ...r, enabled: e.target.checked })} style={{ width: 'auto' }} /> Switched on
      </label>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        {r.tiers.map((t) => box(t.pct, (v) => setTier(t.pieces, v), `${t.pieces}${t.pieces === 5 ? '+' : ''} pieces, % off`))}
        {box(r.brandPct, (v) => setR({ ...r, brandPct: v }), 'Same brand, extra %')}
        {box(r.minPrice, (v) => setR({ ...r, minPrice: v }), 'Unit counts from $')}
      </div>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '10px 0' }}>
        <input type="checkbox" checked={r.includeClearance} onChange={(e) => setR({ ...r, includeClearance: e.target.checked })} style={{ width: 'auto' }} /> Clearance units also get the package saving
      </label>
      <button className="btn accent" disabled={busy}>Save</button> {msg && <span className="hint">{msg}</span>}
    </form>
  );
}
