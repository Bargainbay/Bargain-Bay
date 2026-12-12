'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';

const KINDS = { supplier: 'Supplier', driver: 'Driver', landlord: 'Landlord', client: 'Regular client' };
const money = (n) => `$${Math.round(Number(n) || 0).toLocaleString('en-CA')}`;

export default function FlowSales({ data }) {
  const router = useRouter();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [contact, setContact] = useState({ name: '', phone: '', kind: 'landlord', note: '' });
  const [rule, setRule] = useState('');

  async function run(action, body, done) {
    setBusy(true); setNote('Saving…');
    try {
      const r = await fetch('/api/admin/flow', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...body }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.ok === false) setNote(d.error || 'Not saved.');
      else { setNote(d.say || 'Saved.'); done?.(); router.refresh(); }
    } catch { setNote('Not saved. Check your connection.'); }
    setBusy(false);
  }

  const why = (action, id) => (
    <select value="" disabled={busy} onChange={(e) => e.target.value && run(action, { id, reason: e.target.value })} aria-label="Why it was lost">
      <option value="">Lost because…</option>
      {data.reasons.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
    </select>
  );
  const field = (k) => ({ value: contact[k], onChange: (e) => setContact({ ...contact, [k]: e.target.value }) });

  return (
    <div>
      <div className="panel">
        <h1 style={{ marginTop: 0 }}>Sales follow-through</h1>
        <label><input type="checkbox" checked={data.free} disabled={busy} onChange={(e) => run('sales_free', { free: e.target.checked })} /> I am free to take call-backs for the next hour</label>
        {note && <p role="status">{note}</p>}
      </div>

      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Waiting for a call back ({data.calls.length})</h2>
        {!data.calls.length && <p>Nobody is waiting.</p>}
        {data.calls.map((c) => (
          <p key={c.id}>
            <b>{c.name || 'Caller'}</b> {c.phone && <a href={`tel:${c.phone}`}>{c.phone}</a>}<br />{c.title}<br />
            <button type="button" disabled={busy} onClick={() => run('sales_called', { id: c.id })}>I called them</button>{' '}
            {why('sales_lost_call', c.id)}
          </p>
        ))}
      </div>

      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Open leads: close the dead ones</h2>
        {!data.leads.length && <p>No open leads.</p>}
        {data.leads.map((l) => <p key={l.id}><b>{l.name}</b> {l.phone} {why('sales_lost_lead', l.id)}</p>)}
      </div>

      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Quotes expiring in 3 days, largest first</h2>
        {!data.quotes.length && <p>None.</p>}
        {data.quotes.map((q) => <p key={q.id}><b>{money(q.total)}</b> {q.number} {q.name || q.email} (expires {q.expires})</p>)}
      </div>

      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Asked about, never visited</h2>
        {!data.interest.length && <p>Nothing stands out.</p>}
        {data.interest.map((u) => <p key={u.sku}><b>{u.sku}</b> {u.name}: {u.people} callers, {money(u.price)}, {u.photos} own photos. Check the photos or the price.</p>)}
        <h2>Slow replies, last 7 days</h2>
        {data.slow.length ? data.slow.map((s) => <p key={s}>{s}</p>) : <p>Nothing waited over an hour.</p>}
      </div>

      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Callers the phone should recognise</h2>
        <form onSubmit={(e) => { e.preventDefault(); run('sales_contact_add', contact, () => setContact({ name: '', phone: '', kind: contact.kind, note: '' })); }}>
          <input placeholder="Name" required {...field('name')} />{' '}
          <input placeholder="Phone" required inputMode="tel" {...field('phone')} />{' '}
          <select aria-label="Type" {...field('kind')}>{data.kinds.map((k) => <option key={k} value={k}>{KINDS[k]}</option>)}</select>{' '}
          <input placeholder="Note (optional)" {...field('note')} />{' '}
          <button type="submit" disabled={busy}>Add</button>
        </form>
        {data.contacts.map((c) => (
          <p key={c.phone_key}><b>{c.name}</b> {c.phone_key} {KINDS[c.kind]} {c.note}{' '}
            <button type="button" disabled={busy} onClick={() => run('sales_contact_remove', { phone: c.phone_key })}>Remove</button></p>
        ))}
      </div>

      {data.admin && (
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Tell the phone about today</h2>
          <form onSubmit={(e) => { e.preventDefault(); run('sales_booking_rule', { text: rule }, () => setRule('')); }}>
            <input placeholder="not taking bookings after 4 today" required value={rule} onChange={(e) => setRule(e.target.value)} style={{ minWidth: 260 }} />{' '}
            <button type="submit" disabled={busy}>Set</button>{' '}
            <button type="button" disabled={busy} onClick={() => run('sales_booking_rule', { text: 'bookings open' })}>Open bookings again</button>
          </form>
        </div>
      )}
    </div>
  );
}
