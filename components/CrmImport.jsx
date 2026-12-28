'use client';
import { useState } from 'react';
import { CHANNELS, MANUAL_CHANNELS, fromFacebookThread, facebookOwner } from '../lib/crm-rules';

const URL_ = '/api/admin/crm-hub/import';

export default function CrmImport({ reps = [], isAdmin, capture, onDone }) {
  const [channel, setChannel] = useState('call');
  const [side, setSide] = useState('bb');
  const [detail, setDetail] = useState('');
  const [assignTo, setAssignTo] = useState('');
  const [quick, setQuick] = useState({ name: '', phone: '', email: '', wanted: '' });
  const [text, setText] = useState('');
  const [rows, setRows] = useState(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const send = async (init) => {
    setBusy(true); setMsg('');
    try {
      const r = await fetch(URL_, init);
      const d = await r.json().catch(() => ({ error: r.status === 413 ? 'That file is too big. Export the chat without media.' : 'That did not work.' }));
      if (!r.ok) { setMsg(d.error || 'That did not work.'); return null; }
      return d;
    } catch { setMsg('No connection. Try again.'); return null; } finally { setBusy(false); }
  };
  const json = (body) => send({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const show = (d) => {
    if (!d) return;
    setRows(d.candidates.map((c) => ({ ...c, on: true })));
    if (d.channel) setChannel(d.channel);
    setMsg(d.candidates.length ? d.note || '' : d.note || 'Nobody with a name or number was found.');
  };

  const commit = async (list, ch = channel) => {
    let total = { created: 0, repeat: 0, seen: 0, ignored: 0, failed: 0 };
    for (let i = 0; i < list.length; i += 100) {
      const d = await json({ action: 'commit', candidates: list.slice(i, i + 100), channel: ch, side, sourceDetail: detail, assignTo });
      if (!d) return false;
      for (const k of ['created', 'repeat', 'seen', 'ignored']) total[k] += d[k] || 0;
      total.failed += d.failed?.length || 0;
      setMsg(`Saving… ${Math.min(i + 100, list.length)} of ${list.length}`);
    }
    setMsg(`${total.created} new, ${total.repeat} already known (added to their history), ${total.seen} already imported${total.ignored ? `, ${total.ignored} marked not a lead` : ''}${total.failed ? `, ${total.failed} failed` : ''}.`);
    setRows(null); setText('');
    onDone?.();
    return true;
  };

  async function files(e) {
    const list = [...e.target.files];
    e.target.value = '';
    if (!list.length) return;
    // Facebook's download is many small JSON files. Read here, send only the people.
    if (list.every((f) => /\.json$/i.test(f.name))) {
      const threads = [];
      for (const f of list) { try { threads.push(JSON.parse(await f.text())); } catch { /* not a thread file */ } }
      const me = facebookOwner(threads);
      const found = threads.map((t) => fromFacebookThread(t, me)).filter(Boolean).map((c) => ({ ...c, sourceDetail: me || null }));
      if (!found.length) return setMsg('No conversations found. Pick the message_1.json files.');
      setChannel('messenger');
      return show({ ...(await json({ action: 'check', candidates: found })), note: `${found.length} conversations. Untick anyone who is not a customer.` });
    }
    const all = [];
    let note = '', ch = '';
    for (const f of list) {
      const form = new FormData();
      let file = f;
      // Screenshots are shrunk so they fit in one request.
      if (f.type.startsWith('image/')) {
        const { compressPhotos } = await import('./photo-pick');
        const small = (await compressPhotos([f]).catch(() => null))?.ok?.[0]?.blob;
        if (small) file = small;
      }
      form.append('file', file, f.name);
      const d = await send({ method: 'POST', body: form });
      if (!d) return;
      all.push(...d.candidates); note = d.note || note; ch = d.channel || ch;
    }
    show({ candidates: all, note, channel: ch || undefined });
  }

  const edit = (i, k, v) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const ticked = (rows || []).filter((r) => r.on);

  return (
    <div>
      <div className="panel" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'end' }}>
        <label>Where from<br /><select value={channel} onChange={(e) => setChannel(e.target.value)}>{MANUAL_CHANNELS.map((k) => <option key={k} value={k}>{CHANNELS[k].label}</option>)}</select></label>
        <label>Business<br /><select value={side} onChange={(e) => setSide(e.target.value)}><option value="bb">Bargain Bay</option><option value="rs">RS Solutions</option></select></label>
        <label>Who sent them<br /><input value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="Lead gen, partner, page" /></label>
        {isAdmin && <label>Give to<br /><select value={assignTo} onChange={(e) => setAssignTo(e.target.value)}><option value="">Nobody yet</option>{reps.map((r) => <option key={r} value={r}>{r}</option>)}</select></label>}
      </div>
      {msg && <p role="status" style={{ fontWeight: 700 }}>{msg}</p>}

      {rows?.length ? (
        <div className="panel">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
            <b>{ticked.length} of {rows.length} ticked</b>
            <button className="btn" disabled={busy || !ticked.length} onClick={() => commit(ticked.map(({ on, known, ...c }) => c))} style={{ background: 'var(--charcoal)', color: '#fff' }}>Add to CRM</button>
            <button className="btn" onClick={() => setRows(rows.map((r) => ({ ...r, on: !ticked.length })))}>{ticked.length ? 'Untick all' : 'Tick all'}</button>
            <button className="btn" onClick={() => { setRows(null); setMsg(''); }}>Cancel</button>
          </div>
          <div className="table-wrap">
            <table className="admin">
              <thead><tr><th></th><th>Name</th><th>Phone</th><th>Email</th><th>Wants</th><th>Note</th><th></th></tr></thead>
              <tbody>
                {rows.slice(0, 300).map((r, i) => (
                  <tr key={i}>
                    <td><input type="checkbox" checked={r.on} onChange={(e) => edit(i, 'on', e.target.checked)} aria-label="Include" /></td>
                    <td><input value={r.name || ''} onChange={(e) => edit(i, 'name', e.target.value)} aria-label="Name" /></td>
                    <td><input value={r.phone || ''} onChange={(e) => edit(i, 'phone', e.target.value)} aria-label="Phone" style={{ width: 130 }} /></td>
                    <td><input value={r.email || ''} onChange={(e) => edit(i, 'email', e.target.value)} aria-label="Email" /></td>
                    <td><input value={r.wanted || ''} onChange={(e) => edit(i, 'wanted', e.target.value)} aria-label="Wants" /></td>
                    <td style={{ maxWidth: 260, fontSize: 12 }}>{String(r.message || '').slice(0, 140)}</td>
                    <td style={{ fontSize: 12 }}>{r.known === 'lead' ? 'already a lead' : r.known === 'customer' ? 'past customer' : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > 300 && <p className="hint">Showing the first 300. All ticked rows are saved.</p>}
        </div>
      ) : (
        <>
          <div className="panel">
            <h3 style={{ marginTop: 0 }}>Drop in a file</h3>
            <p className="hint">WhatsApp chat export (.txt or .zip, without media), screenshots, spreadsheet or Facebook lead download (.csv, .xlsx), phone contacts (.vcf), or the message_1.json files from your Facebook download.</p>
            <input type="file" multiple disabled={busy} onChange={files} accept=".txt,.zip,.csv,.tsv,.xlsx,.vcf,.json,image/*" aria-label="Files" />
          </div>
          <div className="panel">
            <h3 style={{ marginTop: 0 }}>Or paste</h3>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={7} style={{ width: '100%' }} placeholder="Messages from the lead team, a Marketplace chat, a list of numbers…" aria-label="Paste" />
            <button className="btn" disabled={busy || !text.trim()} onClick={async () => show(await json({ text }))}>{busy ? 'Reading…' : 'Find the people'}</button>
          </div>
          <form className="panel" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} onSubmit={async (e) => {
            e.preventDefault();
            if (await commit([{ ...quick, message: quick.wanted }])) setQuick({ name: '', phone: '', email: '', wanted: '' });
          }}>
            <h3 style={{ width: '100%', margin: 0 }}>Or one person (someone on the phone or at the counter)</h3>
            {[['name', 'Name'], ['phone', 'Phone'], ['email', 'Email'], ['wanted', 'What they want']].map(([k, l]) => (
              <input key={k} value={quick[k]} onChange={(e) => setQuick({ ...quick, [k]: e.target.value })} placeholder={l} aria-label={l} />
            ))}
            <button className="btn" disabled={busy || (!quick.phone && !quick.email && !quick.name)}>Add</button>
          </form>
          {capture && (
            <details className="panel">
              <summary><b>Send from your phone without opening this page</b></summary>
              <p style={{ fontSize: 13 }}>In the iPhone Shortcuts app: new shortcut, “Show in Share Sheet”, add “Get contents of URL”. Method POST, address <code>https://bargainbay.ca/api/leads/capture</code>, headers <code>x-crm-user</code> and <code>x-crm-key</code> below, form field <code>file</code> (the screenshot) or <code>text</code>.</p>
              <p style={{ fontSize: 13, wordBreak: 'break-all' }}>x-crm-user: <code>{capture.user}</code><br />x-crm-key: <code>{capture.key}</code></p>
              <p className="hint">This key only adds leads under your name. Don&apos;t share it.</p>
            </details>
          )}
        </>
      )}
    </div>
  );
}
