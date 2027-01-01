'use client';
// The work board as a little operating system: a dock of apps, one command bar,
// and everything done in place. Figures come from the server; goals and to-dos
// are saved to the shop's settings; "Done" on a follow-up closes the real one.
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import ChaseTiles from './ChaseTiles';
import WorkTarget from './WorkTarget';

const whole = (n) => '$' + Math.round(n).toLocaleString('en-CA');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const uid = () => Math.random().toString(36).slice(2, 10);

const APPS = [['today', 'Today', '☀'], ['chase', 'Chase', '☎'], ['followups', 'Follow-ups', '⏰'], ['goals', 'Goals', '◎'], ['numbers', 'Numbers', '▥']];
const LINKS = [['Invoices', '/admin/invoices', '▤'], ['Quotes', '/admin/quotes', '✎'], ['Orders', '/admin/orders', '▣'], ['Deliver', '/admin/dispatch', '➜'], ['CRM', '/admin/crm', '☺']];

export default function WorkOS({ board: b, plan: saved, day, date, greeting }) {
  const router = useRouter();
  const [app, setApp] = useState('today');
  const [plan, setPlan] = useState(saved);
  const [closed, setClosed] = useState([]);
  const [cmd, setCmd] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const s = b.sales;
  const pct = s && s.needToday != null ? (s.needToday > 0 ? Math.min(100, Math.round((s.todaySales / s.needToday) * 100)) : 100) : null;
  const top = s ? Math.max(1, ...s.series) : 1;
  const tasks = b.tasks.filter((t) => !closed.includes(t.id));

  async function post(url, body) {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) { setMsg(data?.error || 'Could not save. Try again.'); return null; }
    return data || {};
  }

  // One save at a time: the screen only changes once the server has it.
  async function savePlan(next) {
    if (busy) return false;
    setBusy(true);
    const data = await post('/api/admin/command', { plan: next });
    setBusy(false);
    if (!data) return false;
    setPlan(data.plan);
    setMsg('Saved.');
    return true;
  }

  async function finish(t) {
    if (!(await post('/api/admin/crm', { action: 'done', taskId: t.id }))) return;
    setClosed((c) => [...c, t.id]);
    setMsg(`Done: ${t.title}`);
    router.refresh();
  }

  async function run(e) {
    e.preventDefault();
    const raw = cmd.trim();
    if (!raw) return;
    const [verb, ...rest] = raw.split(/\s+/);
    const arg = rest.join(' ');
    const hit = APPS.find(([k, label]) => [k, label.toLowerCase()].includes(raw.toLowerCase()));
    if (hit) { setApp(hit[0]); setCmd(''); return; }
    if (verb.toLowerCase() === 'goal' && arg) {
      if (await savePlan({ ...plan, goals: [...plan.goals, { id: uid(), title: arg, steps: [] }] })) { setApp('goals'); setCmd(''); }
      return;
    }
    if (verb.toLowerCase() === 'todo' && arg) {
      if (await savePlan({ ...plan, todos: [...plan.todos, { id: uid(), text: arg, done: false }] })) setCmd('');
      return;
    }
    // Anything else is a search over customers, orders, invoices and quotes.
    router.push(`/admin/search?q=${encodeURIComponent(verb.toLowerCase() === 'find' && arg ? arg : raw)}`);
  }

  const goal = (gid, change) => savePlan({ ...plan, goals: plan.goals.map((g) => (g.id === gid ? change(g) : g)) });

  const hero = (
    <section className="wb-hero">
      <svg className="wb-peak" viewBox="0 0 600 200" preserveAspectRatio="none" aria-hidden="true">
        <path className="rock" d="M0 200 L170 112 L252 46 L284 58 L312 40 L348 52 L436 118 L600 200 Z" />
        <path className="lava" d="M268 52 C262 92 232 104 238 134 C242 158 196 172 178 200" />
        <path className="lava thin" d="M312 42 C306 80 336 96 326 128 C318 156 356 170 372 200" />
        <path className="lava thin" d="M340 52 C362 84 398 100 404 124 C412 152 462 168 500 200" />
      </svg>
      <div className="wb-side">
        <button type="button" onClick={() => setApp('numbers')}><span>This month</span><strong>{s ? whole(s.mtd) : '—'}</strong><span>{b.target ? `of ${whole(b.target)}` : 'Set a target in Numbers'}</span></button>
        <button type="button" onClick={() => setApp('numbers')}><span>Still to sell</span><strong>{s && b.target ? whole(Math.max(0, b.target - s.mtd)) : '—'}</strong><span>{s ? `${plural(s.left, 'day')} left` : ''}</span></button>
      </div>
      <div className={`wb-ring${pct >= 100 ? ' win' : ''}`} role="img" aria-label={pct == null ? 'No target set' : `${pct}% of today's target`}>
        <svg viewBox="0 0 200 200">
          <circle cx="100" cy="100" r="86" className="track" />
          {pct > 0 && <circle cx="100" cy="100" r="86" className="fill" style={{ strokeDasharray: `${(pct / 100) * 540.4} 541` }} />}
          <circle cx="100" cy="100" r="70" className="inner" />
        </svg>
        <div>
          <strong>{pct != null ? `${pct}%` : s ? whole(s.todaySales) : '—'}</strong>
          <span>{pct != null ? `${whole(s.todaySales)} sold today` : 'sold today'}</span>
          {pct != null && <em>{pct >= 100 ? 'Target hit' : `goal ${whole(s.needToday)}`}</em>}
        </div>
      </div>
      <div className="wb-side">
        <button type="button" onClick={() => setApp('chase')}><span>Owed to you</span><strong className="hot">{b.owing ? whole(b.owing.total) : '—'}</strong><span>{b.owing ? plural(b.owing.count, 'unpaid invoice') : 'not read'}</span></button>
        <button type="button" onClick={() => setApp('chase')}><span>Open quotes</span><strong>{b.quoted ? whole(b.quoted.total) : '—'}</strong><span>{b.quoted ? plural(b.quoted.count, 'quote') : 'not read'}</span></button>
      </div>
    </section>
  );

  const todos = (
    <section className="wb-card">
      <h2>My list <span>{plan.todos.filter((t) => t.done).length} of {plan.todos.length} done</span></h2>
      {plan.todos.length === 0 && <p className="wb-empty">Type “todo call the builder” in the bar above.</p>}
      {plan.todos.map((t) => (
        <div className={`wb-row${t.done ? ' done' : ''}`} key={t.id}>
          <button type="button" className={`wb-check${t.done ? ' on' : ''}`} aria-pressed={t.done} aria-label={t.text} disabled={busy}
            onClick={() => savePlan({ ...plan, todos: plan.todos.map((x) => (x.id === t.id ? { ...x, done: !x.done } : x)) })}>{t.done ? '✓' : ''}</button>
          <div><b>{t.text}</b></div>
          <button type="button" className="wb-x" aria-label={`Remove ${t.text}`} disabled={busy}
            onClick={() => savePlan({ ...plan, todos: plan.todos.filter((x) => x.id !== t.id) })}>✕</button>
        </div>
      ))}
    </section>
  );

  const followups = (
    <section className="wb-card">
      <h2>Follow-ups due <span>{tasks.length} open</span></h2>
      {tasks.length === 0 && <p className="wb-empty">Nothing due. Ring a past customer.</p>}
      {tasks.map((t) => (
        <div className="wb-row" key={t.id}>
          <span className={`wb-tag ${t.when === 'Overdue' ? 'owes' : 'quote'}`}>{t.when}</span>
          <div><b>{t.title}</b><small><a href={`/admin/customers/${t.customer_id}`}>{t.customer_name || t.customer_email || 'Customer'}</a></small></div>
          {t.customer_phone && <a className="wb-call" href={`tel:${t.customer_phone}`}>Call</a>}
          <button type="button" className="wb-btn" onClick={() => finish(t)}>Done</button>
        </div>
      ))}
    </section>
  );

  return (
    <div className="wb">
      <nav className="wb-rail" aria-label="Board apps">
        {APPS.map(([k, label, icon]) => (
          <button type="button" key={k} aria-current={app === k ? 'page' : undefined} onClick={() => setApp(k)}><span aria-hidden="true">{icon}</span>{label}</button>
        ))}
        {LINKS.map(([label, href, icon]) => <a key={href} href={href}><span aria-hidden="true">{icon}</span>{label}</a>)}
      </nav>
      <div className="wb-main">
        <header><p>{date}</p><h1>{greeting} Go get it.</h1></header>
        <form className="wb-cmd" onSubmit={run}>
          <input aria-label="Command bar" value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="todo …, goal …, goals, or a customer or invoice number" />
          <button type="submit" className="wb-btn">Go</button>
        </form>
        <div className="wb-msg" role="status">{msg}</div>
        {b.missing.length > 0 && <p className="wb-warn">Could not read {b.missing.join(', ')}. Reload to try again.</p>}

        {app === 'today' && <>{hero}<ChaseTiles items={b.chase.slice(0, 5)} day={day} /><div className="wb-cols">{todos}{followups}</div></>}
        {app === 'chase' && <ChaseTiles items={b.chase} day={day} />}
        {app === 'followups' && followups}

        {app === 'goals' && (
          <>
            {plan.goals.length === 0 && <section className="wb-card"><p className="wb-empty">No business goals yet. Add your first below.</p></section>}
            {plan.goals.map((g) => {
              const n = g.steps.filter((x) => x.done).length;
              return (
                <section className="wb-card" key={g.id}>
                  <h2>{g.title} <span>{n} of {g.steps.length} steps</span></h2>
                  <div className="wb-progress"><i style={{ width: `${g.steps.length ? (n / g.steps.length) * 100 : 0}%` }} /></div>
                  {g.steps.map((x, i) => (
                    <div className={`wb-row${x.done ? ' done' : ''}`} key={i}>
                      <button type="button" className={`wb-check${x.done ? ' on' : ''}`} aria-pressed={x.done} aria-label={x.t} disabled={busy}
                        onClick={() => goal(g.id, (o) => ({ ...o, steps: o.steps.map((y, j) => (j === i ? { ...y, done: !y.done } : y)) }))}>{x.done ? '✓' : ''}</button>
                      <div><b>{x.t}</b></div>
                    </div>
                  ))}
                  <Adder label="Add a step" busy={busy} onAdd={(t) => goal(g.id, (o) => ({ ...o, steps: [...o.steps, { t, done: false }] }))} />
                  <button type="button" className="wb-x" disabled={busy}
                    onClick={() => savePlan({ ...plan, goals: plan.goals.filter((x) => x.id !== g.id) })}>Remove goal</button>
                </section>
              );
            })}
            <section className="wb-card"><h2>New goal</h2>
              <Adder label="Add a goal, like: 10 builder accounts" busy={busy} onAdd={(title) => savePlan({ ...plan, goals: [...plan.goals, { id: uid(), title, steps: [] }] })} />
            </section>
          </>
        )}

        {app === 'numbers' && (
          <>
            {hero}
            {s && (
              <section className="wb-card">
                <h2>Sales by day this month</h2>
                <div className="wb-bars">{s.series.map((v, i) => <i key={i} style={{ height: `${Math.max(2, (v / top) * 100)}%` }} title={`Day ${i + 1}: ${whole(v)}`} />)}</div>
              </section>
            )}
            <WorkTarget target={b.target} />
          </>
        )}
      </div>
    </div>
  );
}

function Adder({ label, onAdd, busy }) {
  const [v, setV] = useState('');
  return (
    <form className="wb-cmd" onSubmit={async (e) => { e.preventDefault(); if (v.trim() && await onAdd(v.trim())) setV(''); }}>
      <input aria-label={label} placeholder={label} value={v} onChange={(e) => setV(e.target.value)} />
      <button type="submit" className="wb-btn" disabled={busy}>Add</button>
    </form>
  );
}
