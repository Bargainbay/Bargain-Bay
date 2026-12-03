import { redirect } from 'next/navigation';
import { getSession, isAdmin, isStaff } from '../../../lib/auth';
import AdminNav from '../../../components/AdminNav';
import AbandonedCarts from '../../../components/AbandonedCarts';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Abandoned carts — Bargain Bay' };

// Staff: phoning a shopper who left a cart is a selling job.
export default async function AbandonedCartsPage() {
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/abandoned-carts');
  if (!isStaff(session)) {
    return <div className="narrow"><div className="panel"><h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) is not on the staff list.</p></div></div>;
  }
  return (
    <div>
      <AdminNav active="carts" salesOnly={!isAdmin(session)} />
      <AbandonedCarts page />
    </div>
  );
}
