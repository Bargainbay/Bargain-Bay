import { notFound } from 'next/navigation';
import ProductCard from '../../../components/ProductCard';
import DeliveryCheck from '../../../components/DeliveryCheck';
import StockAlertForm from '../../../components/StockAlertForm';
import { areaBySlug, LOCAL_AREAS, LOCAL_SECTIONS } from '../../../lib/local-areas';
import { getAvailable } from '../../../lib/inventory';
import { decorate } from '../../../lib/pricing';
import { getSession } from '../../../lib/auth';
import { groupByModel } from '../../../lib/group-units';
import { COLLECTIONS, collectionFilter, money, PICKUP_ADDRESS, SALES_PHONE, callHref, WARRANTY_SUMMARY } from '../../../lib/constants';
import { DELIVERY_ZONES } from '../../../lib/delivery-zones';
import { SITE_URL } from '../../../lib/site';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }) {
  const area = areaBySlug((await params).city);
  if (!area) return { title: 'Not found' };
  return {
    title: `Scratch & dent and discount appliances in ${area.name}`,
    description: `Tested name-brand fridges, stoves, washers, dryers and dishwashers for ${area.name}, with a ${WARRANTY_SUMMARY}. Free Pickering pickup or local delivery.`,
    alternates: { canonical: `${SITE_URL}/appliances/${area.slug}` }
  };
}

export default async function AreaPage({ params }) {
  const area = areaBySlug((await params).city);
  if (!area) return notFound();
  const units = (await decorate(await getAvailable(), await getSession())).filter((u) => !u.comingSoon);
  const sections = LOCAL_SECTIONS.map((slug) => {
    const col = COLLECTIONS.find((c) => c.slug === slug);
    const list = units.filter(collectionFilter(slug));
    // Cheapest first.
    const groups = groupByModel(list).sort((a, b) => a.minPrice - b.minPrice).slice(0, 4);
    return { col, count: list.length, from: groups[0]?.minPrice, groups };
  }).filter((s) => s.count);

  return (
    <div>
      <h1>Discount appliances in {area.name}</h1>
      <div className="prose">
        <p>{area.intro}</p>
        <p>{area.getting} Delivery within {DELIVERY_ZONES[0].maxKm} km of our warehouse is {money(DELIVERY_ZONES[0].fee)} plus HST; check your postal code below. We serve {area.nearby}.</p>
        <p>Every appliance carries a {WARRANTY_SUMMARY}. Pickup is at {PICKUP_ADDRESS}, by appointment. <a href="/visit">Book a visit</a> or call or text <a href={callHref()}>{SALES_PHONE}</a>.</p>
      </div>
      <div style={{ maxWidth: 360, marginBottom: 20 }}><DeliveryCheck price={0} /></div>
      {sections.map((s) => (
        <section key={s.col.slug}>
          <h2>{s.col.label} for {area.name}{s.from ? `, from ${money(s.from)}` : ''}</h2>
          <div className="grid">{s.groups.map((g) => <ProductCard key={g.rep.id} unit={g.rep} count={g.count} />)}</div>
          <p><a href={`/shop?collection=${s.col.slug}`}>See all {s.count} in {s.col.label} →</a></p>
        </section>
      ))}
      <StockAlertForm />
      <p className="chip-links">
        {LOCAL_AREAS.filter((a) => a.slug !== area.slug).map((a) => <a key={a.slug} className="btn" href={`/appliances/${a.slug}`}>{a.name}</a>)}
        <a className="btn" href="/guides">Buying guides</a>
      </p>
    </div>
  );
}
