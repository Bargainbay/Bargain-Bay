import { getAvailable } from '../../lib/inventory';
import { getSession } from '../../lib/auth';
import { decorate } from '../../lib/pricing';
import { COLLECTIONS, WARRANTY_SUMMARY } from '../../lib/constants';
import ShopClient from './ShopClient';
import { specFor } from '../../lib/model-specs';
import { unitKeywords } from '../../lib/keywords';
import { styleFor } from '../../lib/styles';
import { normalizeMake } from '../../lib/make';
import { unitWidth } from '../../lib/widths-server';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ searchParams }) {
  const sParams = await searchParams;
  const col = COLLECTIONS.find((c) => c.slug === sParams?.collection);
  const label = col ? col.label : 'Shop All Inventory';
  return {
    title: `${label} — Tested & Working`,
    description: `${label} at liquidation prices — tested & working, ${WARRANTY_SUMMARY}, in stock now. Pickup, delivery & freight serving Pickering, Scarborough and the GTA.`
  };
}

export default async function ShopPage({ searchParams }) {
  const sParams = await searchParams;
  const units = await decorate(await getAvailable({ marketplace: true }), await getSession());
  const enriched = units.map((u) => ({
    ...u,
    make: normalizeMake(u.make),
    kw: unitKeywords(u, specFor(u)),
    widthIn: unitWidth(u),
    // Subcategory ("type") for the shop filter — French Door, Front Load, etc.
    style: u.vesta ? u.style : styleFor(u, specFor(u))
  }));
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
