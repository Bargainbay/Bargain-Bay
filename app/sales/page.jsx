import { hubPage, NotAuthorized } from '../../lib/sales-page';
import { hasDb, query } from '../../lib/db';
import { assignableReps } from '../../lib/lead-log';
import RepViewBar from '../../components/RepViewBar';
import RepTodoEditor from '../../components/RepTodoEditor';
import { homeSummary, slaBreaches } from '../../lib/leads';
import { repScorecard } from '../../lib/analytics';
import { repToday } from '../../lib/sales-commission';
import { myDay } from '../../lib/crm';
import RepClock from '../../components/RepClock';
import RepTodayCard from '../../components/RepTodayCard';
import FlatCommission from '../../components/FlatCommission';
import { flatCommission } from '../../lib/flat-commission';
import SalesNav from '../../components/SalesNav';
import MyQuota from '../../components/MyQuota';
import MyDay from '../../components/MyDay';
import LeadAccept from '../../components/LeadAccept';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sales Hub' };

function Counter({ label, have, target }) {
  const pct = target ? Math.min(100, Math.round((have / target) * 100)) : 0;
  return (
    <div style={{ flex: '1 1 130px', minWidth: 120 }}>
      <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--charcoal)' }}>{have}<span style={{ fontSize: 13, fontWeight: 400, color: 'var(--muted)' }}> / {target}</span></div>
      <div style={{ height: 6, background: 'var(--panel-alt, #eee)', borderRadius: 4 }}>
        <div style={{ width: `${pct}%`, height: 6, background: pct >= 100 ? 'var(--ok, #2a8)' : 'var(--charcoal, #222)', borderRadius: 4 }} />
      </div>
    </div>
  );
}

export default async function SalesHome({ searchParams }) {
  const g = await hubPage('/sales');
  if (g.denied) return <NotAuthorized email={g.email} />;
  const { viewer: me, side } = g;
  // ADMIN ONLY: ?as=<rep email> renders this page exactly as that rep gets it. Ignored for anyone else.
  const as = me.admin ? String((await searchParams)?.as || '').trim().toLowerCase() : '';

  if (!hasDb()) return <div className="panel">Database not configured — set POSTGRES_URL.</div>;

  const reps = me.admin ? [...new Set([
    ...(await assignableReps(me).catch(() => [])),
    ...String(process.env.SALES_REP_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)
  ])].sort() : [];
  let viewer = me;
  if (as) {
    const { rows } = await query(`SELECT name FROM users WHERE lower(email) = $1`, [as]).catch(() => ({ rows: [] }));
    viewer = { email: as, name: rows[0]?.name || '', admin: false };
  }

  const [home, team, sla, today, flat] = await Promise.all([
    homeSummary(viewer, { side }),
    // The month's quota card (reuses the scorecard). Absent when the login does not
    // resolve to a rep on the team list — somebody else's quota is worse than none.
    repScorecard('month', { name: viewer.name, email: viewer.email }).catch(() => null),
    viewer.admin ? slaBreaches() : Promise.resolve([]),
    // Only a rep with a commission plan has a tracker; everybody else gets null and no card.
    repToday(viewer.email).catch(() => null),
    // Per-sale commission, live, for a rep on the flat plan.
    flatCommission({ name: viewer.name, email: viewer.email }).catch(() => null)
  ]);

  // A lead that already has a to-do is shown once, as the to-do, with a link to the lead on it.
  const day = await myDay({ email: viewer.email }).catch(() => null);
  const tasks = day ? [...day.today, ...day.overdue, ...day.unowned] : [];
  const digits = (v) => { const d = String(v || '').replace(/\D/g, '').slice(-10); return d.length === 10 ? d : null; };
  const leadUrl = (l) => `/sales/leads?${as ? `owner=${encodeURIComponent(as)}&` : ''}open=${l.id}`;
  const leadLinks = {};
  const hasTask = (l) => {
    const mine = tasks.filter((t) => (l.email && String(t.customer_email || '').toLowerCase() === String(l.email).toLowerCase())
      || (digits(l.phone) && digits(t.customer_phone) === digits(l.phone)));
    mine.forEach((t) => { leadLinks[t.customer_id] = leadUrl(l); });
    return mine.length > 0;
  };
  const due = [...home.overdue.map((l) => ({ ...l, late: true })), ...home.today].filter((l) => !hasTask(l));

  return (
    <div>
      <SalesNav side={side} name={me.name} admin={me.admin} />
      {me.admin && <RepViewBar reps={reps} current={as} />}
      {as && <RepTodoEditor rep={as} reps={reps} />}

      {viewer.admin && sla.length > 0 && (
        <div className="panel" style={{ borderLeft: '4px solid var(--red, #c33)' }}>
          <b>{sla.length} assigned lead{sla.length === 1 ? '' : 's'} with no first touch in 24 hours</b>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 14 }}>
            {sla.slice(0, 8).map((l) => <li key={l.id}>{l.company || l.contact_name} — {l.owner_email}</li>)}
          </ul>
        </div>
      )}

      {today && !as && <RepClock />}
      {home.newAssigned.length > 0 && (
        <div className="panel">
          <h2 style={{ marginTop: 0, fontSize: 16 }}>New leads assigned to you</h2>
          {as
            ? <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14 }}>{home.newAssigned.map((l) => <li key={l.id}><a href={`/sales/leads?owner=${encodeURIComponent(as)}&open=${l.id}`}>{l.company || l.contact_name}</a> — not accepted yet</li>)}</ul>
            : <LeadAccept leads={home.newAssigned.map((l) => ({ id: l.id, company: l.company, contact_name: l.contact_name, phone: l.phone, email: l.email, assigned_at: l.assigned_at }))} />}
        </div>
      )}

      <MyDay as={as} hub leadLinks={leadLinks} />

      {due.length > 0 && (
        <div className="panel">
          <h2 style={{ marginTop: 0, fontSize: 16 }}>Other lead follow-ups due ({due.length})</h2>
          <div style={{ maxHeight: 300, overflowY: 'auto' }}>
            {due.map((l) => (
              <div key={l.id} style={{ padding: '7px 0', borderTop: '1px solid var(--line, #eee)', fontSize: 14 }}>
                <a href={leadUrl(l)} style={{ fontWeight: 700, color: l.late ? 'var(--red, #c33)' : 'var(--charcoal)' }}>{l.company || l.contact_name}</a>
                {' — '}{l.next_step || 'follow up'} <span className="hint">({l.next_step_at}{l.late ? ', overdue' : ''})</span>
                {l.phone && <a href={`tel:${l.phone}`} style={{ marginLeft: 8, fontSize: 13 }}>{l.phone}</a>}
              </div>
            ))}
          </div>
        </div>
      )}

      {today && <RepTodayCard t={today} />}
      {flat?.me && <FlatCommission key={as ? JSON.stringify(flat.me) : 'own'} initial={flat} live={!as} />}
      {/* The older monthly-quota card is for reps without a commission plan; one on the plan has the card above. */}
      {!today && team?.me && <div className="panel"><MyQuota data={team} /></div>}

      <div className="panel">
        <h2 style={{ marginTop: 0, fontSize: 16 }}>Today</h2>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
          <Counter label="Touches" have={home.counters.touches} target={home.targets.touches} />
          <Counter label="Conversations" have={home.counters.conversations} target={home.targets.conversations} />
          <Counter label="Meetings booked" have={home.counters.meetings} target={home.targets.meetings} />
          <Counter label="Proposals" have={home.counters.proposals} target={home.targets.proposals} />
        </div>
      </div>
    </div>
  );
}
