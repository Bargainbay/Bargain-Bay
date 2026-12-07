import { notFound } from 'next/navigation';
import ProductCard from '../../../components/ProductCard';
import DeliveryCheck from '../../../components/DeliveryCheck';
import StockAlertForm from '../../../components/StockAlertForm';
import { areaBySlug, LOCAL_AREAS, LOCAL_SECTIONS } from '../../../lib/local-areas';
import { getAvailable } from '../../../lib/inventory';
import { decorate } from '../../../lib/pricing';
import { getSession } from '../../../lib/auth';
import { groupByModel } from '../../../lib/group-units';
import { COLLECTIONS, collectionFilter, money, PICKUP_ADDRESS, SALES_PHONE, callHref, smsHref, WARRANTY_SUMMARY, BUSINESS_HOURS } from '../../../lib/constants';
import { DELIVERY_ZONES, FREE_DELIVERY_OVER } from '../../../lib/delivery-zones';
import { SITE_URL, jsonLd } from '../../../lib/site';
import { guideBySlug } from '../../../lib/guides';
import { brandList } from '../../../lib/seo-pages';
import { DELIVERY_SCOPE } from '../../../lib/delivery-scope';
import { FINAL_SALE_OVER_PCT, CHANGE_OF_MIND_DAYS, REFUND_FEE_PCT, DOA_REPORT_HOURS } from '../../../lib/return-rules';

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
  const brands = brandList(units);
  const guides = (area.guides || []).map(guideBySlug).filter(Boolean);
  const url = `${SITE_URL}/appliances/${area.slug}`;
  const ld = [
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: SITE_URL },
      { '@type': 'ListItem', position: 2, name: 'Areas we serve', item: `${SITE_URL}/appliances` },
      { '@type': 'ListItem', position: 3, name: area.name, item: url }
    ] },
    { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: area.faqs.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) }
  ];

  return (
    <div>
      {ld.map((d) => <script key={d['@type']} type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(d) }} />)}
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
          <p><a href={`/category/${s.col.slug}`}>See all {s.count} in {s.col.label} →</a></p>
        </section>
      ))}
      <div className="prose">
        <h2>Getting here from {area.name}</h2>
        <p>{area.drive} {BUSINESS_HOURS}, pickup by appointment.</p>
        <h2>{area.homesH}</h2>
        <p>{area.homes}</p>
        <h2>Delivery to {area.name}</h2>
        <p>{DELIVERY_SCOPE.included} Local delivery is free on orders over {money(FREE_DELIVERY_OVER)} in goods, before tax, within {DELIVERY_ZONES[DELIVERY_ZONES.length - 1].maxKm} km.</p>
        <p>{DELIVERY_SCOPE.extrasIntro}</p>
        <ul>{DELIVERY_SCOPE.extras.map((x) => <li key={x}>{x}</li>)}</ul>
        <h2>Warranty and returns</h2>
        <p>Every appliance carries a {WARRANTY_SUMMARY}. Anything sold for more than {FINAL_SALE_OVER_PCT}% off retail is final sale. Other items can be returned within {CHANGE_OF_MIND_DAYS} days, uninstalled and unused, less a {REFUND_FEE_PCT}% restocking fee and return transport. A dead-on-arrival unit reported within {DOA_REPORT_HOURS} hours is eligible for exchange. <a href="/policies/returns">Full returns policy</a>.</p>
        <h2>Questions from {area.name} shoppers</h2>
        {area.faqs.map((f) => <div key={f.q}><h3>{f.q}</h3><p>{f.a}</p></div>)}
        <p><a href={smsHref(`Hi, I am in ${area.name} and looking for: `)}>Text us what you are looking for</a></p>
        {guides.length > 0 && <>
          <h2>Before you buy</h2>
          <ul>{guides.map((g) => <li key={g.slug}><a href={`/guides/${g.slug}`}>{g.title}</a></li>)}</ul>
        </>}
        {brands.length > 0 && <p>Brands in stock: {brands.map((b, i) => <span key={b.slug}>{i > 0 && ', '}<a href={`/brands/${b.slug}`}>{b.name}</a></span>)}.</p>}
      </div>
      <StockAlertForm />
      <p className="chip-links">
        {LOCAL_AREAS.filter((a) => a.slug !== area.slug).map((a) => <a key={a.slug} className="btn" href={`/appliances/${a.slug}`}>{a.name}</a>)}
        <a className="btn" href="/guides">Buying guides</a>
      </p>
    </div>
  );
}
