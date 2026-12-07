import { notFound } from 'next/navigation';
import { GUIDES, guideBySlug } from '../../../lib/guides';
import { SITE_URL, jsonLd } from '../../../lib/site';
import { smsHref, SALES_PHONE, COLLECTIONS } from '../../../lib/constants';

export const dynamicParams = true;
export function generateStaticParams() { return GUIDES.map((g) => ({ slug: g.slug })); }

export async function generateMetadata({ params }) {
  const g = guideBySlug((await params).slug);
  if (!g) return { title: 'Not found' };
  return { title: g.title, description: g.summary, alternates: { canonical: `${SITE_URL}/guides/${g.slug}` } };
}

export default async function Guide({ params }) {
  const g = guideBySlug((await params).slug);
  if (!g) return notFound();
  const col = COLLECTIONS.find((c) => c.slug === g.collection);
  return (
    <article className="prose">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd({ '@context': 'https://schema.org', '@type': 'Article', headline: g.title, description: g.summary, ...(g.date ? { datePublished: g.date } : {}), publisher: { '@type': 'Organization', name: 'Bargain Bay' } }) }} />
      <h1>{g.title}</h1>
      <p>{g.summary}</p>
      {g.sections.map((s) => (
        <section key={s.h}>
          <h2>{s.h}</h2>
          {s.p && <p>{s.p}</p>}
          {s.list && <ul>{s.list.map((x) => <li key={x}>{x}</li>)}</ul>}
        </section>
      ))}
      <p><a href={col ? `/category/${col.slug}` : '/shop'}>Shop {col ? col.label : 'all appliances'} →</a> · <a href={smsHref('Hi, I have a question about fit: ')}>Text us at {SALES_PHONE}</a> · <a href="/guides">All guides</a></p>
    </article>
  );
}
