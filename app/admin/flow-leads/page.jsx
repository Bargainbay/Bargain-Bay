import { redirect } from 'next/navigation';
import { getSession, isAdmin, isStaff } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import AdminNav from '../../../components/AdminNav';
import FlowLeads from '../../../components/FlowLeads';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Call now - Bargain Bay' };

export default async function FlowLeadsPage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/flow-leads');
  if (!isStaff(session)) {
    return (<div className="narrow"><div className="panel">
      <h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) isn&apos;t on the staff list.</p>
    </div></div>);
  }
  const admin = isAdmin(session);
  return (
    <div>
      <AdminNav active="flow-leads" salesOnly={!admin} />
      {hasDb() ? <FlowLeads admin={admin} /> : <div className="panel">Database not configured.</div>}
    </div>
  );
}
