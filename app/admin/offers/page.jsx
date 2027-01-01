import { redirect } from 'next/navigation';
import { getSession, isAdmin, isStaff } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import { listOffersAdmin, offersForSales } from '../../../lib/member-offers';
import { assignableReps } from '../../../lib/lead-log';
import AdminNav from '../../../components/AdminNav';
import AdminOffers from '../../../components/AdminOffers';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Offers — Bargain Bay' };

export default async function OffersPage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/offers');
  if (!isStaff(session)) {
    return <div className="narrow"><div className="panel"><h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) is not on the staff list.</p></div></div>;
  }
  const admin = isAdmin(session);
  if (!hasDb()) return <div><AdminNav active="offers" salesOnly={!admin} /><div className="panel">Database not configured — set POSTGRES_URL.</div></div>;
  const all = await listOffersAdmin({ status: 'open' });
  const offers = admin ? all : offersForSales(all);
  const reps = admin ? await assignableReps({ email: session.email, admin }).catch(() => []) : [];
  return (
    <div>
      <AdminNav active="offers" salesOnly={!admin} />
      <h1 style={{ color: 'var(--charcoal)', margin: '4px 0 8px' }}>Offers</h1>
      <p className="hint">Each offer says whether it came from a reseller or a retail customer. Accepting holds the unit at the agreed price: 4 hours for a reseller, 24 hours for a retail customer. Once they check out, an order not paid within 12 hours is cancelled, its invoice voided and the unit relisted. Offers under the floor are refused when they are made and again here.</p>
      <AdminOffers initial={offers} admin={admin} reps={reps} />
    </div>
  );
}
