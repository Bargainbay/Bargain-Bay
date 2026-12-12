'use client';
import { useEffect, useMemo, useState } from 'react';
import PriceTag, { PRICE_TAG_CSS } from './PriceTag';

// Pick units, print their 4 x 6 price stickers. One page per sticker.
const CSS = `
  ${PRICE_TAG_CSS}
  .ptag-sheet { display: flex; flex-wrap: wrap; gap: 14px; }
  @media print {
    body *:not(:has(.ptag-sheet)):not(.ptag-sheet):not(.ptag-sheet *) { display: none !important; }
    body, body *:has(.ptag-sheet) { margin: 0 !important; padding: 0 !important; border: 0 !important; min-height: 0 !important; max-width: none !important; background: #fff !important; box-shadow: none !important; }
    .ptag-sheet { display: block !important; }
    .ptag { outline: none; }
    .ptag-page { break-after: page; page-break-after: always; }
    .ptag-page:last-child { break-after: auto; page-break-after: auto; }
  }
`;

// How the page reaches the label. The Zebra here takes the 4 x 6 label as a SIDEWAYS 6 x 4 page, so the default
// turns the sticker a quarter turn to fill it. 'upright' is the plain 4 x 6 page for a printer that takes it as is.
// 'sideways' and 'sideways-flip' are the two quarter turns; pick the one that comes out the right way up.
const MODES = {
  sideways: { label: 'Zebra: sideways 6 × 4 page', page: '6in 4in', turn: 'left:0; top:0; transform: translateY(4in) rotate(-90deg);' },
  'sideways-flip': { label: 'Zebra: sideways, turned the other way', page: '6in 4in', turn: 'left:0; top:0; transform: translateX(6in) rotate(90deg);' },
  upright: { label: 'Upright 4 × 6 page', page: '4in 6in', turn: '' }
};
const MODE_KEY = 'bb-price-sticker-mode';

function modeCss(mode) {
  const m = MODES[mode] || MODES.sideways;
  const turned = m.turn
    ? `.ptag-page { position: relative; width: 6in; height: 4in; overflow: hidden; contain: layout paint size; }
       .ptag-page .ptag { position: absolute; transform-origin: 0 0; ${m.turn} }`
    : '.ptag-page { width: 4in; height: 6in; overflow: hidden; }';
  return `@page { size: ${m.page}; margin: 0; } @media print { ${turned} }`;
}

export default function PriceTags({ tags, preselected = [] }) {
  const [q, setQ] = useState('');
  const [mode, setMode] = useState('sideways');
  useEffect(() => {
    try { const s = window.localStorage.getItem(MODE_KEY); if (MODES[s]) setMode(s); } catch { /* storage blocked: keep the default */ }
  }, []);
  const pickMode = (m) => {
    setMode(m);
    try { window.localStorage.setItem(MODE_KEY, m); } catch { /* not saved, still applies now */ }
  };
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
      <style>{modeCss(mode)}</style>
      <h1 style={{ color: 'var(--charcoal)' }}>Price stickers</h1>
      <p style={{ fontSize: 14 }}>
        Tick the units, then Print. In the print window pick the Zebra, margins none, scale 100%, headers and footers off.
        The page is sent sideways (6 × 4) to match the Zebra. If a sticker comes out upside down, choose the other turn below.
      </p>
      <label style={{ fontSize: 14, display: 'inline-block', marginBottom: 8 }}>
        Page for the printer{' '}
        <select value={mode} onChange={(e) => pickMode(e.target.value)}>
          {Object.entries(MODES).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
        </select>
      </label>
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
        {chosen.map((t) => <div key={t.sku} className="ptag-page"><PriceTag tag={t} /></div>)}
      </div>
    </div>
  );
}
