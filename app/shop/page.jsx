import { shopUnits } from '../../lib/shop-units';
import { COLLECTIONS, WARRANTY_SUMMARY } from '../../lib/constants';
import { categoryPath } from '../../lib/seo-pages';
import ShopClient from './ShopClient';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ searchParams }) {
  const sParams = await searchParams;
  const col = COLLECTIONS.find((c) => c.slug === sParams?.collection);
  const label = col ? col.label : 'Shop All Inventory';
  return {
    title: `${label} — Tested & Working`,
    // A collection filter is the same list as its category page, which is the address to index.
    alternates: { canonical: col ? categoryPath(col.slug) : '/shop' },
    description: `${label} at liquidation prices — tested & working, ${WARRANTY_SUMMARY}, in stock now. Pickup, delivery & freight serving Pickering, Scarborough and the GTA.`
  };
}

export default async function ShopPage({ searchParams }) {
  const sParams = await searchParams;
  const enriched = await shopUnits();
  return (
    <ShopClient
      units={enriched}
      initialCollection={sParams?.collection || ''}
      initialQuery={sParams?.q || ''}
      initialWidth={sParams?.width || ''}
      initialShelf={sParams?.tab || ''}
      initialPage={Math.max(1, parseInt(sParams?.page, 10) || 1)}
    />
  );
}
