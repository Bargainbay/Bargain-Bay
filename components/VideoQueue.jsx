'use client';
import { useEffect, useMemo, useState } from 'react';
import VideoCapture from './UnitVideo';

// Every unit on sale with no video yet.
export default function VideoQueue() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);

  async function load() {
    try {
      const r = await fetch('/api/admin/unit-videos?queue=1', { cache: 'no-store' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Could not load the list.');
      setData(d); setErr('');
    } catch (e) { setErr(e.message); }
  }
  useEffect(() => { load(); }, []);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    const units = data?.units || [];
    return t ? units.filter((u) => `${u.sku} ${u.make} ${u.model} ${u.category} ${u.title} ${u.spot || ''}`.toLowerCase().includes(t)) : units;
  }, [data, q]);

  if (err) return <div className="error-box">{err} <button className="btn" onClick={load}>Try again</button></div>;
  if (!data) return <p className="hint">Loading…</p>;
  const left = data.units.length;
  const pct = data.total ? Math.round((data.withVideo / data.total) * 100) : 100;
  return (
    <div className="pq">
      <div className="pq-progress">
        <div className="pq-progress-top">
          <b>{data.withVideo} of {data.total}</b> units on sale have a video
          <span className="pq-left">{left ? `${left} to go` : 'All done'}</span>
        </div>
        <div className="pq-bar"><i style={{ width: pct + '%' }} /></div>
      </div>
      <input className="pq-search" type="search" inputMode="search" value={q} onChange={(e) => setQ(e.target.value)}
        placeholder="Search brand, model, SKU or spot" />
      {left > 0 && !shown.length && <p className="hint">Nothing matches that search.</p>}
      <ul className="pq-list">
        {shown.map((u) => (
          <li key={u.sku} className={'pq-item' + (open === u.sku ? ' pq-item-open' : '')}>
            <div className="pq-row">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {u.image && <img className="pq-thumb" src={u.image} alt="" loading="lazy" />}
              <div className="pq-info">
                <div className="pq-title">{[u.make, u.model].filter(Boolean).join(' ') || u.title || u.sku}</div>
                <div className="pq-meta">{[u.category, u.condition].filter(Boolean).join(' · ')}</div>
                <div className="pq-meta"><code>{u.sku}</code>{u.spot && <span className="pq-spot">📍 {u.spot}</span>}</div>
              </div>
            </div>
            {open === u.sku ? (
              <>
                <VideoCapture sku={u.sku} onSaved={() => {
                  setOpen(null);
                  setData((d) => d && ({ ...d, withVideo: d.withVideo + 1, units: d.units.filter((x) => x.sku !== u.sku) }));
                }} />
                <button type="button" className="pq-btn" onClick={() => setOpen(null)}>Close</button>
              </>
            ) : <button type="button" className="pq-btn pq-btn-main pq-go" onClick={() => setOpen(u.sku)}>🎥 Film this unit</button>}
          </li>
        ))}
      </ul>
    </div>
  );
}
