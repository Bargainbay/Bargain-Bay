'use client';
import { useState } from 'react';

// Email an order's invoice to the customer — the same action the Invoices list
// uses: a payment request while money is owing, a PAID copy once it isn't.
export default function EmailInvoice({ invoice }) {
  const [state, setState] = useState('');
  const [err, setErr] = useState('');

  async function send() {
    if (!window.confirm(`Email invoice ${invoice.number} to the customer?`)) return;
    setState('busy'); setErr('');
    try {
      const res = await fetch('/api/admin/invoices', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ invoiceId: invoice.id, action: 'resend' })
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error || 'Failed'); setState(''); return; }
      setState('sent');
    } catch {
      setErr('Network error'); setState('');
    }
  }

  if (state === 'sent') return <span style={{ fontSize: 12, color: 'var(--success, #0f6e56)' }}>Invoice sent ✓</span>;
  return (
    <>
      <button type="button" className="onotes-link" style={{ fontSize: 12 }} disabled={state === 'busy'} onClick={send}
        title={`Email ${invoice.number}${invoice.status === 'paid' ? ', marked PAID,' : ''} to the customer`}>
        {state === 'busy' ? 'Sending…' : 'Email invoice'}
      </button>
      {err && <span style={{ fontSize: 12, color: 'var(--danger, #c0392b)' }}>{err}</span>}
    </>
  );
}
