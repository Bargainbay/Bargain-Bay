import { redirect } from 'next/navigation';
import { getSession, isAdmin } from '../../../lib/auth';
import AdminNav from '../../../components/AdminNav';
import ReceptionistSettings from '../../../components/ReceptionistSettings';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Receptionist — Bargain Bay' };

export default async function ReceptionistPage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/receptionist');
  if (!isAdmin(session)) {
    return (<div className="narrow"><div className="panel"><h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) isn&apos;t on the admin list.</p></div></div>);
  }
  return (<div><AdminNav active="receptionist" /><ReceptionistSettings /></div>);
}
