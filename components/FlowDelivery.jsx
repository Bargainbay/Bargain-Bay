'use client';
// The delivery follow-through board (lib/flow-delivery.js). Refreshes every
// minute, so it can be left up on a warehouse screen.
import { useEffect, useState } from 'react';

async function call(action, body = {}) {
  const r = await fetch('/api/admin/flow', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || 'That did not work.');
  return j;
}

const TONE = { late: 'var(--danger)', missed: 'var(--danger)', tight: '#a15c00', 'on time': 'var(--ok)' };

export default function FlowDelivery() {
  const [date, setDate] = useState('');
  const [data, setData] = useState(null);
  const [log, setLog] = useState(null);
  const [room, setRoom] = useState(null);
  const [scores, setScores] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  const load = async (d = date) => {
    try { setData(await call('delivery_board', d ? { date: d } : {})); setErr(''); } catch (e) { setErr(e.message); }
  };
  useEffect(() => {
    load(date);
    const t = setInterval(() => load(date), 60000);
    return () => clearInterval(t);
  }, [date]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(action, body, done) {
    setErr(''); setMsg('');
    try { await call(action, body); setMsg(done); await load(); } catch (e) { setErr(e.message); }
  }
  const show = async (action, body, set) => { try { set(await call(action, body)); setErr(''); } catch (e) { setErr(e.message); } };

  return (
    <div>
      <div className="panel">
        <h1 style={{ marginTop: 0, fontSize: 20 }}>Delivery follow-up</h1>
        <p className="hint" style={{ marginTop: 0 }}>The office handles changes; the crew only drives and installs.</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="date" value={date || data?.day || ''} onChange={(e) => setDate(e.target.value)} />
          <button className="btn" onClick={() => setDate('')}>Today</button>
          <button className="btn" onClick={() => show('delivery_room', { date }, setRoom)}>Room to promise</button>
          <button className="btn" onClick={() => show('delivery_scores', { days: 7 }, setScores)}>Crew scores, 7 days</button>
        </div>
        {data?.doubleTextWarning && <div className="error-box">Turn off &quot;Delivery window text the day before&quot; in the Manager&apos;s automatic jobs: the confirm text here replaces it.</div>}
        {err && <div className="error-box">{err}</div>}
        {msg && <p className="hint">{msg}</p>}
      </div>

      {room && (
        <div className="panel">
          <h2>Room on {room.date}{room.full ? ': FULL' : ''}</h2>
          <p className="hint">{room.stops} stops booked, counting {room.crews} crew{room.crews === 1 ? '' : 's'}.</p>
          {room.windows.map((w) => <div key={w.key}>{w.label}: {w.room ? `room for ${w.room} more` : 'full'} ({w.booked} booked)</div>)}
          <button className="btn-link" onClick={() => setRoom(null)}>Close</button>
        </div>
      )}
      {scores && (
        <div className="panel">
          <h2>Crew scores, last 7 days</h2>
          {scores.crews.length === 0 && <p>No finished stops.</p>}
          {scores.crews.map((c) => <div key={c.crew}><b>{c.crew}</b>: {c.stops} stops · confirmed {c.confirmed}/{c.asked} · on time {c.onTime}/{c.timed} · told when late {c.told}/{c.late}</div>)}
          {scores.late.map((l) => <div key={`${l.day}${l.jobNumber}`} className="hint">{l.day} {l.jobNumber} {l.name}: {l.minutes} min late, {l.why} ({l.crew})</div>)}
          <button className="btn-link" onClick={() => setScores(null)}>Close</button>
        </div>
      )}

      {!!data?.attention.length && (
        <div className="panel">
          <h2>Needs a call for tomorrow ({data.attention.length})</h2>
          {data.attention.map((a) => (
            <div key={a.id} style={{ marginBottom: 6 }}>
              <b>{a.jobNumber}</b> {a.name} {a.phone && <a href={`tel:${a.phone}`}>{a.phone}</a>}: {a.why}{' '}
              <button className="btn-link" onClick={() => act('delivery_confirmed', { jobId: a.id }, 'Marked confirmed.')}>Confirmed by phone</button>
            </div>
          ))}
        </div>
      )}

      {!!data?.apologies.length && (
        <div className="panel">
          <h2>Apologies owed</h2>
          {data.apologies.map((a) => (
            <div key={`${a.jobId}${a.day}`} style={{ marginBottom: 6 }}>
              {a.day}: {a.text}{' '}
              <button className="btn-link" onClick={() => act('delivery_apology_done', a, 'Done.')}>Done</button>
            </div>
          ))}
        </div>
      )}

      {!data && !err && <div className="panel">Loading…</div>}
      {data && (
        <div className="table-wrap">
          <table className="admin">
            <thead><tr><th>Stop</th><th>Window</th><th>Now</th><th>Client</th><th>Crew</th><th /></tr></thead>
            <tbody>
              {data.stops.length === 0 && <tr><td colSpan={6}>No stops on this day.</td></tr>}
              {data.stops.map((s) => (
                <tr key={s.id}>
                  <td><b>{s.jobNumber}</b><br />{s.name}<br /><span className="hint">{s.city}</span></td>
                  <td>{s.window || 'none'}</td>
                  <td><b style={{ color: TONE[s.state] }}>{s.state}</b>{s.eta && <><br />about {s.eta}</>}{s.reason && <><br />{s.reason}</>}</td>
                  <td>{s.confirm}{s.picked && <><br />picked {s.picked}</>}<br />{s.phone ? <a href={`tel:${s.phone}`}>{s.phone}</a> : <b style={{ color: 'var(--danger)' }}>no phone</b>}</td>
                  <td>{s.driver || 'nobody'}</td>
                  <td>
                    <button className="btn-link" onClick={() => show('delivery_log', { jobId: s.id }, setLog)}>Messages</button><br />
                    <button className="btn-link" onClick={() => {
                      const text = window.prompt(`Message the crew about ${s.jobNumber}`);
                      if (text) act('delivery_message_crew', { jobId: s.id, text }, 'Sent to the crew.');
                    }}>Tell the crew</button><br />
                    {s.ours && <button className="btn-link" onClick={() => act('delivery_ask_photo', { jobId: s.id }, 'Photo request sent.')}>Ask for entrance photo</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {log && (
        <div className="panel" style={{ marginTop: 16 }}>
          <h2>Messages on {log.jobNumber}</h2>
          {log.items.map((i, n) => (
            <div key={n} style={{ marginBottom: 6 }}>
              <span className="hint">{new Date(i.at).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span> <b>{i.who}:</b> {i.text}
            </div>
          ))}
          <p className="hint">{log.end}</p>
          <button className="btn-link" onClick={() => setLog(null)}>Close</button>
        </div>
      )}
    </div>
  );
}
