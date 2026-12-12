'use client';
import { useEffect, useMemo, useState } from 'react';
import PriceTag, { PRICE_TAG_CSS } from './PriceTag';
import { stickersToZpl, sendToZebra } from '../lib/zpl-sticker';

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

// The page that reaches the Zebra. The ZD421 driver here has ONE paper size: Custom, 100 x 150 mm, labels with gaps.
// A 4 x 6 in page (101.6 x 152.4 mm) is a little bigger than that, so the printer shrank it and spilled the end onto
// the next label. The page is therefore exactly 100 x 150 mm, and the sticker is squeezed to match.
// The driver's Rotation is set to 180 deg on this machine, so if a sticker comes out upside down, use the second
// choice (it turns the sticker half a turn before it is sent) or set the driver's Rotation to 0 deg.
const MODES = {
  zebra: { label: 'Zebra 100 × 150 mm', turn: '' },
  ruler: { label: 'Ruler test: shows the paper size in the preview (do not print)', turn: '' },
  'zebra-180': { label: 'Zebra 100 × 150 mm, turned upside down', turn: 'transform: rotate(180deg);' }
};
const MODE_KEY = 'bb-price-sticker-mode';

// The ruler: a 10 mm grid, 100 mm wide and 320 mm tall, numbered along the top and down the left. Set the print scale
// to 100%, and in the preview read the last numbers you can still see on page 1: that is the paper Chrome is really using.
const RULER_CSS = `
  .ruler { position: relative; width: 100mm; height: 320mm; background: #fff; color: #000; font: 700 8pt Arial, sans-serif; }
  .ruler .vl { position: absolute; top: 0; bottom: 0; width: .25mm; background: #000; }
  .ruler .hl { position: absolute; left: 0; right: 0; height: .25mm; background: #000; }
  .ruler b { position: absolute; background: #fff; padding: 0 .6mm; }
  .ruler .t { position: absolute; left: 14mm; top: 14mm; width: 70mm; background: #fff; font-size: 9pt; line-height: 1.3; padding: 1mm; border: .4mm solid #000; }
`;

function modeCss(mode) {
  const m = MODES[mode] || MODES.zebra;
  if (mode === 'ruler') return '@page { size: 100mm 150mm; margin: 0; }'; // no clipping: the ruler must run past the paper edge
  return `@page { size: 100mm 150mm; margin: 0; }
    @media print {
      .ptag-page { position: relative; width: 100mm; height: 150mm; overflow: hidden; contain: layout paint size; }
      .ptag-page .ptag { width: 100mm; height: 150mm; ${m.turn} }
    }`;
}

export default function PriceTags({ tags, preselected = [] }) {
  const [q, setQ] = useState('');
  const [mode, setMode] = useState('zebra');
  const [zebra, setZebra] = useState({ busy: false, msg: '', bad: false });
  useEffect(() => {
    try { const s = window.localStorage.getItem(MODE_KEY); if (MODES[s]) setMode(s); } catch { /* storage blocked: keep the default */ }
  }, []);
  const pickMode = (m) => {
    setMode(m);
    try { window.localStorage.setItem(MODE_KEY, m); } catch { /* not saved, still applies now */ }
  };
  // Straight to the Zebra in ZPL through Zebra Browser Print: no print window, so no page size, scale or rotation to get wrong.
  const printToZebra = async () => {
    setZebra({ busy: true, msg: 'Making the labels…', bad: false });
    try {
      const els = Array.from(document.querySelectorAll('.ptag-sheet .ptag'));
      const labels = await stickersToZpl(els, PRICE_TAG_CSS);
      setZebra({ busy: true, msg: 'Sending to the Zebra…', bad: false });
      const printer = await sendToZebra(labels);
      setZebra({ busy: false, msg: `Sent ${labels.length} sticker${labels.length === 1 ? '' : 's'} to ${printer}.`, bad: false });
    } catch (e) {
      const msg = e.code === 'NO_BROWSER_PRINT'
        ? 'Zebra Browser Print is not running on this computer. Install it (free, from Zebra), start it, then try again. Until then use the normal Print button.'
        : e.code === 'NO_PRINTER'
          ? 'Browser Print is running but has no default printer. Open it, choose the ZD421 as the default, then try again.'
          : `Could not print: ${e.message}`;
      setZebra({ busy: false, msg, bad: true });
    }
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
      <style>{RULER_CSS}</style>
      <h1 style={{ color: 'var(--charcoal)' }}>Price stickers</h1>
      <p style={{ fontSize: 14 }}>
        Tick the units, then <b>Print to Zebra</b>. It sends the sticker straight to the printer, so there is nothing to set
        in a print window. It needs the free Zebra Browser Print app running on this computer. The Chrome print below is the
        fallback, and it comes out sideways on this Zebra.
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
        <button type="button" className="btn accent" onClick={printToZebra} disabled={zebra.busy || !chosen.length}>
          Print {chosen.length} to Zebra
        </button>
        <button type="button" className="btn small" onClick={() => window.print()} disabled={mode !== 'ruler' && !chosen.length}>
          {mode === 'ruler' ? 'Open ruler preview' : 'Print with Chrome instead'}
        </button>
      </div>
      {zebra.msg && <p role="status" style={{ fontSize: 14, margin: '0 0 8px', color: zebra.bad ? '#b00020' : 'inherit' }}>{zebra.msg}</p>}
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
        {mode === 'ruler'
          ? (
            <div className="ptag-page">
              <div className="ruler">
                {Array.from({ length: 11 }, (_, i) => <div key={`v${i}`} className="vl" style={{ left: `${i * 10}mm` }} />)}
                {Array.from({ length: 33 }, (_, i) => <div key={`h${i}`} className="hl" style={{ top: `${i * 10}mm` }} />)}
                {Array.from({ length: 10 }, (_, i) => i * 10).map((n) => <b key={`x${n}`} style={{ left: `${n}mm`, top: 0 }}>{n}</b>)}
                {Array.from({ length: 32 }, (_, i) => (i + 1) * 10).map((n) => <b key={`y${n}`} style={{ left: 0, top: `${n}mm` }}>{n}</b>)}
                <div className="t">Numbers are millimetres. Scale must be 100%.<br />Last number you can see on page 1, across and down, is the paper size. Tell Claude both numbers.</div>
              </div>
            </div>
          )
          : chosen.map((t) => <div key={t.sku} className="ptag-page"><PriceTag tag={t} /></div>)}
      </div>
    </div>
  );
}
