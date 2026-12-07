'use client';
import { useCallback, useEffect, useState } from 'react';
import { money } from '../lib/constants';

// "What did this payment pay for?" Tick supplier invoices and consigned units; the amounts fill themselves in.
const c2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const keyOf = (t) => `${t.type}:${t.id}`;

export default function PaymentApply({ expenseId, onDone }) {
  const [data, setData] = useState(null);
  const [picks, setPicks] = useState({});
  const [search, setSearch] = useState('');
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/payment-apply?id=${expenseId}`, { cache: 'no-store' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setErr(d.error || 'Could not load.'); return; }
    setData(d); setPicks({});
  }, [expenseId]);
  useEffect(() => { load(); }, [load]);

  async function post(body) {
    setBusy(true); setErr('');
    const res = await fetch('/api/admin/payment-apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setErr(d.error || 'Could not save.'); return; }
    await load();
    onDone?.();
  }

  if (!data) return <p className="hint">{err || 'Loading…'}</p>;
  const { payment, applications, targets } = data;
  const picked = c2(Object.values(picks).reduce((t, v) => t + (Number(v) || 0), 0));
  const left = c2(payment.left - picked);
  const q = search.trim().toLowerCase();
  const hasSame = targets.some((t) => t.sameSupplier);
  const shown = targets.filter((t) => picks[keyOf(t)] !== undefined
    || ((q || all || !hasSame || t.sameSupplier) && (!q || `${t.vendor} ${t.label} ${t.id} ${t.ref || ''} ${t.total}`.toLowerCase().includes(q))));

  const toggle = (t) => setPicks((p) => {
    const n = { ...p };
    if (n[keyOf(t)] !== undefined) delete n[keyOf(t)];
    else if (left > 0) n[keyOf(t)] = String(Math.min(t.left, left));
    return n;
  });
  const save = () => post({
    action: 'apply', expenseId,
    picks: targets.filter((t) => picks[keyOf(t)] !== undefined).map((t) => ({ type: t.type, id: t.id, amount: Number(picks[keyOf(t)]) }))
  });

  return (
    <div>
      <p style={{ margin: '0 0 8px' }}>
        <b>{money(payment.amount)}</b> to {payment.supplier} on {payment.date}. <b>{money(left)}</b> not applied yet.
      </p>
      {applications.map((a) => (
        <div key={a.id} style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 6 }}>
          <span style={{ flex: 1 }}>✓ {a.label}</span><b>{money(a.amount)}</b>
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => post({ action: 'unapply', applicationId: a.id })}>Remove</button>
        </div>
      ))}
      {payment.left > 0 && (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '8px 0' }}>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search invoice, model or supplier" style={{ flex: '1 1 220px' }} />
            {hasSame && <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', margin: 0, whiteSpace: 'nowrap' }}><input type="checkbox" style={{ width: 18, height: 18, margin: 0, flex: '0 0 auto' }} checked={all} onChange={(e) => setAll(e.target.checked)} /> Show every supplier</label>}
          </div>
          <div style={{ maxHeight: 340, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 10 }}>
            {!shown.length && <p className="hint" style={{ padding: 10 }}>Nothing left to pay matches.</p>}
            {shown.map((t) => {
              const k = keyOf(t); const on = picks[k] !== undefined;
              return (
                <div key={k} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '7px 10px', borderBottom: '1px solid var(--line)' }}>
                  <input type="checkbox" aria-label={`Apply to ${t.label}`} checked={on} disabled={!on && left <= 0} onChange={() => toggle(t)} style={{ width: 18, height: 18, flex: '0 0 auto' }} />
                  <span style={{ flex: '1 1 0', minWidth: 0 }}>
                    <b>{t.label}</b>
                    <span className="hint" style={{ display: 'block' }}>
                      {[t.vendor, t.type === 'unit' ? `sold ${t.date}${t.ref ? ` on ${t.ref}` : ''}` : `dated ${t.date}`, t.paidOn ? 'marked paid, no bank payment tied' : ''].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span style={{ whiteSpace: 'nowrap' }}>{money(t.left)}{t.applied ? ` of ${money(t.total)}` : ''}</span>
                  {on && <input type="number" step="0.01" min="0" aria-label={`Amount for ${t.label}`} value={picks[k]} onChange={(e) => setPicks({ ...picks, [k]: e.target.value })} style={{ width: 110 }} />}
                </div>
              );
            })}
          </div>
          <button type="button" className="btn" style={{ marginTop: 10 }} disabled={busy || !Object.keys(picks).length || left < 0} onClick={save}>
            {busy ? 'Saving…' : left < 0 ? `${money(-left)} too much` : `Apply ${money(picked)}`}
          </button>
        </>
      )}
      {err && <div className="error-box" style={{ marginTop: 8 }}>{err}</div>}
    </div>
  );
}
