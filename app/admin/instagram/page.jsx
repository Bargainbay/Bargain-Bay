import { redirect } from 'next/navigation';
import { getSession, isAdmin, isStaff } from '../../../lib/auth';
import AdminNav from '../../../components/AdminNav';
import InstagramInbox from '../../../components/InstagramInbox';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Instagram replies — Bargain Bay' };

export default async function InstagramPage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/instagram');
  if (!isStaff(session)) {
    return (<div className="narrow"><div className="panel"><h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) isn&apos;t on the staff list.</p></div></div>);
  }
  return (<div><AdminNav active="instagram" salesOnly={!isAdmin(session)} /><InstagramInbox /></div>);
}
