import { redirect } from 'next/navigation';
import { getSession, isAdmin, isStaff } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import { pageData } from '../../../lib/flow-sales';
import AdminNav from '../../../components/AdminNav';
import FlowSales from '../../../components/FlowSales';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Sales follow-through — Bargain Bay' };

// Staff: the customer's sale. Reps see their own and unclaimed call-backs; the server does the scoping.
export default async function FlowSalesPage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/flow-sales');
  if (!isStaff(session)) {
    return (<div className="narrow"><div className="panel">
      <h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) isn&apos;t on the staff list.</p>
    </div></div>);
  }
  const admin = isAdmin(session);
  const nav = <AdminNav active="flow-sales" salesOnly={!admin} />;
  if (!hasDb()) return (<div>{nav}<div className="panel">Database not configured — set <code>POSTGRES_URL</code>.</div></div>);
  const data = await pageData({ email: session.email, name: session.name || '', admin });
  return (<div>{nav}<FlowSales data={JSON.parse(JSON.stringify(data))} /></div>);
}
