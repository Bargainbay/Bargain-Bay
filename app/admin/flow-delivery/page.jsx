import { redirect } from 'next/navigation';
import { dispatchAccess } from '../../../lib/dispatch-access';
import { hasDb } from '../../../lib/db';
import AdminNav from '../../../components/AdminNav';
import FlowDelivery from '../../../components/FlowDelivery';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Delivery follow-up — Bargain Bay' };

export default async function FlowDeliveryPage() {
  const { session, allowed, full, coordinator } = await dispatchAccess();
  if (!session) redirect('/login?next=/admin/flow-delivery');
  if (!allowed) {
    return (<div className="narrow"><div className="panel"><h1 style={{ marginTop: 0 }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) isn&apos;t on the staff list.</p></div></div>);
  }
  return (
    <div>
      <AdminNav active="dispatch" dispatchOnly={coordinator} salesOnly={!full} />
      {hasDb() ? <FlowDelivery /> : <div className="panel">Database not configured — set POSTGRES_URL.</div>}
    </div>
  );
}
