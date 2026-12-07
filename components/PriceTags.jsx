'use client';
import { useMemo, useState } from 'react';
import PriceTag, { PRICE_TAG_CSS } from './PriceTag';

// Pick units, print their 4 x 6 price stickers. One page per sticker.
const CSS = `
  ${PRICE_TAG_CSS}
  .ptag-sheet { display: flex; flex-wrap: wrap; gap: 14px; }
  @page { size: 4in 6in; margin: 0; }
  @media print {
    body *:not(:has(.ptag-sheet)):not(.ptag-sheet):not(.ptag-sheet *) { display: none !important; }
    body, body *:has(.ptag-sheet) { margin: 0 !important; padding: 0 !important; border: 0 !important; min-height: 0 !important; max-width: none !important; background: #fff !important; box-shadow: none !important; }
    .ptag-sheet { display: block !important; }
    .ptag { outline: none; break-after: page; page-break-after: always; }
    .ptag:last-child { break-after: auto; page-break-after: auto; }
  }
`;

export default function PriceTags({ tags, preselected = [] }) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState(() => {
    const want = new Set(preselected.map((s) => s.toUpperCase()));
    return new Set(tags.filter((t) => want.has(t.sku.toUpperCase())).map((t) => t.sku));
  });
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = useMemo(() => tags.filter((t) => {
    const hay = `${t.name} ${t.model} ${t.sku} ${t.category}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  }), [tags, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = tags.filter((t) => picked.has(t.sku));
  const toggle = (sku) => setPicked((p) => {
    const n = new Set(p);
    if (n.has(sku)) n.delete(sku); else n.add(sku);
    return n;
  });
  return (
    <div>
      <style>{CSS}</style>
      <h1 style={{ color: 'var(--charcoal)' }}>Price stickers</h1>
      <p style={{ fontSize: 14 }}>
        Tick the units, then Print. In the print window pick the Zebra, paper 4 × 6, margins none, scale 100%.
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search brand, model, SKU" style={{ minWidth: 240 }} />
        <button type="button" className="btn small" onClick={() => setPicked(new Set([...picked, ...shown.map((t) => t.sku)]))}>Tick all {shown.length} shown</button>
        <button type="button" className="btn small" onClick={() => setPicked(new Set())} disabled={!picked.size}>Clear</button>
        <button type="button" className="btn accent" onClick={() => window.print()} disabled={!chosen.length}>
          Print {chosen.length} sticker{chosen.length === 1 ? '' : 's'}
        </button>
      </div>
      <div className="panel" style={{ maxHeight: 320, overflowY: 'auto', marginBottom: 14 }}>
        {shown.map((t) => (
          <label key={t.sku} style={{ display: 'flex', gap: 8, padding: '5px 0', fontSize: 14, alignItems: 'baseline' }}>
            <input type="checkbox" checked={picked.has(t.sku)} onChange={() => toggle(t.sku)} />
            <span><b>{t.name}</b> {t.model} <span style={{ color: '#666' }}>· {t.sku} · ${t.price}{t.market ? '' : ' · no market price'}</span></span>
          </label>
        ))}
        {!shown.length && <div style={{ fontSize: 14 }}>No unit on sale matches.</div>}
      </div>
      <div className="ptag-sheet">
        {chosen.map((t) => <PriceTag key={t.sku} tag={t} />)}
      </div>
    </div>
  );
}
