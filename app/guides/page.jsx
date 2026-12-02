import { GUIDES } from '../../lib/guides';
import { SITE_URL } from '../../lib/site';

export const metadata = {
  title: 'Appliance buying guides',
  description: 'How to measure, what condition labels mean, and what to check before buying a fridge, range, washer or dryer.',
  alternates: { canonical: `${SITE_URL}/guides` }
};

export default function Guides() {
  return (
    <div className="prose">
      <h1>Buying guides</h1>
      {GUIDES.map((g) => <div key={g.slug}><h2><a href={`/guides/${g.slug}`}>{g.title}</a></h2><p>{g.summary}</p></div>)}
    </div>
  );
}
