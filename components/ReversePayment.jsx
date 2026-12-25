'use client';
import { useState } from 'react';

const fmt = (n) => '$' + (Number(n) || 0).toFixed(2);

// Owner only: take a payment back off a PAID invoice that was marked paid by mistake.
// Nothing is refunded, because nothing arrived; the invoice goes back to owing.
export default function ReversePayment({ invoiceId, number, payments }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function reverse(p) {
    if (!window.confirm(`${number}: remove the ${fmt(p.amount)} ${p.method} payment dated ${p.date}?\n\nUse this only if the money never arrived. The invoice goes back to owing. No email is sent. If the money was received, use Refund instead.`)) return;
    setBusy(true); setErr('');
    try {
      const res = await fetch('/api/admin/invoices', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'void_payment', invoiceId, paymentId: p.id })
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error || 'Failed'); return; }
      window.location.reload();
    } catch {
      setErr('Network error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ fontSize: 11.5, marginTop: 4 }}>
      {payments.map((p) => (
        <button key={p.id} type="button" disabled={busy} onClick={() => reverse(p)}
          style={{ display: 'block', border: 'none', background: 'none', color: 'var(--danger)', cursor: 'pointer', font: 'inherit', padding: 0, textDecoration: 'underline', whiteSpace: 'nowrap' }}>
          Reverse {fmt(p.amount)} (not received)
        </button>
      ))}
      {err && <span style={{ color: 'var(--danger)' }}>{err}</span>}
    </div>
  );
}
