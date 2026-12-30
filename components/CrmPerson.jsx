'use client';
import { useState } from 'react';
import { useLiveCalls, CallStatus } from './CrmCalls';
import { ago, digits, offer } from './CrmHub';
import { channelLabel } from '../lib/crm-rules';
import { ACTIVITY_TYPES, OUTCOMES, LOST_REASONS, WANTED_CATEGORIES, STAGES } from '../lib/lead-rules';
import { formatPhone } from '../lib/constants';

export default function CrmPerson({ initial, isAdmin }) {
  const [d, setD] = useState(initial);
  const l = d.lead;
  const [act, setAct] = useState({ kind: 'call', outcome: '', notes: '', nextStepAt: '' });
  const [edit, setEdit] = useState(null);
  const [mergeId, setMergeId] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = async () => { const r = await fetch(`/api/admin/crm-hub?id=${l.id}`); if (r.ok) setD(await r.json()); };
  useLiveCalls(reload);
  const post = async (body, ok) => {
    setBusy(true); setMsg('');
    const r = await fetch('/api/admin/crm-hub', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg(out.error || 'That did not work.'); if (out.existingId) setMergeId(String(out.existingId)); return false; }
    if (ok) setMsg(ok);
    await reload();
    return true;
  };
  const startEdit = () => setEdit({ contactName: l.contact_name || '', company: l.company || '', phone: l.phone || '', email: l.email || '', wanted: l.wanted || '', wantedCategory: l.wanted_category || '', estValue: l.est_value ?? '', nextStep: l.next_step || '', nextStepAt: l.next_step_at || '', side: l.side });
  const name = l.contact_name || l.company || (l.phone ? formatPhone(l.phone) : l.email) || 'No name';

  return (
    <div className="crm">
      <p style={{ margin: '4px 0' }}><a href="/admin/crm">← CRM</a></p>
      <h1 style={{ margin: '4px 0', color: 'var(--charcoal)' }}>{name}</h1>
      <p className="hint">{l.stage}{l.lost_reason ? ` (${l.lost_reason.replace(/_/g, ' ')})` : ''} · {channelLabel(l.inbound_channel) || l.source} · added {ago(l.created_at)} · score {l.score}{l.why.length ? ` (${l.why.join(', ')})` : ''}{isAdmin ? ` · ${l.owner_email || 'nobody’s'}` : ''}{d.orders ? ` · bought ${d.orders}×, $${d.spent.toFixed(2)}` : ''}</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
        {l.phone && <a className="btn" href={`tel:+${digits(l.phone)}`}>Call {formatPhone(l.phone)}</a>}
        {l.phone && <a className="btn" href={`sms:+${digits(l.phone)}`}>Text</a>}
        {l.phone && <a className="btn" target="_blank" rel="noreferrer" href={`https://wa.me/${digits(l.phone)}`}>WhatsApp</a>}
        {l.email && <a className="btn" href={`mailto:${l.email}`}>Email</a>}
        <a className="btn" href="/admin/quotes">Quote</a>
        <a className="btn" href="/admin/invoices">Invoice</a>
        <button className="btn" onClick={startEdit}>Edit details</button>
        {!l.customer_id && (l.phone || l.email) && <button className="btn" disabled={busy} onClick={() => post({ action: 'convert', id: l.id }, 'Now a customer.')}>Make a customer</button>}
        <button className="btn" disabled={busy} onClick={() => window.confirm('Not a lead? This number will not come back.') && post({ action: 'notlead', id: l.id }, 'Removed from the list.')}>Not a lead</button>
      </div>
      {l.phone && <p style={{ margin: '0 0 10px' }}><CallStatus call={l.last_call} ago={ago} /></p>}
      {msg && <p role="status" style={{ fontWeight: 700 }}>{msg}</p>}

      {edit && (
        <form className="panel" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} onSubmit={async (e) => { e.preventDefault(); if (await post({ action: 'update', id: l.id, lead: edit }, 'Saved.')) setEdit(null); }}>
          {[['contactName', 'Name'], ['company', 'Company'], ['phone', 'Phone'], ['email', 'Email'], ['wanted', 'What they want'], ['estValue', 'Worth $'], ['nextStep', 'Next step']].map(([k, label]) => (
            <label key={k}>{label}<br /><input value={edit[k]} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} /></label>
          ))}
          <label>Type<br /><select value={edit.wantedCategory} onChange={(e) => setEdit({ ...edit, wantedCategory: e.target.value })}><option value="">—</option>{WANTED_CATEGORIES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
          <label>Follow up on<br /><input type="date" value={edit.nextStepAt} onChange={(e) => setEdit({ ...edit, nextStepAt: e.target.value })} /></label>
          <label>Business<br /><select value={edit.side} onChange={(e) => setEdit({ ...edit, side: e.target.value })}><option value="bb">Bargain Bay</option><option value="rs">RS Solutions</option><option value="both">Both</option></select></label>
          <div style={{ width: '100%', display: 'flex', gap: 8 }}><button className="btn" disabled={busy}>Save</button><button type="button" className="btn" onClick={() => setEdit(null)}>Cancel</button></div>
        </form>
      )}
      {isAdmin && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10, alignItems: 'center' }}>
          <span className="hint">Same person as lead #</span>
          <input value={mergeId} onChange={(e) => setMergeId(e.target.value.replace(/\D/g, ''))} style={{ width: 80 }} aria-label="Other lead number" />
          <button className="btn" disabled={busy || !mergeId} onClick={async () => { if (window.confirm(`Fold lead #${mergeId} into this one? This cannot be undone.`) && await post({ action: 'merge', keepId: l.id, dropId: Number(mergeId) }, 'Merged.')) setMergeId(''); }}>Merge into this one</button>
          <span className="hint">This is #{l.id}</span>
        </div>
      )}

      {d.matches.length > 0 && (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>In stock for them now</h3>
          {d.matches.map((u) => (
            <div key={u.id} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 6 }}>
              <a href={`/product/${encodeURIComponent(u.id)}`} target="_blank" rel="noreferrer">{u.title}</a> <b>${Math.round(u.price)}</b> <span className="hint">{u.condition}</span>
              {l.phone && <a className="btn" href={`sms:+${digits(l.phone)}?&body=${encodeURIComponent(offer(l.contact_name, u))}`}>Text it</a>}
              <button className="btn" onClick={() => navigator.clipboard.writeText(offer(l.contact_name, u)).then(() => setMsg('Message copied.'))}>Copy</button>
            </div>
          ))}
        </div>
      )}

      <form className="panel" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} onSubmit={async (e) => {
        e.preventDefault();
        if (await post({ action: 'log', id: l.id, activity: act }, 'Logged.')) setAct({ kind: act.kind, outcome: '', notes: '', nextStepAt: '' });
      }}>
        <select value={act.kind} onChange={(e) => setAct({ ...act, kind: e.target.value })} aria-label="What you did">{ACTIVITY_TYPES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
        <select value={act.outcome} onChange={(e) => setAct({ ...act, outcome: e.target.value })} aria-label="Result"><option value="">Result…</option>{OUTCOMES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
        <input value={act.notes} onChange={(e) => setAct({ ...act, notes: e.target.value })} placeholder="What was said" aria-label="Notes" style={{ flex: 1, minWidth: 220 }} />
        <label className="hint">Follow up <input type="date" value={act.nextStepAt} onChange={(e) => setAct({ ...act, nextStepAt: e.target.value })} /></label>
        <button className="btn" disabled={busy}>Log</button>
        <select value="" aria-label="Move to" onChange={(e) => { const v = e.target.value; if (v) post({ action: 'stage', id: l.id, stage: v.split(':')[0], lostReason: v.split(':')[1] }, 'Moved.'); }}>
          <option value="">Move to…</option>
          {STAGES.filter(([k]) => !['won', 'lost'].includes(k)).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          {LOST_REASONS.map(([k, t]) => <option key={k} value={`lost:${k}`}>Lost: {t}</option>)}
        </select>
      </form>

      <div className="panel">
        <h3 style={{ marginTop: 0 }}>History</h3>
        {!d.timeline.length && <p className="hint">Nothing yet.</p>}
        {d.timeline.map((t, i) => (
          <div key={i} style={{ borderTop: i ? '1px solid var(--line, #eee)' : 0, padding: '7px 0', fontSize: 14 }}>
            <span className="hint" style={{ fontSize: 12 }}>{new Date(t.at).toLocaleString('en-CA', { timeZone: 'America/Toronto', dateStyle: 'medium', timeStyle: 'short' })} · {t.type}{t.by ? ` · ${t.by}` : ''}</span>
            <div style={{ whiteSpace: 'pre-wrap' }}>{t.text}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
