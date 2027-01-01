import { redirect } from 'next/navigation';
import { getSession, isAdmin } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import { workBoard, getPlan, seedBoard } from '../../../lib/work-board';
import { torontoToday } from '../../../lib/constants';
import AdminNav from '../../../components/AdminNav';
import WorkOS from '../../../components/WorkOS';
import './command.css';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Command board — Bargain Bay' };

export default async function CommandPage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/command');
  if (!isAdmin(session)) {
    return (<div className="narrow"><div className="panel"><h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) isn&apos;t on the admin list.</p></div></div>);
  }
  if (!hasDb()) return (<div><AdminNav active="command" /><div className="panel">Database not configured.</div></div>);

  await seedBoard();
  const [b, plan] = await Promise.all([workBoard(session.email), getPlan()]);
  const now = new Date();
  const hour = Number(now.toLocaleString('en-CA', { hour: 'numeric', hour12: false, timeZone: 'America/Toronto' }));

  return (
    <div>
      <AdminNav active="command" />
      <WorkOS
        board={b} plan={plan} day={torontoToday()}
        date={now.toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'America/Toronto' })}
        greeting={hour < 12 ? 'Good morning.' : hour < 18 ? 'Good afternoon.' : 'Good evening.'}
      />
    </div>
  );
}
