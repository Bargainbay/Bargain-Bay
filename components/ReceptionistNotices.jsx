'use client';
import { useState } from 'react';

const blank = { text: '', from: '', to: '' };
const toLines = (answers = []) => answers.map((a) => `${a.question} | ${a.answer}`).join('\n');

export default function ReceptionistNotices({ notices, visit }) {
  const [rows, setRows] = useState([...(notices?.notices || []), blank, blank].slice(0, Math.max(3, (notices?.notices || []).length + 1)));
  const [delay, setDelay] = useState({ date: notices?.delay?.date || '', message: notices?.delay?.message || '' });
  const [answers, setAnswers] = useState(toLines(notices?.answers));
  const [place, setPlace] = useState({ door: visit?.door || '', parking: visit?.parking || '' });
  const [note, setNote] = useState('');
  const setRow = (i, k) => (e) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: e.target.value } : r)));

  async function save(e) {
    e.preventDefault();
    setNote('Saving…');
    const list = answers.split('\n').map((l) => { const [q, ...a] = l.split('|'); return { question: (q || '').trim(), answer: a.join('|').trim() }; }).filter((a) => a.question && a.answer);
    const r = await fetch('/api/admin/receptionist', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ notices: { notices: rows.filter((x) => x.text && x.from), delay: delay.date && delay.message ? { ...delay, driverId: notices?.delay?.driverId } : null, answers: list }, visit: place }) });
    const d = await r.json().catch(() => ({}));
    setNote(r.ok ? 'Saved.' : d.error || 'Not saved.');
  }

  return (
    <form onSubmit={save} style={{ display: 'grid', gap: 12, maxWidth: 620, marginTop: 24 }}>
      <h2 style={{ margin: 0 }}>What to tell callers</h2>
      {rows.map((r, i) => (
        <div key={i} style={{ display: 'grid', gap: 4 }}>
          <label>Announcement (holiday, early closing, storm)<input value={r.text} onChange={setRow(i, 'text')} /></label>
          <div style={{ display: 'flex', gap: 8 }}>
            <label>From<input type="date" value={r.from} onChange={setRow(i, 'from')} /></label>
            <label>To<input type="date" value={r.to || ''} onChange={setRow(i, 'to')} /></label>
          </div>
        </div>
      ))}
      <label>Delivery delay day<input type="date" value={delay.date} onChange={(e) => setDelay({ ...delay, date: e.target.value })} /></label>
      <label>Delay message (texted to that day&apos;s delivery customers, exactly as typed)<input value={delay.message} onChange={(e) => setDelay({ ...delay, message: e.target.value })} /></label>
      <label>Approved answers, one per line: question | answer<textarea rows={4} value={answers} onChange={(e) => setAnswers(e.target.value)} /></label>
      <label>Which door visitors use<input value={place.door} onChange={(e) => setPlace({ ...place, door: e.target.value })} /></label>
      <label>Where to park<input value={place.parking} onChange={(e) => setPlace({ ...place, parking: e.target.value })} /></label>
      <div><button className="btn" type="submit">Save</button> <span role="status">{note}</span></div>
    </form>
  );
}
