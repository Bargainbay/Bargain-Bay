import { getAvailable } from '../../lib/inventory';
import { brandList } from '../../lib/seo-pages';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Appliance brands in stock',
  description: 'Name-brand appliances in stock at liquidation prices in Pickering, with delivery across Durham Region and the GTA.',
  alternates: { canonical: '/brands' }
};

export default async function Brands() {
  const brands = brandList(await getAvailable());
  return (
    <div>
      <h1>Shop by brand</h1>
      <p className="chip-links">
        {brands.map((b) => <a key={b.slug} className="btn" href={`/brands/${b.slug}`}>{b.name} ({b.units.length})</a>)}
      </p>
    </div>
  );
}
