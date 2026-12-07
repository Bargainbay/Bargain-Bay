'use client';
import { useCallback, useEffect, useState } from 'react';
import { money } from '../lib/constants';
import PaymentApply from './PaymentApply';

// Every supplier payment from the bank, and what each one paid for.
export default function ApplyPayments() {
  const [payments, setPayments] = useState(null);
  const [supplier, setSupplier] = useState('');
  const [done, setDone] = useState(false);
  const [open, setOpen] = useState(null);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/payment-apply', { cache: 'no-store' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setErr(d.error || 'Could not load.'); return; }
    setPayments(d.payments);
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!payments) return <p className="hint">{err || 'Loading…'}</p>;
  const names = [...new Set(payments.map((p) => p.supplier))].sort();
  const shown = payments.filter((p) => (!supplier || p.supplier === supplier) && (done || p.left > 0.004 || p.id === open));
  const sum = (f) => money(shown.reduce((t, p) => t + p[f], 0));
  return (
    <div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        <select value={supplier} onChange={(e) => setSupplier(e.target.value)} aria-label="Supplier" style={{ width: 'auto' }}>
          <option value="">Every supplier</option>
          {names.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', margin: 0, whiteSpace: 'nowrap' }}><input type="checkbox" style={{ width: 18, height: 18, margin: 0, flex: '0 0 auto' }} checked={done} onChange={(e) => setDone(e.target.checked)} /> Show fully applied too</label>
        <span>{shown.length} payments · {sum('amount')} · <b>{sum('left')} not applied</b></span>
      </div>
      {shown.map((p) => (
        <div key={p.id} className="panel" style={{ padding: 12, marginBottom: 8 }}>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            <span>{p.date}</span>
            <span style={{ flex: '1 1 200px' }}><b>{p.supplier}</b> <span className="hint">{p.who}</span></span>
            <b>{money(p.amount)}</b>
            <span className="hint">{p.left > 0.004 ? `${money(p.left)} to apply` : 'applied'}</span>
            <button type="button" className="btn-ghost" onClick={() => setOpen(open === p.id ? null : p.id)}>{open === p.id ? 'Close' : 'Apply'}</button>
          </div>
          {open === p.id && <div style={{ marginTop: 10 }}><PaymentApply expenseId={p.id} onDone={load} /></div>}
        </div>
      ))}
      {!shown.length && <p className="hint">Nothing waiting.</p>}
    </div>
  );
}
