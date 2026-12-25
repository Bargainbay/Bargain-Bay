'use client';
import { useEffect, useState } from 'react';

// Below-floor sales waiting for an admin. An admin approves or rejects here, and
// approving raises and sends the invoice on the spot. A rep sees only their own
// requests and what became of them. Renders nothing when there is nothing to show.
const money = (n) => `$${Number(n || 0).toFixed(2)}`;
const when = (d) => (d ? new Date(d).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const STATUS = { pending: ['waiting', '#a15c00'], approved: ['approved', '#1a7f37'], rejected: ['rejected', '#b3261e'], withdrawn: ['withdrawn', '#666'] };

export default function ApprovalRequests() {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(0);
  const [err, setErr] = useState('');
  const [notes, setNotes] = useState({});

  const load = () => fetch('/api/admin/invoice-approvals').then((r) => r.json()).then(setD).catch(() => setD(null));
  useEffect(() => { load(); }, []);

  // Arriving from the email or the nav link: the panel loads after the page, so jump to it then.
  const shown = !!d?.requests?.length;
  useEffect(() => {
    if (shown && window.location.hash === '#approvals') document.getElementById('approvals')?.scrollIntoView();
  }, [shown]);

  async function act(id, action, kind) {
    const ask = kind === 'invoice_edit' ? 'Approve this change? It is saved to the invoice and emailed to the customer straight away.'
      : kind === 'price_ask' ? 'Mark this done? Only after you have made the change yourself; the rep is told it is done.'
        : 'Approve this sale at this price? The invoice is raised and emailed to the customer straight away.';
    if (action === 'approve' && !window.confirm(ask)) return;
    setBusy(id); setErr('');
    try {
      const res = await fetch('/api/admin/invoice-approvals', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action, note: notes[id] || '' })
      });
      const j = await res.json();
      if (!res.ok) setErr(j.error || 'Could not do that.');
      else if (j.emailError) setErr(`Saved, but the email failed: ${j.emailError}`);
    } catch { setErr('Network error — try again.'); }
    setBusy(0); load();
  }

  const reqs = d?.requests || [];
  if (!reqs.length) return null;
  const admin = !!d.admin;
  const waiting = reqs.filter((r) => r.status === 'pending').length;

  return (
    <div className="panel" id="approvals" style={{ marginTop: 18, borderLeft: waiting && admin ? '4px solid #a15c00' : undefined }}>
      <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>
        {admin ? 'Sales waiting for your approval' : 'Your approval requests'}{waiting ? ` (${waiting})` : ''}
      </h2>
      {err && <div className="error-box">{err}</div>}
      <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {reqs.map((r) => {
          const [label, color] = STATUS[r.status] || STATUS.pending;
          return (
            <li key={r.id} style={{ padding: '10px 0', borderTop: '1px solid var(--line, #eee)' }}>
              <div style={{ fontSize: 14 }}>
                <strong>{r.customer || (r.kind === 'price_ask' ? 'Price question' : 'Customer')}</strong>
                {r.total != null && <> — {money(r.total)}</>}
                {r.kind === 'invoice_edit' && <span className="hint" style={{ marginLeft: 8 }}>change to {r.invoiceRef}</span>}
                {admin && <span className="hint" style={{ marginLeft: 8 }}>asked by {r.requestedName || r.requestedBy}</span>}
                <span className="hint" style={{ marginLeft: 8, fontSize: 12 }}>{when(r.requestedAt)}</span>
                <span style={{ marginLeft: 8, fontSize: 12, fontWeight: 700, color }}>{label}</span>
                {r.invoiceNumber && r.kind !== 'invoice_edit' && <span className="hint" style={{ marginLeft: 8 }}>→ {r.invoiceNumber}</span>}
              </div>
              {admin && r.status === 'pending' && (
                <>
                  <div style={{ fontSize: 13, color: '#9b1c1c', margin: '4px 0' }}>{r.reason}</div>
                  {r.kind === 'price_ask' && <div style={{ fontSize: 13 }}>{r.what}</div>}
                  <ul style={{ margin: '4px 0', paddingLeft: 18, fontSize: 13 }}>
                    {(r.payload?.items || []).filter((i) => i?.description).map((i, k) => (
                      <li key={k}>{i.description} — {money(i.amount)}</li>
                    ))}
                  </ul>
                  {r.repNote && <div className="hint" style={{ fontSize: 12.5 }}>Rep says: {r.repNote}</div>}
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 6 }}>
                    <input placeholder="Note to the rep (optional)" value={notes[r.id] || ''} style={{ flex: '1 1 220px' }}
                      onChange={(e) => setNotes({ ...notes, [r.id]: e.target.value })} />
                    <button className="btn accent" disabled={busy === r.id} onClick={() => act(r.id, 'approve', r.kind)}>
                      {r.kind === 'price_ask' ? 'I made the change' : 'Approve & send invoice'}
                    </button>
                    <button className="btn" disabled={busy === r.id} onClick={() => act(r.id, 'reject')}>Reject</button>
                  </div>
                </>
              )}
              {!admin && r.status === 'pending' && (
                <button className="btn" style={{ fontSize: 12, marginTop: 4 }} disabled={busy === r.id} onClick={() => act(r.id, 'withdraw')}>Withdraw</button>
              )}
              {r.status !== 'pending' && r.decisionNote && <div className="hint" style={{ fontSize: 12.5 }}>{r.decidedName}: {r.decisionNote}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
