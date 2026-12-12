'use client';
import { useCallback, useEffect, useState } from 'react';

async function call(action, body = {}) {
  const r = await fetch('/api/admin/flow', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...body }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error(d.error || 'That did not work.');
  return d;
}
const row = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '6px 0' };
const small = { width: 'auto', margin: 0 };
const WHY_NOT = { off: 'No text sent (that message is switched off).', night: 'No text sent (outside 9am to 8pm).', blocked: 'No text sent (they texted STOP).', no_phone: 'No text sent (no phone number).', client_company: 'No text sent (client company customer).', not_here: 'No text sent (not the live site).', sent: 'Client texted.' };

export default function FlowOffice({ admin }) {
  const [tab, setTab] = useState('cases');
  const [note, setNote] = useState('');
  const TABS = [['cases', 'Cases'], ['day', 'Dispatch day'], ['told', 'Did they get told?'], ...(admin ? [['numbers', 'Numbers']] : []), ['switches', 'Switches']];
  return (
    <div className="panel">
      <h1 style={{ marginTop: 0 }}>Cases, day and switches</h1>
      <div style={row}>{TABS.map(([k, l]) => <button key={k} className={tab === k ? 'btn' : 'btn btn-outline'} onClick={() => { setTab(k); setNote(''); }}>{l}</button>)}</div>
      <p role="status" style={{ fontWeight: 600, minHeight: 20 }}>{note}</p>
      {tab === 'cases' && <Cases admin={admin} say={setNote} />}
      {tab === 'day' && <Day say={setNote} />}
      {tab === 'told' && <Told say={setNote} />}
      {tab === 'numbers' && <Numbers say={setNote} />}
      {tab === 'switches' && <Switches admin={admin} say={setNote} />}
    </div>
  );
}

function useLoad(action, body, say) {
  const [data, setData] = useState(null);
  const key = JSON.stringify(body || {});
  const load = useCallback(() => call(action, JSON.parse(key)).then(setData).catch((e) => say(e.message)), [action, key, say]);
  useEffect(() => { load(); }, [load]);
  const act = async (a, b) => {
    try {
      const d = await call(a, b);
      say(d.message || WHY_NOT[d.client] || 'Saved.');
      await load();
      return d;
    } catch (e) { say(e.message); return null; }
  };
  return [data, act, load];
}

function Cases({ admin, say }) {
  const [closed, setClosed] = useState(false);
  const [data, act] = useLoad('office_cases', { closed }, say);
  async function add(e) {
    e.preventDefault();
    const f = e.currentTarget;
    if (await act('office_case_new', Object.fromEntries(new FormData(f)))) f.reset();
  }
  return (
    <>
      <details><summary style={{ fontWeight: 700 }}>New case</summary>
        <form onSubmit={add} style={{ display: 'grid', gap: 8, maxWidth: 480 }}>
          <select name="kind">{Object.entries(data?.kinds || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <textarea name="detail" placeholder="What is the problem?" required />
          <input name="orderNumber" placeholder="Order number (fills the rest)" />
          <input name="name" placeholder="Name" />
          <input name="phone" placeholder="Phone" inputMode="tel" />
          <button className="btn" type="submit">Open case</button>
        </form>
      </details>
      <label style={row}><input type="checkbox" style={small} checked={closed} onChange={(e) => setClosed(e.target.checked)} /> Show closed cases</label>
      {!data && <p>Loading…</p>}
      {data && !data.cases.length && <p>No {closed ? 'closed' : 'open'} cases.</p>}
      {data?.cases.map((c) => <Case key={c.id} c={c} admin={admin} goodwill={data.goodwill} act={act} say={say} />)}
    </>
  );
}

function Case({ c, admin, goodwill, act, say }) {
  const [f, setF] = useState({ ownerEmail: c.owner_email || '', nextDate: c.next_day || '', note: '', part: '', eta: '', ask: '', answer: '', visit: '', skip: '' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const [near, setNear] = useState(null);
  const id = c.id;
  return (
    <details style={{ border: '1px solid #ddd', borderRadius: 8, padding: 10, margin: '8px 0' }}>
      <summary>
        <b>{c.name || c.phone}</b> · {c.kindLabel} · {c.next_day ? `next ${c.next_day}` : 'no date'} · {c.owner_email || 'NO OWNER'}
        {c.overdue && <b style={{ color: '#b00' }}> OVERDUE</b>}{c.angry && <b style={{ color: '#b00' }}> ANGRY</b>}{c.repeat && <b> · repeat ({c.earlier} earlier)</b>}
        {c.status === 'resolved' && <b> · waiting for client&apos;s yes</b>}{c.decision_ask && !c.decision && <b> · needs a yes/no</b>}
        <div style={{ fontSize: 13 }}>{c.detail}</div>
      </summary>
      <p style={{ fontSize: 13 }}>{c.phone} {c.order_number} {c.warranty ? `· ${c.warranty}` : ''} {c.goodwill ? `· goodwill: ${c.goodwill}` : ''} {c.part ? `· part ${c.part} due ${c.eta_day}` : ''}</p>
      {c.status !== 'closed' && <>
        <div style={row}>
          <input style={small} type="email" value={f.ownerEmail} onChange={set('ownerEmail')} placeholder="Owner's sign-in email" />
          <input style={small} type="date" value={f.nextDate} onChange={set('nextDate')} />
          <input style={small} value={f.note} onChange={set('note')} placeholder="Note" />
          <button className="btn" onClick={() => act('office_case_update', { id, ...f })}>Save</button>
        </div>
        {c.checklist.length > 0 && <fieldset><legend>Basic checks</legend>
          {c.checklist.map((q) => <label key={q} style={row}><input type="checkbox" style={small} checked={!!c.checks?.[q]} onChange={(e) => act('office_case_checks', { id, checks: { ...c.checks, [q]: e.target.checked } })} /> {q}</label>)}
        </fieldset>}
        <div style={row}>
          <button className="btn btn-outline" onClick={() => act('office_case_photos', { id })}>Text for photos</button>
          <button className="btn btn-outline" onClick={async () => { const town = String(c.address || '').split(',')[1]; if (!town) return say('No town on this address.'); try { setNear((await call('office_days_near', { city: town })).days); } catch (e) { say(e.message); } return null; }}>Days a truck is near</button>
          {near && <span>{near.length ? near.map((d) => `${d.day} (${d.stops})`).join(', ') : 'None in the next week'}</span>}
        </div>
        <div style={row}>
          <input style={small} type="date" value={f.visit} onChange={set('visit')} />
          <input style={small} value={f.skip} onChange={set('skip')} placeholder="Reason if skipping checks" />
          <button className="btn btn-outline" onClick={() => act('office_case_visit', { id, date: f.visit, skipReason: f.skip })}>Book visit</button>
        </div>
        <div style={row}>
          <input style={small} value={f.part} onChange={set('part')} placeholder="Part" />
          <input style={small} type="date" value={f.eta} onChange={set('eta')} />
          <button className="btn btn-outline" onClick={() => act('office_case_part', { id, part: f.part, eta: f.eta })}>Part ordered</button>
        </div>
        <div style={row}>
          <input style={small} value={f.ask} onChange={set('ask')} placeholder={c.decision_ask || 'Yes/no question for the owner'} />
          <button className="btn btn-outline" onClick={() => act('office_case_ask', { id, ask: f.ask || c.decision_ask })}>Ask owner</button>
          {c.decision && <b>Answer: {c.decision.toUpperCase()} {c.decision_note}</b>}
        </div>
        {admin && c.decision_ask && !c.decision && <div style={row}>
          <b>{c.decision_ask}</b>
          <input style={small} value={f.answer} onChange={set('answer')} placeholder="Words for the client (optional)" />
          <button className="btn" onClick={() => act('office_case_decide', { id, answer: 'yes', note: f.answer })}>Yes</button>
          <button className="btn btn-outline" onClick={() => act('office_case_decide', { id, answer: 'no', note: f.answer })}>No</button>
        </div>}
        <div style={row}>
          <select style={small} value="" onChange={(e) => e.target.value && act('office_case_goodwill', { id, item: e.target.value })}>
            <option value="">Give pre-approved goodwill…</option>{goodwill.map((g) => <option key={g}>{g}</option>)}
          </select>
          {c.status === 'open' && <button className="btn" onClick={() => act('office_case_resolve', { id })}>Fixed: ask the client</button>}
          {c.status === 'resolved' && <>
            <button className="btn" onClick={() => act('office_case_close', { id, answer: 'yes' })}>Client says yes, close</button>
            <button className="btn btn-outline" onClick={() => act('office_case_close', { id, answer: 'no' })}>Client says no</button>
          </>}
          {admin && <button className="btn btn-outline" onClick={() => { const reason = window.prompt('Close without the client’s yes. Why?'); if (reason) act('office_case_close', { id, reason }); }}>Close anyway</button>}
        </div>
      </>}
      <ul style={{ fontSize: 12 }}>{c.events.map((e, i) => <li key={i}>{new Date(e.at).toLocaleString('en-CA', { timeZone: 'America/Toronto', dateStyle: 'short', timeStyle: 'short' })} {e.by_name}: {e.note}</li>)}</ul>
    </details>
  );
}

function Day({ say }) {
  const [day, setDay] = useState('');
  const [data, act] = useLoad('office_day', { day }, say);
  const [move, setMove] = useState({ jobId: '', driverId: '', toDay: '', reason: '' });
  const set = (k) => (e) => setMove({ ...move, [k]: e.target.value });
  if (!data) return <p>Loading…</p>;
  const { view: v, close } = data;
  const name = (id) => v.drivers.find((d) => d.id === Number(id))?.name || id;
  return (
    <>
      <h2>Today: close-out</h2>
      <ul>{close.items.map((i) => <li key={i.key}>{i.ok ? '✅' : '❌'} {i.label}{!i.ok && <ul>{i.details.slice(0, 12).map((d, n) => <li key={n}>{d}</li>)}</ul>}</li>)}</ul>
      <pre style={{ whiteSpace: 'pre-wrap', background: '#f6f6f6', padding: 10 }}>{close.five.join('\n')}</pre>
      <div style={row}>
        <button className="btn" onClick={() => { const bad = close.items.some((i) => !i.ok); const reason = bad ? window.prompt('Not everything is ticked. Why close the day anyway?') : ''; if (!bad || reason) act('office_close_day', { reason }); }}>Close the day</button>
        {close.closed && <span>Closed by {close.closed.closed_by}{close.closed.reason ? `: ${close.closed.reason}` : ''}</span>}
      </div>

      <h2>Day ahead</h2>
      <input style={small} type="date" value={day || v.day} onChange={(e) => setDay(e.target.value)} />
      {v.warnings.map((w) => <p key={w} style={{ color: '#b00' }}>{w}</p>)}
      <h3>Not ready ({v.notReady.length + v.unbooked.length})</h3>
      {!v.notReady.length && !v.unbooked.length && <p>Every stop is ready.</p>}
      <ul>
        {v.notReady.map((s) => <li key={s.id}><b>{s.job_number}</b> {s.customer_name} {s.city}: {s.missing.join(', ')}</li>)}
        {v.unbooked.map((o) => <li key={o.order_number}><b>{o.order_number}</b> {o.name}: promised this day, not on the board</li>)}
      </ul>
      <p><a href="/admin/dispatch">Fix these on the board</a></p>
      <p>Crews: {v.load.map((l) => `${l.name} ${l.stops}`).join(' · ') || 'none yet'}</p>
      {v.combine.length > 0 && <p>Pickups with no day that are on this route: {v.combine.map((j) => `${j.job_number} (${j.town})`).join(', ')}</p>}
      {v.changes.length > 0 && <><h3>Changed after the 6pm lock</h3><ul>{v.changes.map((c) => <li key={c.id}>{c.change}: {c.reason
        ? `${c.reason} (${c.reason_by})` : <button className="btn btn-outline" onClick={() => { const reason = window.prompt('Why was it changed?'); if (reason) act('office_change_reason', { id: c.id, reason }); }}>Give reason</button>}</li>)}</ul></>}

      <h3>Move a stop or a whole run (the client is texted)</h3>
      <div style={row}>
        <select style={small} value={move.jobId} onChange={(e) => setMove({ ...move, jobId: e.target.value, driverId: '' })}>
          <option value="">One stop…</option>{v.stops.filter((s) => !['done', 'failed'].includes(s.status)).map((s) => <option key={s.id} value={s.id}>{s.job_number} {s.customer_name}</option>)}
        </select>
        <select style={small} value={move.driverId} onChange={(e) => setMove({ ...move, driverId: e.target.value, jobId: '' })}>
          <option value="">…or a crew&apos;s whole day</option>{v.load.map((l) => <option key={l.driverId} value={l.driverId}>{l.name} ({l.stops})</option>)}
        </select>
        <input style={small} type="date" value={move.toDay} onChange={set('toDay')} />
        <input style={small} value={move.reason} onChange={set('reason')} placeholder="Reason" />
        <button className="btn" onClick={() => act('office_move', { ...move, fromDay: v.day })}>Move</button>
      </div>

      <h3>Backup plan for {v.day}</h3>
      {v.load.map((l) => <div key={l.driverId} style={row}>
        <span>If {l.name} is out:</span>
        <select style={small} value={v.backups[l.driverId] || ''} onChange={(e) => act('office_backup', { day: v.day, driverId: l.driverId, backupId: e.target.value })}>
          <option value="">nobody named</option>{v.drivers.filter((d) => d.id !== l.driverId).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        {v.backups[l.driverId] && <button className="btn btn-outline" onClick={() => window.confirm(`Give ${l.name}'s stops to ${name(v.backups[l.driverId])}?`) && act('office_use_backup', { day: v.day, driverId: l.driverId })}>They are out, hand over</button>}
      </div>)}
    </>
  );
}

function Told({ say }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState(null);
  async function find(e) {
    e.preventDefault();
    try { setRes(await call('office_told', { q })); say(''); } catch (err) { say(err.message); }
  }
  return (
    <>
      <form onSubmit={find} style={row}><input style={small} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Phone or order number" /><button className="btn">Look up</button></form>
      {res && !res.phone && <p>No phone number found for that.</p>}
      {res?.phone && !res.messages.length && <p>Nothing on record for {res.phone}.</p>}
      <ul>{res?.messages.map((m, i) => <li key={i}><b>{new Date(m.at).toLocaleString('en-CA', { timeZone: 'America/Toronto', dateStyle: 'medium', timeStyle: 'short' })}</b> {m.who}{m.status && m.status !== 'sent' ? ` (${m.status})` : ''}: {m.body}</li>)}</ul>
    </>
  );
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const TARGETS = { callbackMinutes: 'Call a lead within (minutes)', leadsWaiting: 'Leads allowed uncontacted', onTimePct: 'On time %', timesPct: 'Stops with times %', overdueCases: 'Overdue cases allowed' };

function Numbers({ say }) {
  const [days, setDays] = useState(7);
  const [n, act] = useLoad('office_numbers', { days }, say);
  if (!n) return <p>Loading…</p>;
  const c = n.config;
  function save(e) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget));
    act('office_config', { goodwill: f.goodwill, farDays: f.farDays, noticeHours: f.noticeHours, missedLeadCost: f.missedLeadCost, lateStopCost: f.lateStopCost,
      duty: Object.fromEntries(DAYS.map((d) => [d, f[`duty_${d}`]])), targets: Object.fromEntries(Object.keys(TARGETS).map((k) => [k, f[k]])) });
  }
  const list = (title, lines) => <><h3>{title}</h3>{lines.length ? <ul>{lines.map((l) => <li key={l}>{l}</li>)}</ul> : <p>Nothing yet.</p>}</>;
  return (
    <>
      <div style={row}>{[7, 30].map((d) => <button key={d} className={days === d ? 'btn' : 'btn btn-outline'} onClick={() => setDays(d)}>{d} days</button>)}</div>
      <h3>Callback speed and sales</h3>
      <table className="admin"><thead><tr><th>Rep</th><th>Middle minutes</th><th>Not contacted</th><th>Sales</th><th>Revenue</th></tr></thead>
        <tbody>{n.reps.map((r) => <tr key={r.email}><td>{r.name}</td><td>{r.minutes ?? '–'}</td><td>{r.leads - r.touched} of {r.leads}</td><td>{r.sales}</td><td>${r.revenue.toFixed(2)}</td></tr>)}</tbody></table>
      <h3>Crews</h3>
      <table className="admin"><thead><tr><th>Crew</th><th>Stops</th><th>On time</th><th>With times</th><th>Stops an hour</th></tr></thead>
        <tbody>{n.crews.map((r) => <tr key={r.id}><td>{r.name}</td><td>{r.stops}</td><td>{r.onTimePct == null ? '–' : `${r.onTimePct}%`}</td><td>{r.timesPct == null ? '–' : `${r.timesPct}%`}</td><td>{r.perHour ?? '–'}</td></tr>)}</tbody></table>
      <p><b>Cost of missed and late contact:</b> {n.cost.set ? `$${n.cost.dollars.toFixed(2)} (${n.cost.missedLeads} missed leads, ${n.cost.lateStops} late stops, your figures)` : `${n.cost.missedLeads} missed leads, ${n.cost.lateStops} late stops. Enter a dollar figure below to price them.`}</p>
      <h3>Standards</h3>
      <ul>{n.standards.map((s) => <li key={s.key}>{s.text} {s.people.filter((p) => p.ok !== null).map((p) => `${p.name}: ${p.value} ${p.unit || s.unit} ${p.ok ? '✅' : '❌'}`).join(' · ')}</li>)}</ul>
      <h3>Warnings (two weeks missed in a row; you decide)</h3>
      {!n.warnings.length && <p>None.</p>}
      <ul>{n.warnings.map((w) => <li key={w.id}>{w.week} {w.who}: {w.detail} {w.decision ? <b>{w.decision}</b> : <>
        <button className="btn btn-outline" onClick={() => act('office_warning', { id: w.id, decision: 'keep' })}>Keep on record</button>{' '}
        <button className="btn btn-outline" onClick={() => act('office_warning', { id: w.id, decision: 'dismiss' })}>Dismiss</button></>}</li>)}</ul>
      {list('Top complaint causes, last 30 days', n.complaints.causes)}
      {list('Faults by model', n.complaints.models)}
      {list('Cases by consignment supplier', n.complaints.suppliers)}
      {list('Automatic messages clients replied badly to, last 30 days', n.badReplies)}
      <h3>Trial of a new rule (week before against week since)</h3>
      <ul>{n.trials.map((t, i) => <li key={i}>{t.name} (from {t.start}) · {t.label}: {t.before ?? '–'} before, {t.after ?? '–'} since</li>)}</ul>
      <form style={row} onSubmit={(e) => { e.preventDefault(); act('office_trial', Object.fromEntries(new FormData(e.currentTarget))); e.currentTarget.reset(); }}>
        <input style={small} name="name" placeholder="The new rule" required />
        <select style={small} name="metric">{Object.entries(n.metrics).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <button className="btn btn-outline">Start trial</button>
        <span>Ask of every new rule: does the client hear from us sooner?</span>
      </form>
      <details><summary style={{ fontWeight: 700 }}>Settings</summary>
        <form onSubmit={save} style={{ display: 'grid', gap: 10, maxWidth: 520 }}>
          {DAYS.map((d) => <label key={d}>On duty {d} (email)<input name={`duty_${d}`} type="email" defaultValue={c.duty[d] || ''} /></label>)}
          {Object.entries(TARGETS).map(([k, l]) => <label key={k}>{l}<input name={k} type="number" min="0" defaultValue={c.targets[k]} /></label>)}
          <label>Same-day notice (hours)<input name="noticeHours" type="number" min="0" defaultValue={c.noticeHours} /></label>
          <label>Far towns and their day, one per line (Oshawa: Tue)<textarea name="farDays" defaultValue={Object.entries(c.farDays).map(([k, v]) => `${k}: ${v}`).join('\n')} /></label>
          <label>Goodwill anyone may give, one per line<textarea name="goodwill" defaultValue={c.goodwill.join('\n')} /></label>
          <label>Dollars lost per missed lead<input name="missedLeadCost" type="number" min="0" defaultValue={c.missedLeadCost} /></label>
          <label>Dollars lost per late stop<input name="lateStopCost" type="number" min="0" defaultValue={c.lateStopCost} /></label>
          <button className="btn">Save settings</button>
        </form>
      </details>
    </>
  );
}

const WHO = { customer: 'Messages customers', staff: 'Messages staff', office: 'Office and owner', owner: 'Office and owner' };

function Switches({ admin, say }) {
  const [data, act] = useLoad('office_switches', {}, say);
  if (!data) return <p>Loading…</p>;
  const groups = [...new Set(data.switches.map((s) => s.group))];
  return (
    <>
      {admin && <button className="btn" style={{ background: '#b00' }} onClick={() => window.confirm('Turn OFF every automatic message to customers?') && act('office_stop_all')}>Stop all customer messages</button>}
      <p>{data.switches.filter((s) => s.audience === 'customer' && s.on).length} customer messages are on. {!admin && 'Only the owner can change these.'}</p>
      {data.missing.length > 0 && <p style={{ color: '#b00' }}>Could not load: {data.missing.join(', ')}</p>}
      {groups.map((g) => <details key={g} open={!g.startsWith('Manager')}><summary style={{ fontWeight: 700, margin: '10px 0' }}>{g} ({data.switches.filter((s) => s.group === g && s.on).length} on)</summary>
        {data.switches.filter((s) => s.group === g).map((s) => <label key={s.key} style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '6px 0' }}>
          <input type="checkbox" style={{ width: 'auto', flex: 'none', margin: 0 }} checked={s.on} disabled={!admin} onChange={(e) => act('office_switch_set', { key: s.key, on: e.target.checked })} />
          <span>{s.label} <small>({WHO[s.audience] || s.audience})</small></span>
        </label>)}
      </details>)}
    </>
  );
}
