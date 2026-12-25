'use client';
import { useEffect, useRef, useState } from 'react';
import { creditItem, toPayload } from '../lib/invoice-lines';
import { PROMO_PREFIX, isPromoLine, withoutPromoLines } from '../lib/promo-line';

// The promo code box on the invoice form and the invoice editor: type, apply,
// and the discount line is re-worked whenever the sale changes. `code` is what
// to send on save; the server checks it again and books the use.
export function usePromoCode({ items, setItems, email, addHst, taxInclusive, invoiceDate, invoiceId = null }) {
  const [box, setBox] = useState('');
  const [code, setCode] = useState('');
  const [note, setNote] = useState('');
  // Which code this box put a line on for, so a refusal never strips a line it didn't add.
  const added = useRef('');
  const lines = JSON.stringify(toPayload(withoutPromoLines(items)));
  useEffect(() => {
    if (!code) return undefined;
    let live = true;
    const t = setTimeout(async () => {
      try {
        const res = await fetch('/api/admin/invoices/coupon', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, items: JSON.parse(lines), email, addHst, taxInclusive, invoiceDate, invoiceId }) });
        const d = await res.json();
        if (!live) return;
        setNote(d.ok ? `${d.code} applied: $${d.amount.toFixed(2)} off.` : d.error || 'Could not check that code.');
        if (d.ok) {
          added.current = code;
          setItems((xs) => [...withoutPromoLines(xs), creditItem('discount', PROMO_PREFIX + d.code, d.amount.toFixed(2))]);
        } else if (added.current === code) {
          added.current = '';
          setItems(withoutPromoLines);
        }
      } catch { if (live) setNote('Network error — the code was not checked.'); }
    }, 500);
    return () => { live = false; clearTimeout(t); };
  }, [code, lines, taxInclusive, invoiceDate, email, addHst, invoiceId, setItems]);
  const onSale = items.find(isPromoLine)?.description.slice(PROMO_PREFIX.length) || '';
  const apply = () => setCode(box.trim().toUpperCase());
  function remove() {
    added.current = '';
    setCode(''); setBox(''); setNote('');
    setItems((xs) => (xs.some(isPromoLine) ? withoutPromoLines(xs) : xs));
  }
  return { box, setBox, code, note, onSale, apply, remove };
}

export default function PromoCode({ promo }) {
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '6px 0' }}>
      <label style={{ fontSize: 14 }}>Promo code{' '}
        <input style={{ width: 160, textTransform: 'uppercase' }} value={promo.box} onChange={(e) => promo.setBox(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); promo.apply(); } }} />
      </label>
      <button type="button" className="btn" disabled={!promo.box.trim()} onClick={promo.apply}>Apply</button>
      {(promo.code || promo.onSale) && <button type="button" className="btn" onClick={promo.remove}>Remove {promo.onSale}</button>}
      {promo.note && <span className="hint" style={{ margin: 0 }}>{promo.note}</span>}
    </div>
  );
}
