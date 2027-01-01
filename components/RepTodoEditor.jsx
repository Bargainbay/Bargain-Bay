'use client';
import { useEffect, useState } from 'react';

// ADMIN ONLY: every open task on one rep's list (including later ones their screen does not show yet), editable.
const blank = { name: '', phone: '', email: '', title: '', dueOn: '' };
export const TASKS_CHANGED = 'bb-tasks-changed';

export default function RepTodoEditor({ rep, reps }) {
  const [tasks, setTasks] = useState(null);
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = () => fetch(`/api/admin/crm?view=rep-tasks&as=${encodeURIComponent(rep)}`, { cache: 'no-store' })
    .then((r) => r.json()).then((d) => setTasks(d.tasks || [])).catch(() => setErr('Could not load their list.'));
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, [rep]); // eslint-disable-line react-hooks/exhaustive-deps

  async function send(body) {
    setBusy(true); setErr('');
    try {
      const r = await fetch('/api/admin/crm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.error || 'Could not save.'); return false; }
      await load();
      window.dispatchEvent(new Event(TASKS_CHANGED));
      return true;
    } catch { setErr('Could not reach the server.'); return false; } finally { setBusy(false); }
  }
  async function add(e) {
    e.preventDefault();
    if (await send({ action: 'rep-task', rep, ...f })) setF(blank);
  }
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  // Folded, so their screen is what you see first. The site makes inputs full width, hence the explicit widths.
  return (
    <details className="panel">
      <summary style={{ cursor: 'pointer', fontSize: 16, fontWeight: 700 }}>Edit their to-do list{tasks ? ` (${tasks.length} open)` : ''}</summary>
      <form onSubmit={add} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        <input value={f.title} onChange={set('title')} placeholder="What to do" aria-label="What to do" required style={{ flex: '2 1 220px', width: 'auto' }} />
        <input value={f.name} onChange={set('name')} placeholder="Who (name)" aria-label="Customer name" style={{ flex: '1 1 140px', width: 'auto' }} />
        <input value={f.phone} onChange={set('phone')} placeholder="Phone" aria-label="Phone" type="tel" style={{ flex: '1 1 140px', width: 'auto' }} />
        <input value={f.email} onChange={set('email')} placeholder="or email" aria-label="Email" type="email" style={{ flex: '1 1 140px', width: 'auto' }} />
        <input value={f.dueOn} onChange={set('dueOn')} aria-label="Due date (blank is today)" type="date" style={{ width: 150 }} />
        <button className="btn" disabled={busy}>Add</button>
      </form>
      {err && <p role="alert" style={{ color: '#b3261e', fontSize: 13.5 }}>{err}</p>}
      {tasks && tasks.length === 0 && <p className="hint">Nothing on their list.</p>}
      <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', maxHeight: 420, overflowY: 'auto' }}>
        {(tasks || []).map((t) => (
          <li key={t.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '7px 0', borderTop: '1px solid var(--line, #eee)', fontSize: 14 }}>
            <span style={{ flex: '1 1 260px' }}>
              <a href={`/admin/customers/${t.customer_id}`} style={{ fontWeight: 700, color: 'var(--charcoal)' }}>{t.customer_name || t.customer_email || `#${t.customer_id}`}</a>
              {' — '}{t.title}
              {t.customer_phone && <span className="hint" style={{ marginLeft: 8 }}>{t.customer_phone}</span>}
            </span>
            <input type="date" value={t.due || ''} disabled={busy} aria-label="Due date" style={{ width: 150 }} onChange={(e) => send({ action: 'move', taskId: t.id, dueOn: e.target.value })} />
            <select value="" disabled={busy} aria-label="Give to someone else" style={{ width: 130 }} onChange={(e) => e.target.value && send({ action: 'move', taskId: t.id, rep: e.target.value })}>
              <option value="">Move to…</option>
              {reps.filter((r) => r !== rep).map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <button type="button" className="btn" disabled={busy} style={{ fontSize: 12 }} onClick={() => send({ action: 'done', taskId: t.id })}>Done</button>
          </li>
        ))}
      </ul>
    </details>
  );
}
