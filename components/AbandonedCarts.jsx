'use client';
import { useEffect, useState } from 'react';

// Carts left behind, for staff to phone, and to clear once they have. The only thing that writes to
// a shopper is the "Send 5% offer" button, one cart at a time, after a confirm.
// A follow-up is also raised for each in My Day; this is the detail behind it.
const money = (n) => `$${Number(n || 0).toFixed(2)}`;
const ago = (h) => { const n = Number(h) || 0; return n < 1 ? 'under an hour ago' : n < 24 ? `${Math.round(n)}h ago` : `${Math.round(n / 24)}d ago`; };
const STATE = { available: ['still for sale', 'var(--charcoal)'], sold: ['SOLD', '#b3261e'], held: ['held by someone', '#a15c00'], gone: ['no longer listed', '#b3261e'] };

export default function AbandonedCarts({ page = false }) {
  const [hours, setHours] = useState(4);
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [notes, setNotes] = useState({});
  const [pick, setPick] = useState({});

  async function assign(c) {
    setBusy(true);
    setNotes((n) => ({ ...n, [c.id]: 'Saving…' }));
    const res = await fetch('/api/admin/abandoned-carts', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'assign', id: c.id, rep: pick[c.id] })
    }).catch(() => null);
    const out = res ? await res.json().catch(() => null) : null;
    const note = out?.ok ? `Added to ${out.assignedTo}'s to-do list, due today${out.emailed ? ' and they have been emailed.' : '. The email did not go, so tell them.'}`
      : out?.error || 'Could not confirm it saved. Reload before trying again.';
    setNotes((n) => ({ ...n, [c.id]: note }));
    setBusy(false);
    setReload((n) => n + 1);
  }

  async function sendOffer(c) {
    if (!window.confirm(`Email ${c.email} an extra 5% off their cart, with a 30-minute timer once they claim it?`)) return;
    setBusy(true);
    setNotes((n) => ({ ...n, [c.id]: 'Sending…' }));
    const res = await fetch('/api/admin/cart-offers', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dryRun: false, cartIds: [c.id] })
    }).catch(() => null);
    const out = res ? await res.json().catch(() => null) : null;
    const note = out?.sent?.length ? 'Offer sent.'
      : out?.skipped?.length ? `Not sent: ${out.skipped[0].why}.`
        : out?.error ? `Not sent: ${out.error}` : 'Could not confirm it sent. Reload before trying again.';
    setNotes((n) => ({ ...n, [c.id]: note }));
    setBusy(false);
    setReload((n) => n + 1);
  }

  async function clear(ids) {
    setBusy(true); setError('');
    const res = await fetch('/api/admin/abandoned-carts', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'clear', ids })
    }).catch(() => null);
    if (!res?.ok) setError('Could not clear. Try again.');
    setBusy(false);
    setReload((n) => n + 1);
  }

  useEffect(() => {
    let live = true;
    fetch(`/api/admin/abandoned-carts?hours=${hours}`).then((r) => r.json()).then((j) => { if (live) setD(j); }).catch(() => { if (live) setD(null); });
    return () => { live = false; };
  }, [hours, reload]);

  // On the dashboard this stays out of the way until it has something; on its own page it must say what is happening.
  if (!d || !d.carts) return page ? <div className="panel">{d === null ? 'Loading carts… if this stays, reload the page.' : d.error || 'Could not load carts.'}</div> : null;
  const carts = d.carts;

  return (
    <div className="panel" style={{ marginTop: 18 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Abandoned carts{carts.length ? ` (${carts.length})` : ''}</h2>
        <span style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' }}>
        {carts.length > 0 && (
          <button type="button" className="btn" disabled={busy} style={{ padding: '3px 10px', fontSize: 12.5 }}
            onClick={() => { if (window.confirm(`Clear all ${carts.length} carts as spoken to?`)) clear(carts.map((c) => c.id)); }}>
            Clear all
          </button>
        )}
        <label className="hint" style={{ margin: 0 }}>
          untouched for{' '}
          <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
            {[1, 4, 12, 24, 72].map((h) => <option key={h} value={h}>{h < 24 ? `${h}h` : `${h / 24}d`}</option>)}
          </select>
        </label>
        </span>
      </div>
      {error && <p className="hint" style={{ margin: 0, color: '#b3261e' }}>{error}</p>}
      {!carts.length && <p className="hint" style={{ margin: 0 }}>No abandoned carts from people we can identify.</p>}
      <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {carts.map((c) => (
          <li key={c.id} style={{ padding: '9px 0', borderTop: '1px solid var(--line, #eee)', opacity: c.availableCount ? 1 : 0.6 }}>
            <div style={{ fontSize: 14 }}>
              <strong>{c.name || c.email || c.phone}</strong>
              {c.email && c.name && <span className="hint" style={{ marginLeft: 8 }}>{c.email}</span>}
              {c.phone
                ? <><a href={`tel:${c.phone}`} style={{ marginLeft: 8, fontSize: 12.5 }}>{c.phone}</a>{c.phoneFrom && c.phoneFrom !== 'cart' && <span className="hint" style={{ marginLeft: 4, fontSize: 11.5 }}>(from {c.phoneFrom})</span>}</>
                : <span className="hint" style={{ marginLeft: 8, fontSize: 12 }}>no phone on file</span>}
              {c.customerId && <a href={`/admin/customers/${c.customerId}`} style={{ marginLeft: 8, fontSize: 12.5 }}>customer</a>}
              <button type="button" className="btn" disabled={busy} onClick={() => clear([c.id])} style={{ marginLeft: 8, padding: '2px 8px', fontSize: 12 }}>Spoken to · clear</button>
              {d.canSendOffer && c.email && c.availableCount > 0 && !c.offer && (
                <button type="button" className="btn accent" disabled={busy} onClick={() => sendOffer(c)} style={{ marginLeft: 8, padding: '2px 8px', fontSize: 12 }}>Send 5% offer</button>
              )}
            </div>
            <div className="hint" style={{ fontSize: 12, marginTop: 2 }}>
              left {ago(c.ageHours)} · {new Date(c.updatedAt).toLocaleString('en-CA')} ·{' '}
              {c.history && c.history.orders
                ? <strong>bought before: {c.history.orders} order{c.history.orders === 1 ? '' : 's'}, {money(c.history.spent)}</strong>
                : 'new customer'}
            </div>
            {(c.assignedTo || d.reps?.length > 0) && (
              <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 13 }}>
                {c.assignedTo && <span>Assigned to <b>{c.assignedTo}</b></span>}
                {d.reps?.length > 0 && (
                  <>
                    <select value={pick[c.id] || ''} onChange={(e) => setPick((p) => ({ ...p, [c.id]: e.target.value }))} aria-label="Sales rep to contact them">
                      <option value="">Pick a sales rep…</option>
                      {d.reps.map((r) => <option key={r} value={r}>{r}</option>)}
                    </select>
                    <button type="button" className="btn" disabled={busy || !pick[c.id]} onClick={() => assign(c)} style={{ padding: '2px 8px', fontSize: 12 }}>
                      {c.assignedTo ? 'Move task' : 'Add to their to-do'}
                    </button>
                  </>
                )}
              </div>
            )}
            {(c.offer || notes[c.id]) && (
              <div style={{ fontSize: 12.5, marginTop: 4, fontWeight: 700, color: '#1d7a46' }}>
                {c.offer && <>5% offer sent {new Date(c.offer.sentAt).toLocaleString('en-CA')} · {c.offer.state}. </>}
                {notes[c.id] && <span role="status">{notes[c.id]}</span>}
              </div>
            )}
            <ul style={{ listStyle: 'none', margin: '6px 0 0', padding: 0, fontSize: 13 }}>
              {c.units.map((u) => {
                const [label, color] = STATE[u.state] || STATE.gone;
                return (
                  <li key={u.sku} style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 4 }}>
                    {u.image && <img src={u.image} alt="" loading="lazy" style={{ width: 44, height: 44, objectFit: 'contain', background: '#fff', border: '1px solid var(--line, #eee)', borderRadius: 4, flex: 'none' }} />}
                    <span>
                      <a href={`/product/${encodeURIComponent(u.sku)}`} target="_blank" rel="noreferrer">{u.title}</a> <span className="hint">({u.sku})</span>
                      {u.condition && <span className="hint"> · {u.condition}</span>}
                      {u.price != null && <> — {money(u.price)}</>}
                      {' '}<span style={{ color, fontWeight: u.state === 'available' ? 400 : 700 }}>· {label}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
            <div className="hint" style={{ fontSize: 12, marginTop: 2 }}>
              {c.availableCount ? `${money(c.availableTotal)} still for sale.` : 'Nothing left to sell.'}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
