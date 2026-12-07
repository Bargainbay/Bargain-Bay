import { notFound } from 'next/navigation';
import ShopClient from '../../shop/ShopClient';
import { shopUnits } from '../../../lib/shop-units';
import { categoryBySlug, categoryPath, CATEGORY_INTROS } from '../../../lib/seo-pages';
import { collectionFilter, money, WARRANTY_SUMMARY } from '../../../lib/constants';
import { SITE_URL, jsonLd } from '../../../lib/site';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }) {
  const col = categoryBySlug((await params).slug);
  if (!col) return { title: 'Not found' };
  const units = (await shopUnits(null)).filter(collectionFilter(col.slug));
  return {
    title: `${col.label} in Pickering & Scarborough`,
    description: `${col.label} at liquidation prices, with a ${WARRANTY_SUMMARY}. Free Pickering pickup or local delivery across Durham Region and the GTA.`,
    alternates: { canonical: categoryPath(col.slug) },
    ...(units.length ? {} : { robots: { index: false, follow: true } })
  };
}

export default async function CategoryPage({ params, searchParams }) {
  const sParams = await searchParams;
  const col = categoryBySlug((await params).slug);
  if (!col) return notFound();
  const units = await shopUnits();
  const here = units.filter(collectionFilter(col.slug));
  const from = here.length ? Math.min(...here.map((u) => u.price)) : 0;
  const crumbs = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [['Home', SITE_URL], ['Shop', `${SITE_URL}/shop`], [col.label, `${SITE_URL}${categoryPath(col.slug)}`]]
      .map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item }))
  };
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(crumbs) }} />
      <ShopClient
        key={col.slug}
        units={units}
        initialCollection={col.slug}
        initialParams={{ ...sParams, collection: sParams?.collection === 'all' ? '' : col.slug }}
        intro={`${CATEGORY_INTROS[col.slug] || ''}${from ? ` Prices from ${money(from)}.` : ''}`}
      />
      <p className="chip-links"><a className="btn" href="/brands">Shop by brand</a> <a className="btn" href="/guides">Buying guides</a> <a className="btn" href="/appliances">Areas we serve</a></p>
    </>
  );
}
