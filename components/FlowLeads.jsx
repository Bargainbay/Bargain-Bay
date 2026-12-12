'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

// The rep's call screen: one person, call now, one tap for what happened.
const STATUS = [['available', 'Ready'], ['break', 'Break'], ['lunch', 'Lunch'], ['with_customer', 'With a customer']];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const short = (e) => String(e || '').split('@')[0];
const when = (v) => new Date(v).toLocaleString('en-CA', { timeZone: 'America/Toronto', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const row = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' };
const big = { padding: '14px 18px', fontSize: 16 };

export default function FlowLeads({ admin }) {
  const [data, setData] = useState(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const post = useCallback(async (action, body = {}) => {
    const res = await fetch('/api/admin/flow', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...body }) });
    return res.json().catch(() => ({ ok: false, error: 'That did not work.' }));
  }, []);

  const load = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const r = await post('leadsScreen');
      if (r.ok) setData(r); else setMsg(r.error || 'Could not load.');
    } catch { setMsg('No connection. Retrying.'); }
    inFlight.current = false;
  }, [post]);

  useEffect(() => { load(); const t = setInterval(load, 20000); return () => clearInterval(t); }, [load]);

  const act = async (action, body) => {
    setBusy(true); setMsg('');
    let r;
    try { r = await post(action, body); } catch { r = { ok: false, error: 'No connection. Try again.' }; }
    if (!r.ok) setMsg(r.error || 'That did not work.');
    else if (r.message) setMsg(r.message);
    else if (r.retryAt) setMsg(`Next try ${when(r.retryAt)}.`);
    else if (r.closed) setMsg('Three tries, no answer. Closed.');
    inFlight.current = false;
    await load();
    setBusy(false);
    return r;
  };

  if (!data) return <div className="panel">{msg || 'Loading...'}</div>;
  const c = data.card;
  const me = data.me || {};

  return (
    <div style={{ maxWidth: 760 }}>
      <div className="panel">
        <div style={row}>
          {STATUS.map(([k, label]) => (
            <button key={k} type="button" className={`btn${me.status === k ? ' primary' : ''}`} disabled={busy} onClick={() => act('leadsStatus', { status: k })}>{label}</button>
          ))}
          <button type="button" className="btn" disabled={busy} onClick={() => act('leadsTakePhone')}>I have the phone</button>
        </div>
        <p className="hint" style={{ margin: '8px 0 0' }}>
          {me.clockedIn ? 'Clocked in.' : <b>You are not clocked in, so no new leads come to you. <a href="/clock">Clock in</a>.</b>}
          {' '}{data.waiting} waiting for you. Your average callback: <b>{data.myAverage == null ? 'no calls yet' : `${data.myAverage} min`}</b> (last 7 days).
          {data.holder && <> Phone: <b>{data.holder.name || short(data.holder.email)}</b>.</>}
          {!data.switches.clock && <> <b>The callback clock is switched off.</b></>}
        </p>
      </div>

      {msg && <div className="panel" role="status"><b>{msg}</b></div>}
      {c ? <Card key={c.id} c={c} busy={busy} act={act} switches={data.switches} replies={data.replies} />
        : <div className="panel"><h2 style={{ margin: 0 }}>Nobody waiting.</h2><p className="hint">The next person shows up here by themselves.</p></div>}

      <Asks asks={data.openAsks} act={act} busy={busy} />
      <Lookup post={post} />
      {data.waiting > 0 && <Leaving act={act} />}

      <div className="panel">
        <h3 style={{ marginTop: 0 }}>This week</h3>
        <div className="table-wrap"><table className="admin">
          <thead><tr><th>Rep</th><th>Avg callback</th><th>Called</th><th>Within 15 min</th><th>Missed</th><th>Reached</th><th>Sales</th></tr></thead>
          <tbody>
            {data.league.map((s) => (
              <tr key={s.rep}><td>{short(s.rep)}</td><td>{s.avgMinutes == null ? '-' : `${s.avgMinutes} min`}</td><td>{s.called} / {s.leads}</td>
                <td>{s.within15}</td><td>{s.missed}</td><td>{s.contactRate == null ? '-' : `${s.contactRate}%`}</td><td>{s.sales}</td></tr>
            ))}
            {!data.league.length && <tr><td colSpan={7}>No calls yet.</td></tr>}
          </tbody>
        </table></div>
      </div>

      {admin && data.admin && <Manager a={data.admin} act={act} busy={busy} />}
    </div>
  );
}

function Card({ c, busy, act, switches, replies }) {
  const [note, setNote] = useState('');
  const [callAt, setCallAt] = useState('');
  const [why, setWhy] = useState('');
  const [question, setQuestion] = useState('');
  const result = (r, extra = {}) => act('leadsResult', { id: c.id, result: r, note, ...extra });
  return (
    <div className="panel" style={{ borderLeft: `6px solid ${c.red ? 'var(--danger)' : 'var(--charcoal)'}` }}>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0 }}>{c.state === 'calling' ? 'How did it go?' : 'Call now'}: {c.name}{c.hot ? ' (hot)' : ''}</h2>
        <span style={{ color: c.red ? 'var(--danger)' : 'inherit', fontWeight: 700 }}>
          {c.minutesLeft != null ? `${c.minutesLeft} min left` : c.ageMinutes >= 60 ? `waiting ${Math.floor(c.ageMinutes / 60)}h` : `waiting ${c.ageMinutes} min`}
        </span>
      </div>
      <p style={{ fontSize: 22, margin: '6px 0' }}>{c.phoneText}</p>
      <div style={row}>
        <a className="btn primary" style={big} href={`tel:${c.phone}`} onClick={() => act('leadsCall', { id: c.id })}>Call {c.name.split(' ')[0]}</a>
        <button type="button" className="btn" style={big} disabled={busy} onClick={() => act('leadsRing', { id: c.id })}>Ring my phone</button>
      </div>

      <p style={{ margin: '14px 0 4px' }}><b>Say:</b></p>
      {c.openers.map((o) => <p key={o} style={{ margin: '0 0 4px' }}>&ldquo;{o}&rdquo;</p>)}
      {c.note && <p className="hint" style={{ whiteSpace: 'pre-line' }}>{c.note}</p>}

      {c.promised.length > 0 && <><p style={{ margin: '12px 0 4px' }}><b>Already said or promised</b></p>
        <ul style={{ margin: 0 }}>{c.promised.map((p, i) => <li key={i}>{p}</li>)}</ul></>}

      {c.units.length > 0 && <>
        <p style={{ margin: '12px 0 4px' }}><b>Show them</b></p>
        <ul style={{ margin: 0 }}>{c.units.map((u) => <li key={u.sku}><a href={u.link} target="_blank" rel="noreferrer">{u.title}</a>{u.price ? ` - $${u.price.toFixed(2)}` : ''} ({u.sku})</li>)}</ul>
        {switches.units && <button type="button" className="btn" style={{ marginTop: 6 }} disabled={busy} onClick={() => act('leadsSendUnits', { id: c.id })}>Text them these</button>}
      </>}

      {(c.history.notes.length > 0 || c.history.orders.length > 0) && (
        <details style={{ marginTop: 10 }}><summary>History</summary><History h={c.history} /></details>
      )}

      <p style={{ margin: '16px 0 6px' }}><b>What happened?</b></p>
      <div style={row}>
        {[['reached', 'Reached'], ['no_answer', 'No answer'], ['booked', 'Booked'], ['bought', 'Bought']].map(([k, label]) => (
          <button key={k} type="button" className="btn" style={big} disabled={busy} onClick={() => result(k)}>{label}</button>
        ))}
        <select value={why} onChange={(e) => { setWhy(''); if (e.target.value) result('not_interested', { lostReason: e.target.value }); }} disabled={busy} style={big} aria-label="Not interested">
          <option value="">Not interested...</option>
          <option value="price">Price</option><option value="no_stock">We did not have it</option><option value="timing">Not ready yet</option>
          <option value="no_need">No need</option><option value="wrong_number">Wrong number</option><option value="other">Other</option>
        </select>
      </div>
      <div style={{ ...row, marginTop: 8 }}>
        <label>Call them at <input type="datetime-local" value={callAt} onChange={(e) => setCallAt(e.target.value)} /></label>
        <button type="button" className="btn" disabled={busy || !callAt} onClick={() => result('later', { callAt: new Date(callAt).toISOString() })}>Book the call</button>
      </div>
      <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional - your phone's mic key works here)" style={{ width: '100%', marginTop: 8 }} />

      <p style={{ margin: '16px 0 6px' }}><b>Need something from the floor?</b></p>
      <div style={row}>
        <button type="button" className="btn" disabled={busy} onClick={() => act('leadsAsk', { id: c.id, kind: 'photos' })}>I promised photos</button>
        <input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Does it have shelves?" />
        <button type="button" className="btn" disabled={busy || !question.trim()} onClick={async () => { const r = await act('leadsAsk', { id: c.id, kind: 'question', question }); if (r.ok) setQuestion(''); }}>Ask the floor</button>
      </div>

      <details style={{ marginTop: 12 }}><summary>Ready answers</summary>
        {replies.map((r) => (
          <div key={r.key} style={{ marginTop: 8 }}>
            <b>{r.label}</b><div>{r.text}</div>
            <div style={row}>
              <button type="button" className="btn" onClick={() => navigator.clipboard?.writeText(r.text)}>Copy</button>
              {switches.replies && <button type="button" className="btn" disabled={busy} onClick={() => act('leadsSendReply', { id: c.id, key: r.key })}>Text it</button>}
            </div>
          </div>
        ))}
      </details>
    </div>
  );
}

function History({ h }) {
  return (
    <div>
      {h.orders.map((o) => <div key={o.order_number}>Order {o.order_number}: {o.status.replace(/_/g, ' ')}, {o.day}</div>)}
      {h.notes.map((n, i) => <div key={i}>{when(n.at)} {n.by ? `${n.by}: ` : ''}{n.text || n.kind}</div>)}
      {h.othersLeads > 0 && <div>Another rep also has a record of this number.</div>}
      {!h.orders.length && !h.notes.length && !h.othersLeads && <div>Nothing on file.</div>}
    </div>
  );
}

function Lookup({ post }) {
  const [phone, setPhone] = useState('');
  const [res, setRes] = useState(null);
  return (
    <div className="panel">
      <h3 style={{ marginTop: 0 }}>Someone calling back?</h3>
      <form style={row} onSubmit={async (e) => { e.preventDefault(); setRes(await post('leadsLookup', { phone })); }}>
        <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Their phone number" />
        <button className="btn" type="submit">Show history</button>
      </form>
      {res && (res.ok ? <div style={{ marginTop: 8 }}>
        {res.history.leads.map((l) => <div key={l.id}><b>{l.contact_name || l.company}</b> ({l.stage}), since {l.day}</div>)}
        {res.history.tasks.map((t) => <div key={t}>Still owed: {t}</div>)}
        <History h={res.history} />
      </div> : <p>{res.error}</p>)}
    </div>
  );
}

function Asks({ asks, act, busy }) {
  const [text, setText] = useState({});
  if (!asks?.length) return null;
  return (
    <div className="panel">
      <h3 style={{ marginTop: 0, color: 'var(--danger)' }}>Promised and not done ({asks.length})</h3>
      {asks.map((a) => (
        <div key={a.id} style={{ ...row, marginBottom: 8 }}>
          <span><b>{a.name || 'No name'}:</b> {a.kind === 'photos' ? 'photos' : a.question}</span>
          {a.kind === 'question' && <input value={text[a.id] || ''} onChange={(e) => setText({ ...text, [a.id]: e.target.value })} placeholder="Answer" />}
          <button type="button" className="btn" disabled={busy || (a.kind === 'question' && !(text[a.id] || '').trim())} onClick={() => act('leadsAnswer', { askId: a.id, answer: text[a.id] || '' })}>
            {a.kind === 'photos' ? 'Photos sent' : 'Answer'}
          </button>
        </div>
      ))}
    </div>
  );
}

function Leaving({ act }) {
  const [reason, setReason] = useState('');
  return (
    <details className="panel"><summary>Clocking out with people still waiting?</summary>
      <div style={{ ...row, marginTop: 8 }}>
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why are they not called?" style={{ flex: 1 }} />
        <button type="button" className="btn" disabled={reason.trim().length < 5} onClick={() => act('leadsClockOutReason', { reason })}>Record reason</button>
      </div>
    </details>
  );
}

function Manager({ a, act, busy }) {
  const [reps, setReps] = useState(a.config.reps.join(', '));
  const [minutes, setMinutes] = useState(a.config.minutes);
  const [backups, setBackups] = useState(a.config.backups || {});
  const groups = [...new Set([...a.config.reps, ...a.queue.map((q) => q.rep || '')])];
  return (
    <>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>Waiting right now</h3>
        {groups.map((g) => {
          const list = a.queue.filter((q) => (q.rep || '') === g);
          const state = a.reps.find((r) => r.email === g);
          return (
            <div key={g || 'none'} style={{ marginBottom: 10 }}>
              <b>{g ? short(g) : 'Nobody yet'}</b> <span className="hint">{state ? (state.clockedIn ? state.status.replace('_', ' ') : 'not clocked in') : ''} - {list.length}</span>
              {list.map((q) => (
                <div key={q.id} style={{ color: q.age >= 60 && q.state !== 'retry' ? 'var(--danger)' : 'inherit' }}>
                  {q.name || 'No name'}: {q.state === 'retry' ? `try again ${when(q.retry_at)}` : q.state === 'calling' ? 'on the call, no result yet' : `waiting ${q.age < 60 ? `${q.age} min` : `${Math.floor(q.age / 60)}h`}`}{q.misses ? `, missed ${q.misses}x` : ''}
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <details className="panel"><summary>Who is on the call queue</summary>
        <p><label>Rep emails<br /><input value={reps} onChange={(e) => setReps(e.target.value)} style={{ width: '100%' }} /></label></p>
        <p><label>Minutes to call a new lead <input type="number" min="5" max="120" value={minutes} onChange={(e) => setMinutes(e.target.value)} style={{ width: 80 }} /></label></p>
        <p className="hint">Backup for the day: gets leads only when no rep is clocked in.</p>
        {DAYS.map((d, i) => (
          <label key={d} style={{ display: 'block' }}>{d} <input value={backups[i] || ''} onChange={(e) => setBackups({ ...backups, [i]: e.target.value })} placeholder="email" /></label>
        ))}
        <button type="button" className="btn primary" style={{ marginTop: 8 }} disabled={busy} onClick={() => act('leadsConfig', { reps, minutes, backups })}>Save</button>
      </details>
    </>
  );
}
