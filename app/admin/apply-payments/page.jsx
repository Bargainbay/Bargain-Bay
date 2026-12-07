import { redirect } from 'next/navigation';
import { getSession, isAdmin } from '../../../lib/auth';
import AdminNav from '../../../components/AdminNav';
import ApplyPayments from '../../../components/ApplyPayments';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Apply supplier payments — Bargain Bay' };

export default async function ApplyPaymentsPage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/apply-payments');
  if (!isAdmin(session)) return (<div className="narrow"><div className="panel"><h1>Not authorized</h1></div></div>);
  return (
    <div>
      <AdminNav active="reports" />
      <div className="panel">
        <h1 style={{ marginTop: 0 }}>Apply supplier payments</h1>
        <p className="hint">Say which supplier invoice or consigned unit each bank payment was for. Once something is fully covered it is marked paid on the date the money left.</p>
        <ApplyPayments />
      </div>
    </div>
  );
}
