'use client';
import { useEffect, useState } from 'react';
import ReceptionistNotices from './ReceptionistNotices';

const MODES = [
  ['ai', 'The AI answers every call'],
  ['after_hours', 'A person rings first from 10am to 8pm; the AI takes what is missed and all night calls'],
  ['overflow', 'A person rings first at any hour; the AI takes what is missed'],
  ['off', 'AI off: ring the person (the AI only takes what they miss)']
];

export default function ReceptionistSettings() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ mode: 'ai', backupNumber: '', reps: '', reportTo: '' });
  const [note, setNote] = useState('Loading…');

  const apply = (c) => setForm({ mode: c.mode, backupNumber: c.backupNumber, reps: c.reps.join(', '), reportTo: c.reportTo });
  useEffect(() => {
    fetch('/api/admin/receptionist').then((r) => r.json()).then((d) => {
      if (d.error) return setNote(d.error);
      setData(d); apply(d.config); setNote('');
    }).catch(() => setNote('Could not load.'));
  }, []);

  async function save(e) {
    e.preventDefault();
    setNote('Saving…');
    const r = await fetch('/api/admin/receptionist', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(form) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return setNote(d.error || 'Not saved.');
    apply(d.config);
    setNote(d.config.mode !== form.mode ? 'Saved, but the AI keeps answering: ringing a person first needs a mobile, not the RingCentral main line.' : 'Saved.');
  }

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const w = data?.week;
  return (
    <div className="panel">
      <h1 style={{ marginTop: 0 }}>Phone receptionist</h1>
      {data?.problems?.map((p) => <p key={p} style={{ color: '#b00', fontWeight: 600 }}>{p}</p>)}
      <form onSubmit={save} style={{ display: 'grid', gap: 12, maxWidth: 620 }}>
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 6 }}>
          <legend style={{ fontWeight: 700, padding: 0 }}>Who answers</legend>
          {MODES.map(([k, label]) => (
            <label key={k} style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="radio" name="mode" value={k} checked={form.mode === k} onChange={set('mode')} style={{ width: 'auto', flex: 'none', margin: 0 }} /> <span>{label}</span></label>
          ))}
        </fieldset>
        <label>Backup phone (a person&apos;s mobile; also rings if the AI is down)<input value={form.backupNumber} onChange={set('backupNumber')} inputMode="tel" /></label>
        <label>Reps who take leads in turn (their sign-in emails, commas)<input value={form.reps} onChange={set('reps')} /></label>
        <label>Send the daily and weekly report to<input value={form.reportTo} onChange={set('reportTo')} type="email" /></label>
        <div><button className="btn" type="submit">Save</button> <span role="status">{note}</span></div>
      </form>
      {data && <ReceptionistNotices notices={data.notices} visit={data.visit} />}
      {w && (
        <>
          <h2>Last 7 days</h2>
          <table className="admin"><tbody>
            {[['Calls', w.calls], ['Sales leads', w.leads], ['Delivery requests', w.delivery], ['Service cases', w.cases], ['Visits booked', w.visits], ['Hold requests', w.holds], ['Waiting for a call back', w.waiting], ['Sales to recent callers', w.sales ? `${w.sales} ($${w.salesTotal.toFixed(2)})` : 'none yet']].map(([k, v]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}
          </tbody></table>
          {w.gaps.length > 0 && (<><h3>Questions it could not answer</h3><ul>{w.gaps.map((g, i) => <li key={i}>{g}</li>)}</ul></>)}
        </>
      )}
    </div>
  );
}
