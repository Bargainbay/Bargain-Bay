import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getSession, isAdmin } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import { hoursReport, presetRange } from '../../../lib/hours';
import { money } from '../../../lib/constants';
import AdminNav from '../../../components/AdminNav';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Hours — Bargain Bay' };

const PRESETS = [
  ['today', 'Today'], ['yesterday', 'Yesterday'], ['this_week', 'This week'], ['last_week', 'Last week'],
  ['two_weeks_ago', 'Two weeks ago'], ['this_month', 'This month'], ['last_month', 'Last month']
];
const hm = (h) => { const m = Math.round((h || 0) * 60); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };
const time = (t) => (t ? new Date(t).toLocaleTimeString('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', minute: '2-digit' }) : '—');
const STATUS = { open: 'Still clocked in', too_long: 'Too long — fix it', no_rate: 'No rate', owner: 'Owner (not costed)', ok: '' };

export default async function HoursPage({ searchParams }) {
  const sp = await searchParams;
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/hours');
  if (!isAdmin(session)) {
    return (<div className="narrow"><div className="panel"><h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) isn&apos;t on the admin list.</p></div></div>);
  }
  const typed = presetRange(sp?.range) || (sp?.from || sp?.to ? { from: sp.from, to: sp.to } : presetRange('this_week'));
  const r = hasDb() ? await hoursReport(typed) : null;
  return (
    <div>
      <AdminNav active="hours" />
      <h1 style={{ color: 'var(--charcoal)' }}>Hours</h1>
      {!r ? <div className="panel">Database not configured.</div> : (<>
        <p className="hint" style={{ marginTop: 0 }}>Everyone on either clock — the staff clock (<code>/clock</code>) and the driver app — in one list. These are the same hours payroll and the Daily P&amp;L use.</p>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
          {PRESETS.map(([k, label]) => {
            const p = presetRange(k);
            const active = p.from === r.from && p.to === r.to;
            return <Link key={k} href={`/admin/hours?range=${k}`} className={`dash-filter${active ? ' active' : ''}`} style={{ textDecoration: 'none' }}>{label}</Link>;
          })}
        </div>
        <form style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
          <label>From <input type="date" name="from" defaultValue={r.from} /></label>
          <label>To <input type="date" name="to" defaultValue={r.to} /></label>
          <button className="dash-filter active" type="submit">Show</button>
        </form>

        {r.warnings.map((w) => <div key={w} className="error-box" style={{ marginBottom: 8 }}>{w}</div>)}

        <div className="panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, alignItems: 'baseline' }}>
            <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>{r.from === r.to ? r.from : `${r.from} to ${r.to}`}</h2>
            <strong style={{ fontSize: 18, color: 'var(--charcoal)' }}>{hm(r.totals.hours)} · {money(r.totals.cost)}</strong>
          </div>
          <div className="table-wrap"><table className="admin">
            <thead><tr><th>Person</th><th>Clock</th><th style={{ textAlign: 'right' }}>Days</th><th style={{ textAlign: 'right' }}>Hours</th><th style={{ textAlign: 'right' }}>Cost</th><th>Needs attention</th></tr></thead>
            <tbody>
              {r.people.length === 0 && <tr><td colSpan={6} className="hint">Nobody clocked in during this range.</td></tr>}
              {r.people.map((p) => (
                <tr key={p.email || p.person}>
                  <td style={{ fontWeight: 600 }}>{p.person}</td>
                  <td>{p.sources.map((s) => (s === 'staff' ? 'Staff' : 'Driver')).join(' + ')}</td>
                  <td style={{ textAlign: 'right' }}>{p.daysWorked}</td>
                  <td style={{ textAlign: 'right' }}>{hm(p.hours)}</td>
                  <td style={{ textAlign: 'right' }}>{p.ownerHours && p.ownerHours === p.hours ? 'owner' : money(p.cost)}</td>
                  <td className="hint">{[p.open && `${p.open} still in`, p.tooLong && `${p.tooLong} too long`, p.noRate && `${p.noRate} no rate`].filter(Boolean).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </div>

        <div className="panel">
          <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Every shift</h2>
          <p className="hint" style={{ marginTop: 0 }}>Fix a staff shift on <Link href="/admin/team-clock">Team clock</Link>; fix a driver shift on the <Link href="/admin/dispatch">dispatch</Link> Times tab.</p>
          <div className="table-wrap"><table className="admin">
            <thead><tr><th>Day</th><th>Who</th><th>Role</th><th>In</th><th>Out</th><th style={{ textAlign: 'right' }}>Time</th><th style={{ textAlign: 'right' }}>Rate</th><th></th></tr></thead>
            <tbody>
              {r.shifts.length === 0 && <tr><td colSpan={8} className="hint">No shifts in this range.</td></tr>}
              {r.shifts.map((s) => (
                <tr key={`${s.source}-${s.id}`}>
                  <td>{s.day}</td><td>{s.person}</td><td>{s.role || (s.source === 'staff' ? 'Staff' : 'Driver')}</td>
                  <td>{time(s.start)}</td><td>{time(s.end)}</td>
                  <td style={{ textAlign: 'right' }}>{s.hours == null ? '—' : hm(s.hours)}</td>
                  <td style={{ textAlign: 'right' }}>{s.rate > 0 ? `$${s.rate.toFixed(2)}` : '—'}</td>
                  <td className="hint">{[STATUS[s.status], s.edited && 'edited by office'].filter(Boolean).join(' · ')}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </div>
      </>)}
    </div>
  );
}
