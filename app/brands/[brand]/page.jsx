import { notFound } from 'next/navigation';
import ProductCard from '../../../components/ProductCard';
import StockAlertForm from '../../../components/StockAlertForm';
import { getAvailable, getCatalogueHistory } from '../../../lib/inventory';
import { decorate } from '../../../lib/pricing';
import { getSession } from '../../../lib/auth';
import { brandList, modelList, modelPath } from '../../../lib/seo-pages';
import { groupByModel, readyFirst } from '../../../lib/group-units';
import { money, WARRANTY_SUMMARY } from '../../../lib/constants';

export const dynamic = 'force-dynamic';

// Known if we have ever listed it: the page stays when the last one sells.
async function load(slug) {
  const known = brandList(await getCatalogueHistory()).find((b) => b.slug === slug);
  if (!known) return null;
  const here = brandList(await getAvailable()).find((b) => b.slug === slug)?.units || [];
  return { ...known, here, past: known.units };
}

export async function generateMetadata({ params }) {
  const brand = await load((await params).brand);
  if (!brand) return { title: 'Not found' };
  return {
    title: `${brand.name} appliances, discounted in Pickering`,
    description: `${brand.name} appliances at liquidation prices, with a ${WARRANTY_SUMMARY}. Pickup in Pickering or delivery across Durham Region, Scarborough and the GTA.`,
    alternates: { canonical: `/brands/${brand.slug}` },
    ...(brand.here.length ? {} : { robots: { index: false, follow: true } })
  };
}

export default async function BrandPage({ params }) {
  const brand = await load((await params).brand);
  if (!brand) return notFound();
  const units = await decorate(brand.here, await getSession());
  const groups = readyFirst(groupByModel(units).sort((a, b) => a.minPrice - b.minPrice));
  const from = groups.length ? Math.min(...groups.map((g) => g.minPrice)) : 0;
  const models = modelList(brand.past).sort((a, b) => a.slug.localeCompare(b.slug)).slice(0, 200);
  return (
    <div>
      <h1>{brand.name} appliances</h1>
      <p>
        {units.length
          ? `${brand.name} appliances in stock at Bargain Bay in Pickering, from ${money(from)}. Each carries a ${WARRANTY_SUMMARY}.`
          : `No ${brand.name} appliances are in stock right now. Set an alert and we will tell you when more arrive.`}
      </p>
      <div className="grid">{groups.map((g) => <ProductCard key={g.rep.id} unit={g.rep} count={g.count} />)}</div>
      <StockAlertForm />
      {models.length > 0 && (
        <>
          <h2>{brand.name} models we have carried</h2>
          <p className="chip-links">{models.map((m) => <a key={m.slug} className="btn" href={modelPath(m.units[0])}>{m.units[0].model}</a>)}</p>
        </>
      )}
      <p><a href="/brands">All brands</a> · <a href="/shop">All inventory</a></p>
    </div>
  );
}
