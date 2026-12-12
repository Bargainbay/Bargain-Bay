'use client';
// One-tap crew buttons for a stop on the driver app. Nothing to type.
// <FlowDeliveryCrew jobId={stop.id} />
import { useEffect, useState } from 'react';

async function call(action, body) {
  const r = await fetch('/api/driver/flow', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || 'That did not work. Ring the office.');
  return j;
}

export default function FlowDeliveryCrew({ jobId }) {
  const [info, setInfo] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    call('delivery_crew_info', { jobId }).then((j) => { setInfo(j); setWaiting(!!j.notHomeAt); }).catch(() => {});
  }, [jobId]);

  useEffect(() => {
    if (!waiting) return undefined;
    const check = () => call('delivery_not_home_next', { jobId }).then((j) => {
      if (j.next === 'none') return;
      setNote(j.next === 'wait' ? `${j.message} ${Math.floor(j.secondsLeft / 60)}:${String(j.secondsLeft % 60).padStart(2, '0')} left.` : j.message);
    }).catch(() => {});
    check();
    const t = setInterval(check, 30000);
    return () => clearInterval(t);
  }, [waiting, jobId]);

  async function tap(action, extra, then) {
    setBusy(true); setNote('');
    try {
      const j = await call(action, { jobId, ...extra });
      setNote(j.say ? `Say: "${j.say}"` : j.message || 'Done.');
      then?.(j);
    } catch (e) { setNote(e.message); } finally { setBusy(false); }
  }

  const button = (label, onClick) => <button type="button" className="drv-btn small" disabled={busy} onClick={onClick}>{label}</button>;

  return (
    <div>
      <div className="drv-row" style={{ flexWrap: 'wrap' }}>
        {button('Traffic', () => tap('delivery_crew_reason', { reason: 'traffic' }))}
        {button('Long stop', () => tap('delivery_crew_reason', { reason: 'long_stop' }))}
        {button('Truck problem', () => tap('delivery_crew_reason', { reason: 'truck' }))}
        {button('Client not home', () => tap('delivery_not_home', {}, () => setWaiting(true)))}
        {button('Client upset', () => tap('delivery_client_upset', {}))}
        {info?.office && <a className="drv-btn small" href={`tel:${info.office}`}>Call office</a>}
      </div>
      {note && <div className="drv-clock">{note}</div>}
      {info?.messages?.map((m, i) => <div key={i} className="drv-clock">Office: {m.body}</div>)}
      <div className="hint">Changes go through the office. You drive and install.</div>
    </div>
  );
}
