import { redirect } from 'next/navigation';
import { getSession, isAdmin, isStaff } from '../../../../lib/auth';
import { person } from '../../../../lib/crm-hub';
import AdminNav from '../../../../components/AdminNav';
import CrmPerson from '../../../../components/CrmPerson';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Lead — Bargain Bay' };

export default async function CrmPersonPage({ params }) {
  const { id } = await params;
  const session = await getSession();
  if (!session) redirect(`/login?next=/admin/crm/${Number(id) || ''}`);
  if (!isStaff(session)) redirect('/admin/crm');
  const admin = isAdmin(session);
  const data = await person(id, { email: session.email, name: session.name || '', admin });
  return (
    <div>
      <AdminNav active="crm" salesOnly={!admin} />
      {data
        ? <CrmPerson initial={JSON.parse(JSON.stringify(data))} isAdmin={admin} />
        : <div className="panel">That lead was not found, or it belongs to somebody else. <a href="/admin/crm">Back to the CRM</a></div>}
    </div>
  );
}
