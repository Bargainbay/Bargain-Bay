'use client';
import { useState } from 'react';
import { priceLot, mixedPick, tierFor, LOT_MIN, TRUCKLOAD_MIN } from '../lib/lot-rules';

const fmt = (n) => '$' + (Number(n) || 0).toLocaleString('en-CA', { maximumFractionDigits: 0 });

export default function LotBuilder({ units = [] }) {
  const [picked, setPicked] = useState([]);
  const [cat, setCat] = useState('');
  const [f, setF] = useState({ name: '', business: '', email: '', phone: '', delivery: 'pickup', city: '', note: '', website: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(null);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  const byId = new Map(units.map((u) => [u.id, u]));
  const chosen = picked.map((id) => byId.get(id)).filter(Boolean);
  const lot = priceLot(chosen);
  const rateKey = tierFor(chosen.length)?.key || 'lot';
  const cats = [...new Set(units.map((u) => u.category))].sort();
  const shown = cat ? units.filter((u) => u.category === cat) : units;
  const toggle = (id) => setPicked((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]));

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      const res = await fetch('/api/lot-request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...f, skus: chosen.map((u) => u.id) }) });
      const d = await res.json();
      if (!res.ok) {
        if (d.gone) setPicked((xs) => xs.filter((x) => !d.gone.includes(x)));
        setErr(d.error || 'Could not send your request.');
        return;
      }
      setDone(d);
    } catch {
      setErr('Network error. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="panel" style={{ maxWidth: 560 }}>
        <h2 style={{ marginTop: 0 }}>Request received</h2>
        <p>We will confirm your units and contact you{done.number ? <>. Reference <b>{done.number}</b></> : null}. Nothing is reserved until we confirm and you pay.</p>
        <a className="btn" href="/shop">Back to the shop</a>
      </div>
    );
  }
  if (!units.length) return <div className="panel">No lot stock is listed right now. Call us and we will tell you what is coming.</div>;

  return (
    <div className="bundle-layout">
      <div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
          {[LOT_MIN, 20, TRUCKLOAD_MIN].filter((n) => n <= units.length).map((n) => (
            <button type="button" className="btn accent" key={n} onClick={() => setPicked(mixedPick(units, n))}>
              {n === TRUCKLOAD_MIN ? `Truckload of ${n}` : `Mixed ${n}`}
            </button>
          ))}
          {picked.length > 0 && <button type="button" className="btn" onClick={() => setPicked([])}>Clear</button>}
        </div>
        <div className="field">
          <label htmlFor="lot-cat">Show</label>
          <select id="lot-cat" value={cat} onChange={(e) => setCat(e.target.value)}>
            <option value="">All appliances ({units.length})</option>
            {cats.map((c) => <option key={c} value={c}>{c} ({units.filter((u) => u.category === c).length})</option>)}
          </select>
        </div>
        <div className="panel" style={{ maxHeight: 620, overflowY: 'auto', padding: 0 }}>
          {shown.map((u) => (
            <label key={u.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '8px 12px', borderBottom: '1px solid var(--line-soft)', cursor: 'pointer', fontSize: 13.5 }}>
              <input type="checkbox" checked={picked.includes(u.id)} onChange={() => toggle(u.id)} style={{ width: 'auto' }} />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={u.image} alt="" width={44} height={44} loading="lazy" style={{ objectFit: 'contain', background: '#fff', flex: 'none' }} />
              <span style={{ flex: 1, minWidth: 0 }}>{u.title}<span style={{ color: 'var(--muted)' }}> · {u.condition}</span></span>
              <span style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                <b>{fmt(u[rateKey])}</b><br /><s style={{ color: 'var(--muted)', fontSize: 12 }}>{fmt(u.retail)}</s>
              </span>
            </label>
          ))}
        </div>
      </div>

      <form onSubmit={submit} className="panel bundle-form">
        <h2 style={{ marginTop: 0 }}>Your lot: {lot.count} unit{lot.count === 1 ? '' : 's'}</h2>
        {lot.tier ? (
          <>
            <div className="summary-row"><span>{lot.tier.label} price</span><b>{fmt(lot.total)} + HST</b></div>
            <div className="summary-row"><span>Retail value</span><span>{fmt(lot.retail)}</span></div>
            {lot.count < TRUCKLOAD_MIN && <p className="hint">{TRUCKLOAD_MIN - lot.count} more units gets truckload pricing.</p>}
          </>
        ) : <p className="hint">Choose at least {LOT_MIN} units. {LOT_MIN - lot.count} to go.</p>}
        {err && <div className="error-box">{err}</div>}
        <div className="field"><label htmlFor="lot-name">Name *</label><input id="lot-name" required value={f.name} onChange={set('name')} /></div>
        <div className="field"><label htmlFor="lot-business">Business</label><input id="lot-business" value={f.business} onChange={set('business')} /></div>
        <div className="field"><label htmlFor="lot-email">Email *</label><input id="lot-email" type="email" required value={f.email} onChange={set('email')} /></div>
        <div className="field"><label htmlFor="lot-phone">Phone *</label><input id="lot-phone" type="tel" required value={f.phone} onChange={set('phone')} /></div>
        <div className="field">
          <label htmlFor="lot-delivery">Pickup or delivery</label>
          <select id="lot-delivery" value={f.delivery} onChange={set('delivery')}>
            <option value="pickup">I will pick up in Pickering</option>
            <option value="delivery">Deliver it (quoted separately)</option>
          </select>
        </div>
        {f.delivery === 'delivery' && <div className="field"><label htmlFor="lot-city">City or postal code</label><input id="lot-city" value={f.city} onChange={set('city')} /></div>}
        <div className="field"><label htmlFor="lot-note">Anything else</label><textarea id="lot-note" rows={3} value={f.note} onChange={set('note')} /></div>
        <input type="text" name="website" value={f.website} onChange={set('website')} tabIndex={-1} autoComplete="off" aria-hidden="true" style={{ position: 'absolute', left: -9999 }} />
        <button className="btn accent block" disabled={busy || lot.count < LOT_MIN}>{busy ? 'Sending…' : 'Request this lot'}</button>
        <p className="hint" style={{ marginTop: 8 }}>Nothing is charged here.</p>
      </form>
    </div>
  );
}
