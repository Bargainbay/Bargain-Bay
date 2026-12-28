import { redirect } from 'next/navigation';
import { getSession, isAdmin, isStaff } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import { listCrm } from '../../../lib/crm-hub';
import { getSetting } from '../../../lib/settings';
import { PULL_STATUS_KEY } from '../../../lib/lead-pull';
import { assignableReps } from '../../../lib/lead-log';
import { linkToken } from '../../../lib/links';
import AdminNav from '../../../components/AdminNav';
import CrmHub from '../../../components/CrmHub';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'CRM — Bargain Bay' };

// Everyone who reaches out, in one place. STAFF; who sees which leads is decided in lib/crm-hub.
export default async function CrmPage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/crm');
  if (!isStaff(session)) {
    return (<div className="narrow"><div className="panel">
      <h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) isn&apos;t on the staff list.</p>
    </div></div>);
  }
  const admin = isAdmin(session);
  if (!hasDb()) return (<div><AdminNav active="crm" salesOnly={!admin} /><div className="panel">Database not configured.</div></div>);
  const viewer = { email: session.email, name: session.name || '', admin };
  const [list, status, reps] = await Promise.all([
    listCrm({ view: 'waiting' }, viewer),
    getSetting(PULL_STATUS_KEY, null),
    admin ? assignableReps(viewer) : []
  ]);
  return (
    <div>
      <AdminNav active="crm" salesOnly={!admin} />
      <CrmHub initial={JSON.parse(JSON.stringify(list))} status={status} reps={reps} isAdmin={admin}
        capture={{ user: session.email.toLowerCase(), key: linkToken('capture', session.email.toLowerCase()) }} />
    </div>
  );
}
