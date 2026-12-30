'use client';
import { useState } from 'react';
import { useLiveCalls, CallStatus } from './CrmCalls';
import CrmImport from './CrmImport';
import { CHANNELS, channelLabel } from '../lib/crm-rules';
import { LOST_REASONS } from '../lib/lead-rules';
import { formatPhone } from '../lib/constants';

const VIEWS = [['waiting', 'Waiting on us'], ['due', 'Follow-up due'], ['stock', 'We have it now'], ['open', 'All open'], ['nocontact', 'No phone or email'], ['lost', 'Lost'], ['all', 'Everyone']];

export const ago = (d) => {
  if (!d) return '';
  const m = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 60000));
  if (m < 60) return `${m}m ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
};
export const digits = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 ? `1${d}` : d; };
export const offer = (name, u) => `Hi ${String(name || '').split(' ')[0] || 'there'}, it's Bargain Bay in Pickering. We have this in now: ${u.title} for $${Math.round(u.price)}. https://bargainbay.ca/product/${encodeURIComponent(u.id)}`;

export default function CrmHub({ initial, status, reps = [], isAdmin, capture }) {
  const [tab, setTab] = useState('waiting');
  const [data, setData] = useState(initial);
  const [q, setQ] = useState('');
  const [source, setSource] = useState('');
  const [owner, setOwner] = useState('');
  const [side, setSide] = useState('');
  const [picked, setPicked] = useState([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [pulled, setPulled] = useState(status);

  async function load(next = {}) {
    const p = { view: tab, q, source, owner, side, offset: 0, ...next };
    if (p.view === 'add') return;
    setBusy(true); setPicked([]);
    const r = await fetch(`/api/admin/crm-hub?${new URLSearchParams(p)}`);
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setMsg(d.error || 'Could not load.');
    setData(p.offset ? { ...d, rows: [...data.rows, ...d.rows] } : d);
  }
  useLiveCalls(() => { if (!picked.length) load(); });
  const go = (view) => { setTab(view); setMsg(''); if (view !== 'add') load({ view }); };
  const post = async (body) => {
    setBusy(true); setMsg('');
    const r = await fetch('/api/admin/crm-hub', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) setMsg(d.error || 'That did not work.');
    return r.ok ? d : null;
  };
  const check = async () => {
    const d = await post({ action: 'pull' });
    if (!d) return;
    setPulled(d);
    setMsg(`${d.created || 0} new, ${d.repeat || 0} repeat enquiries.`);
    load();
  };
  const bulk = async (what, value) => {
    const d = await post({ action: 'bulk', ids: picked, do: what, value });
    if (d) { setMsg(`${d.done} updated.`); load(); }
  };
  const toggle = (id) => setPicked((x) => (x.includes(id) ? x.filter((i) => i !== id) : [...x, id]));
  const counts = data.counts || {};

  return (
    <div className="crm">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <h1 style={{ margin: '4px 0', color: 'var(--charcoal)' }}>CRM</h1>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="hint" style={{ fontSize: 12 }}>
            {pulled?.at ? `Checked ${ago(pulled.at)}` : 'Not checked yet'}{pulled && pulled.phone === false ? ' · phone system not connected' : ''}
          </span>
          <button className="btn" disabled={busy} onClick={check}>Check for new</button>
          <a className="btn" href="/sales/pipeline">Pipeline</a>
          <a className="btn" href="/admin/lead-log">Source report</a>
          {isAdmin && <a className="btn" href="/api/admin/crm-hub?export=1">Download</a>}
          <button className="btn" style={{ background: 'var(--charcoal)', color: '#fff' }} onClick={() => go('add')}>+ Add leads</button>
        </div>
      </div>
      {pulled?.errors?.length > 0 && <p role="alert" style={{ color: 'var(--red, #c33)', fontSize: 13 }}>Could not read: {pulled.errors.join('; ')}</p>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '10px 0' }}>
        {VIEWS.map(([k, label]) => (
          <button key={k} className="btn" aria-pressed={tab === k} onClick={() => go(k)}
            style={tab === k ? { background: 'var(--charcoal)', color: '#fff' } : undefined}>
            {label}{counts[k] != null ? ` (${counts[k]})` : ''}
          </button>
        ))}
      </div>
      {msg && <p role="status" style={{ fontWeight: 700 }}>{msg}</p>}

      {tab === 'add' ? <CrmImport reps={reps} isAdmin={isAdmin} capture={capture} onDone={() => load({ view: 'waiting' })} /> : (
        <>
          <form onSubmit={(e) => { e.preventDefault(); load(); }} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, number, email, what they want" aria-label="Search" style={{ minWidth: 240 }} />
            <select value={source} onChange={(e) => { setSource(e.target.value); load({ source: e.target.value }); }} aria-label="Source">
              <option value="">Every source</option>
              {Object.entries(CHANNELS).map(([k, c]) => <option key={k} value={k}>{c.label}</option>)}
            </select>
            <select value={side} onChange={(e) => { setSide(e.target.value); load({ side: e.target.value }); }} aria-label="Business">
              <option value="">Both businesses</option><option value="bb">Bargain Bay</option><option value="rs">RS Solutions</option>
            </select>
            {isAdmin && (
              <select value={owner} onChange={(e) => { setOwner(e.target.value); load({ owner: e.target.value }); }} aria-label="Owner">
                <option value="">Everyone&apos;s</option><option value="pool">Nobody&apos;s</option>
                {reps.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            )}
            <button className="btn" type="submit">Search</button>
          </form>

          {picked.length > 0 && (
            <div className="panel" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <b>{picked.length} ticked</b>
              {isAdmin && (
                <select value="" onChange={(e) => bulk('assign', e.target.value === 'pool' ? '' : e.target.value)} aria-label="Assign to">
                  <option value="">Give to…</option><option value="pool">Nobody</option>
                  {reps.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              )}
              <select value="" onChange={(e) => e.target.value && bulk('lost', e.target.value)} aria-label="Mark lost">
                <option value="">Mark lost…</option>
                {LOST_REASONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </div>
          )}

          {!data.rows.length && <div className="panel">{tab === 'waiting' ? 'Nobody is waiting on an answer.' : 'Nothing here.'}</div>}
          {data.rows.map((l) => (
            <div key={l.id} className="panel" style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginBottom: 8 }}>
              <input type="checkbox" checked={picked.includes(l.id)} onChange={() => toggle(l.id)} aria-label={`Tick ${l.contact_name || l.phone || l.id}`} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
                  <a href={`/admin/crm/${l.id}`} style={{ fontWeight: 700, fontSize: 16 }}>{l.contact_name || l.company || (l.phone ? formatPhone(l.phone) : l.email) || 'No name'}</a>
                  <span title={l.why.join(', ')} style={{ fontSize: 12, fontWeight: 700, padding: '1px 8px', borderRadius: 10, background: l.score >= 60 ? '#b4452c' : l.score >= 35 ? '#a86b00' : '#777', color: '#fff' }}>{l.score}</span>
                  <span className="hint" style={{ fontSize: 12 }}>{channelLabel(l.inbound_channel) || l.source || ''}{l.source_detail ? ` · ${l.source_detail}` : ''} · {ago(l.inbound_at || l.created_at)} · {l.stage}{isAdmin ? ` · ${l.owner_email || 'nobody'}` : ''}</span>
                </div>
                {l.phone && <div style={{ fontSize: 13 }}><CallStatus call={l.last_call} ago={ago} /></div>}
                {l.wanted && <div style={{ fontSize: 14 }}>Wants: {l.wanted}</div>}
                {l.last_note && <div className="hint" style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.last_note}</div>}
                {l.matches[0] && <div style={{ fontSize: 13 }}>In stock: <a href={`/product/${encodeURIComponent(l.matches[0].id)}`} target="_blank" rel="noreferrer">{l.matches[0].title}</a> ${Math.round(l.matches[0].price)}</div>}
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                  {l.phone && <a className="btn" href={`tel:+${digits(l.phone)}`}>Call {formatPhone(l.phone)}</a>}
                  {l.phone && <a className="btn" href={`sms:+${digits(l.phone)}${l.matches[0] ? `?&body=${encodeURIComponent(offer(l.contact_name, l.matches[0]))}` : ''}`}>Text</a>}
                  {l.phone && <a className="btn" target="_blank" rel="noreferrer" href={`https://wa.me/${digits(l.phone)}${l.matches[0] ? `?text=${encodeURIComponent(offer(l.contact_name, l.matches[0]))}` : ''}`}>WhatsApp</a>}
                  {l.email && <a className="btn" href={`mailto:${l.email}`}>Email</a>}
                  <a className="btn" href={`/admin/crm/${l.id}`}>Open</a>
                </div>
              </div>
            </div>
          ))}
          {data.rows.length < data.total && <button className="btn" disabled={busy} onClick={() => load({ offset: data.rows.length })}>Show more ({data.total - data.rows.length})</button>}
        </>
      )}
    </div>
  );
}
