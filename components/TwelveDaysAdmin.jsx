'use client';
import { useState, useEffect } from 'react';
import { REQUIRED, BONUS, OTHER_CHECKS, DRAW_DATES, ENTRY_OPENS, boughtOn, LAST_DRAW, qualified, ticketsOn, missing } from '../lib/twelve-days-rules';

const clamp = (d) => (d < ENTRY_OPENS ? ENTRY_OPENS : d > LAST_DRAW ? LAST_DRAW : d);
const short = (d) => `Dec ${Number(d.slice(8))}`;
const LABELS = { followed_on: 'Followed', shared_on: 'Story + tag', tagged_on: 'Tagged 3', fb_on: 'Facebook +1', yt_on: 'YouTube +1' };

export default function TwelveDaysAdmin({ initial }) {
  const [o, setO] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [handle, setHandle] = useState('');
  const [date, setDate] = useState(clamp(initial.today));
  const [q, setQ] = useState('');
  const [view, setView] = useState('all');

  async function call(payload) {
    setBusy(true); setErr('');
    try {
      const r = await fetch('/api/admin/giveaway/twelve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.error || 'Failed.'); return false; }
      setO(d); return true;
    } catch { setErr('Network error.'); return false; } finally { setBusy(false); }
  }

  // Live: re-read every 30s while the page is open, but only touch the answers so nothing being typed is lost.
  useEffect(() => {
    const t = setInterval(async () => {
      try {
        const r = await fetch('/api/admin/giveaway/twelve', { cache: 'no-store' });
        if (!r.ok) return;
        const d = await r.json();
        setO((cur) => ({ ...cur, answers: d.answers, feed: d.feed, draws: d.draws }));
      } catch { /* keep what is on screen */ }
    }, 30000);
    return () => clearInterval(t);
  }, []);

  const all = o.entrants;
  const complete = all.filter((e) => !missing(e).length);
  const count = (k) => all.filter((e) => e[k]).length;
  const entries = complete.reduce((n, e) => n + ticketsOn(e, LAST_DRAW), 0);
  const shown = all.filter((e) => (view === 'all' || (view === 'in' ? !missing(e).length : missing(e).length > 0))
    && (!q.trim() || e.handle.toLowerCase().includes(q.trim().replace(/^@/, '').toLowerCase())));

  return (
    <div className="panel" style={{ maxWidth: 1100 }}>
      <h2 style={{ marginTop: 0 }}>12 Days of Giveaways</h2>
      <h3 style={{ fontSize: 14, margin: '0 0 6px' }}>The rules to check</h3>
      <ul style={{ fontSize: 14, margin: '0 0 8px' }}>
        {REQUIRED.map(([k, label]) => <li key={k}><b>Required:</b> {label}</li>)}
        {BONUS.map(([k, label]) => <li key={k}>{label}</li>)}
        {OTHER_CHECKS.map((c) => <li key={c}>Check on the winner: {c}</li>)}
      </ul>
      <p className="hint">Instagram does not send us this, so tick each box after you have seen it on Instagram.</p>

      <p style={{ fontSize: 14.5 }}>
        <b>{all.length}</b> candidates · <b>{complete.length}</b> completed all rules · <b>{all.length - complete.length}</b> incomplete ·
        followed <b>{count('followed_on')}</b> · story <b>{count('shared_on')}</b> · tagged 3 <b>{count('tagged_on')}</b> ·
        Facebook <b>{count('fb_on')}</b> · YouTube <b>{count('yt_on')}</b> · <b>{entries}</b> entries in total
      </p>
      {err && <div className="error-box">{err}</div>}

      <form className="btn-row" style={{ alignItems: 'center', flexWrap: 'wrap' }}
        onSubmit={async (e) => { e.preventDefault(); if (handle.trim() && await call({ action: 'add', handle })) setHandle(''); }}>
        <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="@instagram handle" style={{ maxWidth: 240 }} />
        <button className="btn primary" disabled={busy || !handle.trim()}>Add candidate</button>
        <label style={{ fontSize: 13 }}>Date new ticks as done on{' '}
          <input type="date" value={date} min={ENTRY_OPENS} max={LAST_DRAW} onChange={(e) => setDate(e.target.value)} style={{ width: 'auto' }} />
        </label>
      </form>

      <div className="btn-row" style={{ margin: '10px 0', flexWrap: 'wrap', alignItems: 'center' }}>
        {[['all', 'All'], ['in', 'Completed'], ['out', 'Incomplete']].map(([k, label]) => (
          <button key={k} className={'btn' + (view === k ? ' primary' : '')} onClick={() => setView(k)}>{label}</button>
        ))}
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search handle" style={{ maxWidth: 220 }} />
      </div>
      <div className="table-wrap">
        <table className="admin">
          <thead><tr><th>Instagram</th>{[...REQUIRED, ...BONUS].map(([k, label]) => <th key={k} title={label}>{LABELS[k]}</th>)}<th>Status</th><th></th></tr></thead>
          <tbody>
            {shown.map((e) => (
              <tr key={e.id}>
                <td>{boughtOn(e) ? <span>{e.handle} <span className="hint">buyer</span></span> : <a href={`https://instagram.com/${e.handle}`} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>@{e.handle}</a>}</td>
                {[...REQUIRED, ...BONUS].map(([k, label]) => (
                  <td key={k} style={{ whiteSpace: 'nowrap' }}>
                    <label><input type="checkbox" aria-label={`${e.handle}: ${label}`} checked={!!e[k]} disabled={busy} style={{ width: 18, height: 18 }}
                      onChange={(ev) => call({ action: 'set', id: e.id, field: k, date: ev.target.checked ? date : null })} />
                    {e[k] ? <span className="hint"> {short(e[k])}</span> : null}</label>
                  </td>
                ))}
                <td>{missing(e).length ? <span>Missing {missing(e).join(', ')}</span> : <b>In ({ticketsOn(e, LAST_DRAW)} {ticketsOn(e, LAST_DRAW) === 1 ? 'entry' : 'entries'})</b>}</td>
                <td><button className="btn" disabled={busy} onClick={() => { if (window.confirm(`Remove @${e.handle}?`)) call({ action: 'remove', id: e.id }); }}>Remove</button></td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={8} className="hint">No candidates yet.</td></tr>}
          </tbody>
        </table>
      </div>

      <h3 style={{ fontSize: 14, margin: '22px 0 6px' }}>Winners waiting to answer <span className="hint" style={{ fontWeight: 400 }}>live, refreshes every 30 seconds</span></h3>
      <p className="hint" style={{ margin: '0 0 6px' }}>
        {!o.feed ? 'Instagram has not been read yet.' : o.feed.ok ? `Instagram last read ${new Date(o.feed.at).toLocaleTimeString('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', minute: '2-digit' })}, ${o.feed.threads} conversations.` : `Instagram is NOT being read right now (${o.feed.error}). Replies will not show here until it is fixed; check the thread by hand.`}
        {' '}This reads the reply and shows whether the right number is in it. You still press the button.
      </p>
      {!(o.answers || []).length ? <p className="hint">Nobody is waiting.</p> : (
        <div className="table-wrap"><table className="admin">
          <thead><tr><th>Winner</th><th>Question</th><th>What they wrote</th><th>Check</th><th>Time left</th><th></th></tr></thead>
          <tbody>{o.answers.map((a) => (
            <tr key={a.id}>
              <td>@{a.handle}<div className="hint">{short(a.day)}</div></td>
              <td>{a.question} = {a.answer}</td>
              <td>{a.replies.length ? a.replies.map((r, i) => <div key={i}>{r.text}</div>) : <span className="hint">nothing yet</span>}</td>
              <td>{a.replied ? <>{a.answered ? 'Right answer' : 'Answer not found'}<div className="hint">{a.ontario ? 'Ontario said' : 'Ontario not said'} · {a.adult ? '18+ said' : '18+ not said'}</div></> : 'No reply yet'}</td>
              <td style={{ color: a.hours_left < 0 ? '#b00020' : undefined }}>{a.hours_left < 0 ? `${Math.abs(a.hours_left)}h over` : `${a.hours_left}h`}</td>
              <td style={{ whiteSpace: 'nowrap' }}><span className="btn-row">
                <button className="btn primary" disabled={busy} onClick={() => call({ action: 'resolve', id: a.id, outcome: 'winner' })}>Answered: winner</button>
              </span></td>
            </tr>))}</tbody>
        </table></div>
      )}

      <h3 style={{ fontSize: 14, margin: '22px 0 6px' }}>Daily draws</h3>
      <div className="table-wrap">
        <table className="admin">
          <thead><tr><th>Day</th><th>In the draw</th><th>Drawn</th><th>Skill question</th><th></th></tr></thead>
          <tbody>
            {DRAW_DATES.map((day) => {
              const rows = o.draws.filter((d) => d.draw_date === day);
              const live = rows.find((d) => d.status !== 'forfeited');
              const taken = new Set(o.draws.map((d) => d.entrant_id));
              const pool = all.filter((e) => !taken.has(e.id) && qualified(e, day));
              return (
                <tr key={day}>
                  <td>{short(day)}</td>
                  <td>{live ? `${live.pot} entries` : `${pool.length} people, ${pool.reduce((n, e) => n + ticketsOn(e, day), 0)} entries`}</td>
                  <td>{rows.map((d) => <div key={d.id}>{d.handle} · {d.status === 'selected' ? 'waiting for answer' : d.status}</div>)}</td>
                  <td>{live && live.status === 'selected' ? `${live.question} (answer ${live.answer})` : ''}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {!live && day < o.today && <button className="btn primary" disabled={busy || !pool.length} onClick={() => { if (window.confirm(`Draw the ${short(day)} winner now? Make sure every candidate is ticked off first.`)) call({ action: 'draw', day }); }}>Draw</button>}
                    {!live && day >= o.today && <span className="hint">Opens the next day</span>}
                    {live && live.status === 'selected' && (
                      <span className="btn-row">
                        <button className="btn primary" disabled={busy} onClick={() => call({ action: 'resolve', id: live.id, outcome: 'winner' })}>Answered: winner</button>
                        <button className="btn" disabled={busy} onClick={() => { if (window.confirm('Forfeit this name so you can redraw?')) call({ action: 'resolve', id: live.id, outcome: 'forfeited' }); }}>Forfeit</button>
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
