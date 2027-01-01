import { redirect } from 'next/navigation';
import { getSession, isAdmin } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import AdminNav from '../../../components/AdminNav';
import SalesCommissionAdmin from '../../../components/SalesCommissionAdmin';
import RepAgreementAdmin from '../../../components/RepAgreementAdmin';
import FlatCommission from '../../../components/FlatCommission';
import { flatCommission } from '../../../lib/flat-commission';
import { listReps } from '../../../lib/reps';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Rep commission — Bargain Bay' };

export default async function SalesCommissionPage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/sales-commission');
  if (!isAdmin(session)) {
    return (<div className="narrow"><div className="panel">
      <h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Commission is for the owner only.</p>
    </div></div>);
  }
  // Commission is tracked for the reps on the flat plan only (owner, 2027-01-01).
  let flat = null, repNames = [];
  if (hasDb()) {
    [flat, repNames] = await Promise.all([
      flatCommission({ name: session.name, email: session.email }, { all: true }).catch(() => null),
      listReps().catch(() => [])
    ]);
  }
  return (
    <div>
      <AdminNav active="sales-commission" />
      <h1 style={{ color: 'var(--charcoal)', margin: '4px 0 16px' }}>Rep commission</h1>
      {!hasDb() ? <div className="error-box">Database isn&apos;t configured.</div> : (
        <>
          {flat && <FlatCommission initial={flat} admin repNames={repNames} />}
          <SalesCommissionAdmin />
          <RepAgreementAdmin />
        </>
      )}
    </div>
  );
}
