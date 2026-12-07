import { LOCAL_AREAS } from '../../lib/local-areas';
import { SITE_URL } from '../../lib/site';

export const metadata = {
  title: 'Discount appliances near you: Durham Region and the east GTA',
  description: 'Tested name-brand appliances with pickup in Pickering and delivery to Ajax, Whitby, Oshawa, Scarborough and Markham.',
  alternates: { canonical: `${SITE_URL}/appliances` }
};

export default function Areas() {
  return (
    <div className="prose">
      <h1>Discount appliances near you</h1>
      <p>Pick up free at our Pickering warehouse (by appointment), or have it delivered.</p>
      <ul>{LOCAL_AREAS.map((a) => <li key={a.slug}><a href={`/appliances/${a.slug}`}>Discount appliances in {a.name}</a>: {a.nearby}</li>)}</ul>
    </div>
  );
}
