import { redirect } from 'next/navigation';
import { dispatchAccess } from '../../../lib/dispatch-access';
import { isAdmin } from '../../../lib/auth';
import AdminNav from '../../../components/AdminNav';
import FlowOffice from '../../../components/FlowOffice';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Cases, day and switches — Bargain Bay' };

export default async function FlowOfficePage() {
  const { session, allowed, coordinator } = await dispatchAccess();
  if (!session) redirect('/login?next=/admin/flow-office');
  if (!allowed) {
    return (<div className="narrow"><div className="panel"><h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) isn&apos;t on the staff list.</p></div></div>);
  }
  const admin = isAdmin(session);
  return (<div><AdminNav active="flow-office" dispatchOnly={coordinator} salesOnly={!admin && !coordinator} /><FlowOffice admin={admin} /></div>);
}
