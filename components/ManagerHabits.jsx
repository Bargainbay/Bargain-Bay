'use client';
import { useEffect, useState } from 'react';

const money = (v) => (v == null ? '—' : `$${Math.round(v).toLocaleString('en-CA')}`);
const DOT = { green: '🟢', amber: '🟠', red: '🔴', grey: '⚪' };

function ScoreRow({ line, save, busy }) {
  const [target, setTarget] = useState(line.target ?? '');
  const [owner, setOwner] = useState(line.owner || '');
  const f = (v) => (v == null ? '—' : line.money ? money(v) : v);
  const changed = String(target) !== String(line.target ?? '') || owner !== (line.owner || '');
  return (
    <tr>
      <td>{DOT[line.colour]} {line.label}</td><td>{f(line.value)}</td><td>{f(line.usual)}</td>
      <td><input type="number" value={target} onChange={(e) => setTarget(e.target.value)} style={{ width: 100 }} aria-label={`${line.label} target`} /></td>
      <td><input value={owner} onChange={(e) => setOwner(e.target.value)} style={{ width: 120 }} aria-label={`${line.label} owner`} /></td>
      <td>{changed && <button className="btn" disabled={busy} onClick={() => save({ action: 'score', metric: line.key, target, owner })}>Save</button>}</td>
    </tr>
  );
}

export default function ManagerHabits() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [expect, setExpect] = useState('');

  async function load() {
    try {
      const r = await fetch('/api/admin/manager-elite', { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Could not load.');
      setD(j);
    } catch (e) { setErr(e.message); }
  }
  useEffect(() => { load(); }, []);
  async function post(body) {
    setBusy(true); setErr('');
    try {
      const r = await fetch('/api/admin/manager-elite', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Failed.');
      await load();
      return true;
    } catch (e) { setErr(e.message); return false; }
    finally { setBusy(false); }
  }
  if (!d) return <p className="hint">{err || 'Loading the Manager’s habits…'}</p>;
  const { score, cash, flow, aging, leads, failures, pulse, test, config } = d;
  const bad = (x) => x?.error && <p className="hint" role="alert">{x.error}</p>;

  return (
    <>
      {err && <p role="alert" style={{ color: '#b00020' }}>{err}</p>}
      <h2>Realtime voice (trial)</h2>
      {d.realtime?.error ? bad(d.realtime) : (<>
        <p>{d.realtime.ready ? (d.realtime.on ? 'On: you can interrupt it.' : 'Off: calls use the ordinary voice.') : 'Not set up yet.'} US${d.realtime.spentUsd} of US${d.realtime.capUsd} used (estimate), about {d.realtime.minutesLeft} minutes left. At the cap, calls go back to the ordinary voice.</p>
        {d.realtime.lastError && <p className="hint" role="alert">Last problem: {d.realtime.lastError}</p>}
        <p>{d.realtime.ready
          ? <button className="btn" disabled={busy} onClick={() => post({ action: 'realtime_on', on: !d.realtime.on })}>{d.realtime.on ? 'Turn off' : 'Turn on'}</button>
          : <button className="btn" disabled={busy || !d.realtime.keySet} onClick={() => post({ action: 'realtime_setup' })}>Set it up</button>}</p>
      </>)}

      <h2>Weekly scorecard</h2>
      {bad(score) || (<div className="table-wrap"><table className="admin"><thead><tr><th>Number</th><th>Last 7 days</th><th>Usual week</th><th>Target</th><th>Owner</th><th></th></tr></thead>
        <tbody>{score.lines.map((l) => <ScoreRow key={`${l.key}-${l.target}-${l.owner}`} line={l} save={post} busy={busy} />)}</tbody></table></div>)}

      <h2>Cash, next 13 weeks</h2>
      {bad(cash) || (<>
        <p>Today {money(cash.start)}{cash.balanceOld ? ' (bank figure is old)' : ''}. A usual week: {money(cash.weeklyIn)} in, {money(cash.weeklyOut)} out.</p>
        <p>{cash.firstWeekShortIfSlow ? <b style={{ color: '#b00020' }}>Under {money(cash.floor)} in week {cash.firstWeekShort || cash.firstWeekShortIfSlow}{cash.firstWeekShort ? '' : ' if sales slow'}.</b> : `Stays above ${money(cash.floor)}.`}</p>
        <div className="table-wrap"><table className="admin"><thead><tr><th>Week</th><th>Expected</th><th>If sales slow</th></tr></thead>
          <tbody>{cash.rows.map((r) => <tr key={r.week}><td>{r.week}</td><td>{money(r.expected)}</td><td>{money(r.slow)}</td></tr>)}</tbody></table></div>
        <p className="hint">{cash.how}</p>
      </>)}

      <h2>Unit flow</h2>
      {bad(flow) || (<p>{flow.bottleneck ? <>Bottleneck: <b>{flow.bottleneck.stage}</b>, {flow.bottleneck.units} units. </> : 'The refurb floor has not been read. '}
        {flow.onSale} on sale, {flow.soldLast7Days} sold in 7 days{flow.weeksOfStock ? ` (${flow.weeksOfStock} weeks of stock)` : ''}. {flow.waitingForDelivery?.n} orders waiting for delivery.</p>)}

      <h2>Aging stock</h2>
      {bad(aging) || (<><p>{aging.units} units due a markdown, {money(aging.moneyTied)} at cost. Nothing changes until you approve it.</p>
        <ul>{aging.worst.map((u) => <li key={u.sku}>{u.sku} {u.title}: {u.ageDays} days, {money(u.now)} → <b>{money(u.suggest)}</b></li>)}</ul></>)}

      <h2>Leads waiting</h2>
      {bad(leads) || (leads.list.length ? <ul>{leads.list.slice(0, 10).map((l) => <li key={l.id}>{l.contact_name || l.company}: {l.minutes} minutes</li>)}</ul> : <p>None from the last 24 hours.</p>)}
      {!config.error && <p><label><input type="checkbox" checked={config.leadSpeed} disabled={busy} onChange={(e) => post({ action: 'config', leadSpeed: e.target.checked })} /> Text the rep after 5 minutes and me after 30 (needs “text each person” on)</label></p>}

      <h2>Why it failed</h2>
      {bad(failures) || (failures.waiting.length ? <ul>{failures.waiting.slice(0, 8).map((x) => (
        <li key={`${x.kind}-${x.ref}`}>{x.kind === 'stop' ? 'Stop' : 'Refund'} {x.number} {x.who} {x.day}{x.reason ? `: ${x.reason}` : ''}{' '}
          <button className="btn" disabled={busy} onClick={() => { const cause = prompt('What was the real cause?'); if (cause) post({ action: 'cause', kind: x.kind, ref: x.ref, cause, fix: prompt('What changes so it does not repeat? (optional)') || '' }); }}>Record cause</button></li>
      ))}</ul> : <p>Every recent failure has a cause.</p>)}

      <h2>Customer ratings</h2>
      {bad(pulse) || <p>{pulse.answered} answered of {pulse.asked} asked in 30 days{pulse.average ? `, average ${pulse.average} of 5` : ''}.</p>}
      {!config.error && <p><label><input type="checkbox" checked={config.pulse} disabled={busy} onChange={(e) => post({ action: 'config', pulse: e.target.checked })} /> Text our delivery customers the next day asking for a rating</label></p>}

      <h2>Decision log</h2>
      <p><input value={text} onChange={(e) => setText(e.target.value)} placeholder="What you decided" style={{ width: 320 }} />{' '}
        <input value={expect} onChange={(e) => setExpect(e.target.value)} placeholder="What it should do" style={{ width: 240 }} />{' '}
        <button className="btn" disabled={busy || !text.trim()} onClick={async () => { if (await post({ action: 'decide', decision: text, expect })) { setText(''); setExpect(''); } }}>Log it</button></p>
      {bad(d.decisions) || <ul>{d.decisions.list.map((x) => <li key={x.id}>{x.decision} <span className="hint">check {x.check_on}</span>{' '}
        <button className="btn" disabled={busy} onClick={() => post({ action: 'close_decision', id: x.id, worked: 'yes' })}>Worked</button>{' '}
        <button className="btn" disabled={busy} onClick={() => post({ action: 'close_decision', id: x.id, worked: 'no' })}>Did not</button></li>)}</ul>}

      <h2>This week’s test</h2>
      {bad(test) || (test.running ? <p>{test.running.title}: {test.running.label} {test.running.soFar} so far against {test.running.baseline}, ends {test.running.ends_on}.{' '}
        <button className="btn" disabled={busy} onClick={() => post({ action: 'finish_test', verdict: 'keep' })}>Keep it</button>{' '}
        <button className="btn" disabled={busy} onClick={() => post({ action: 'finish_test', verdict: 'kill' })}>Kill it</button></p>
        : <p>No test running. Tell the Manager what to try.</p>)}
    </>
  );
}
