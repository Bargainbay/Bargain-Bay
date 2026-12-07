import { redirect } from 'next/navigation';
import { getSession, isAdmin, isStaff } from '../../../lib/auth';
import { getAvailable } from '../../../lib/inventory';
import { decorate } from '../../../lib/pricing';
import { priceTag } from '../../../lib/price-tag';
import AdminNav from '../../../components/AdminNav';
import PriceTags from '../../../components/PriceTags';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Price stickers — Bargain Bay', robots: { index: false } };

// 4 x 6 price stickers for the floor, filled in from the same prices the site shows. ?skus=A,B ticks those.
export default async function PriceStickersPage({ searchParams }) {
  const sp = await searchParams;
  const session = await getSession();
  if (!session) redirect('/login?next=/admin/price-stickers');
  if (!isStaff(session)) {
    return (<div className="narrow"><div className="panel">
      <h1 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Not authorized</h1>
      <p style={{ fontSize: 14 }}>Your account ({session.email}) isn&apos;t on the staff list.</p>
    </div></div>);
  }
  // No session on purpose: a signed-in member must not print their own price onto a public sticker.
  const units = await decorate(await getAvailable());
  const tags = units.map(priceTag).sort((a, b) => a.name.localeCompare(b.name) || a.sku.localeCompare(b.sku));
  const preselected = String(sp?.skus || '').split(/[\s,]+/).filter(Boolean);
  return (
    <div>
      <AdminNav active="price-stickers" salesOnly={!isAdmin(session)} />
      <PriceTags tags={tags} preselected={preselected} />
    </div>
  );
}
