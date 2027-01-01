'use client';
import { useState } from 'react';
import { money } from '../lib/constants';

// Sales answer offers too. `admin` adds the per-unit override and reactivating a lapsed offer (the API enforces it).
export default function AdminOffers({ initial, admin = false, reps = [] }) {
  const [status, setStatus] = useState('open');
  const [rows, setRows] = useState(initial);
  const [msg, setMsg] = useState('');
  // What happened to the last press, shown ON that offer's card: a message at the top of the page is off screen.
  const [note, setNote] = useState({});   // id -> { ok, text }
  const [done, setDone] = useState('');   // for a card that has left the list
  const [busy, setBusy] = useState(null);
  const [counter, setCounter] = useState({});
  const [who, setWho] = useState('all');   // all | member | public

  async function fetchRows(s) {
    const r = await fetch(`/api/admin/offers?status=${s}`, { cache: 'no-store' });
    const d = await r.json().catch(() => ({}));
    setRows(d.offers || []);
  }
  async function load(s) {
    setStatus(s); setDone(''); setNote({});
    await fetchRows(s);
  }
  async function decide(o, decision, price, action) {
    const say = (ok, text) => setNote({ [o.id]: { ok, text } });
    if (decision === 'counter' && !(Number(price) > 0)) {
      say(false, 'Type your counter price in the box first, then press Counter.');
      document.getElementById(`counter-${o.id}`)?.focus();
      return;
    }
    setMsg(''); setDone(''); setNote({}); setBusy(o.id);
    try {
      const r = await fetch('/api/admin/offers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: o.id, decision, price, action }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { say(false, d.error || 'Could not save.'); return; }
      const who = o.name || o.business_name || o.email;
      if (decision === 'counter') {
        say(true, `Counter of ${money(Number(price))} sent to ${who} by email. They have 3 days to take it.`);
        setCounter((c) => ({ ...c, [o.id]: '' }));
      } else {
        setDone(action === 'close' ? `Removed: ${who} on ${o.sku}. No email was sent.` : `${action === 'reactivate' ? 'Reactivated' : decision === 'accept' ? 'Accepted' : 'Declined'}: ${who} on ${o.sku}. They have been emailed.`);
      }
      await fetchRows(status);
    } catch {
      say(false, 'Could not reach the server. Reload and check before pressing again.');
    } finally { setBusy(null); }
  }

  const [pick, setPick] = useState({});
  async function assign(o) {
    const say = (ok, text) => setNote({ [o.id]: { ok, text } });
    setMsg(''); setDone(''); setNote({}); setBusy(o.id);
    try {
      const r = await fetch('/api/admin/offers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: o.id, action: 'assign', rep: pick[o.id] }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { say(false, d.error || 'Could not assign.'); return; }
      setRows((list) => list.map((x) => (x.id === o.id ? { ...x, assigned_to: d.assignedTo } : x)));
      say(true, `Added to ${d.assignedTo}'s to-do list, due today${d.emailed ? ' and they have been emailed.' : '. The email did not go, so tell them.'}`);
    } catch {
      say(false, 'Could not reach the server. Reload and check before pressing again.');
    } finally { setBusy(null); }
  }

  const [modes, setModes] = useState(null);
  const [sku, setSku] = useState('');
  async function loadModes() {
    const r = await fetch('/api/admin/offers?modes=1', { cache: 'no-store' });
    const d = await r.json().catch(() => ({}));
    setModes(d.modes || {});
  }
  async function setMode(k, mode) {
    setMsg('');
    const r = await fetch('/api/admin/offers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'mode', sku: k, mode }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setMsg(d.error || 'Could not save.'); return; }
    setModes(d.modes); setSku('');
  }

  return (
    <div>
      {admin && <details className="panel" style={{ marginBottom: 12 }} onToggle={(e) => { if (e.currentTarget.open && !modes) loadModes(); }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Force a unit open or closed to offers</summary>
        <p className="hint">By default a unit is open when its price has room above the floor. Here you can force one open (the floor still applies) or closed.</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input value={sku} onChange={(e) => setSku(e.target.value)} placeholder="SKU" aria-label="SKU" />
          <button className="btn" disabled={!sku.trim()} onClick={() => setMode(sku, 'open')}>Force open</button>
          <button className="btn" disabled={!sku.trim()} onClick={() => setMode(sku, 'closed')}>Force closed</button>
          <button className="btn" disabled={!sku.trim()} onClick={() => setMode(sku, '')}>Back to automatic</button>
        </div>
        {modes && Object.keys(modes).length > 0 && <ul style={{ margin: '10px 0 0', paddingLeft: 18, fontSize: 14 }}>
          {Object.entries(modes).map(([k, m]) => <li key={k}>{k}: <b>{m}</b> <button className="btn" style={{ marginLeft: 6 }} onClick={() => setMode(k, '')}>Reset</button></li>)}
        </ul>}
      </details>}
      <div className="mp-chips">
        {[['open', 'Waiting'], ['accepted', 'Accepted'], ['purchased', 'Bought'], ['expired', 'Expired'], ['declined', 'Declined'], ['withdrawn', 'Withdrawn'], ['all', 'All']].map(([k, l]) =>
          <button key={k} className="mp-chip" aria-pressed={status === k} onClick={() => load(k)}>{l}</button>)}
      </div>
      <div className="mp-chips">
        {[['all', 'All'], ['member', 'Resellers'], ['public', 'Retail customers']].map(([k, l]) =>
          <button key={k} className="mp-chip" aria-pressed={who === k} onClick={() => setWho(k)}>{l} ({k === 'all' ? rows.length : rows.filter((r) => r.kind === k).length})</button>)}
      </div>
      {msg && <div className="error-box">{msg}</div>}
      {done && <div className="panel" role="status" style={{ marginBottom: 10, color: '#136a3a' }}>{done}</div>}
      {rows.filter((r) => who === 'all' || r.kind === who).length === 0 && <div className="panel">Nothing here.</div>}
      {rows.filter((r) => who === 'all' || r.kind === who).map((o) => {
        const margin = o.cost == null ? null : o.amount - o.cost;
        const waiting = o.status === 'open' || o.status === 'countered';
        return (
          <div className="panel" key={o.id} style={{ marginBottom: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <b>{o.title || o.sku} <span style={{ fontWeight: 400, color: 'var(--muted)' }}>({o.sku})</span></b>
              <span className="status-chip">{o.status}</span>
            </div>
            <div style={{ fontSize: 14, marginTop: 6 }}>
              {o.kind === 'public'
                ? <><span className="status-chip" style={{ background: '#e8eefc', color: '#1d3a8a' }}>Retail customer</span> {o.name} ({o.email}{o.phone ? `, ${o.phone}` : ''}) <span className="status-chip">{o.verified_at ? 'email confirmed' : 'email NOT confirmed'}</span> </>
                : <><span className="status-chip" style={{ background: '#e3f6ea', color: '#136a3a' }}>Reseller</span> {o.business_name || o.email} </>}offered <b>{money(o.amount)}</b> · their price {money(o.list_price)}
              {o.cost != null && <> · cost {money(o.cost)} · margin at offer <b style={{ color: margin < 0 ? 'var(--warn)' : undefined }}>{money(margin)}</b></>}
              {o.agreed_price != null && <> · {o.status === 'countered' ? 'our counter' : 'agreed'} {money(o.agreed_price)}</>}
            </div>
            {o.note && <div style={{ fontSize: 13.5, marginTop: 4, color: 'var(--muted)' }}>“{o.note}”</div>}
            {admin && o.status === 'expired' && o.agreed_price != null && (
              <div style={{ marginTop: 10 }}>
                <button className="btn" onClick={() => { if (confirm(`Reactivate this offer at ${money(o.agreed_price)}? The unit is held again and the buyer is emailed.`)) decide(o, null, null, 'reactivate'); }}>Reactivate</button>
              </div>
            )}
            {o.status === 'countered' && (
              <div style={{ fontSize: 13.5, marginTop: 8 }}>Waiting on the buyer to take our counter of <b>{money(o.agreed_price)}</b>.</div>
            )}
            {waiting && (
              <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                {o.status === 'open' && <button className="btn" onClick={() => decide(o, 'accept')} disabled={busy === o.id || !o.verified_at}>Accept {money(o.amount)}</button>}
                <input id={`counter-${o.id}`} type="number" step="0.01" placeholder="Counter $" value={counter[o.id] || ''} style={{ width: 110 }}
                  onChange={(e) => setCounter({ ...counter, [o.id]: e.target.value })} aria-label="Counter price"
                  onKeyDown={(e) => { if (e.key === 'Enter') decide(o, 'counter', counter[o.id]); }} />
                <button className="btn" onClick={() => decide(o, 'counter', counter[o.id])} disabled={busy === o.id || !o.verified_at}>
                  {busy === o.id ? 'Saving…' : o.status === 'countered' ? 'Send new counter' : 'Counter'}</button>
                <button className="btn" onClick={() => decide(o, 'decline')} disabled={busy === o.id}>Decline</button>
                <button className="btn" onClick={() => { if (confirm('Remove this offer? The buyer is NOT emailed.')) decide(o, null, null, 'close'); }} disabled={busy === o.id}>Remove (no email)</button>
              </div>
            )}
            {o.assigned_to && <div style={{ fontSize: 13.5, marginTop: 8 }}>Assigned to <b>{o.assigned_to}</b></div>}
            {admin && (
              <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <select value={pick[o.id] || ''} onChange={(e) => setPick({ ...pick, [o.id]: e.target.value })} aria-label="Sales rep to contact them">
                  <option value="">Pick a sales rep…</option>
                  {reps.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
                <button className="btn" onClick={() => assign(o)} disabled={!pick[o.id] || busy === o.id}>{o.assigned_to ? 'Move task' : 'Add to their to-do'}</button>
              </div>
            )}
            {waiting && !o.verified_at && <div className="hint" style={{ marginTop: 6 }}>They haven&apos;t confirmed their email yet, so only Decline is possible.</div>}
            {note[o.id] && <div role="status" className={note[o.id].ok ? undefined : 'error-box'} style={{ marginTop: 8, fontSize: 13.5, color: note[o.id].ok ? '#136a3a' : undefined }}>{note[o.id].text}</div>}
          </div>
        );
      })}
    </div>
  );
}
