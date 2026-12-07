import { getAvailable } from '../../lib/inventory';
import { getSession } from '../../lib/auth';
import { decorate } from '../../lib/pricing';
import { arrivalUnits } from '../../lib/arrivals';
import { CONDITIONS } from '../../lib/constants';
import ProductCard from '../../components/ProductCard';
import { groupByModel, readyFirst } from '../../lib/group-units';

export const dynamic = 'force-dynamic';

export const metadata = {
  alternates: { canonical: '/new-arrivals' },
  title: 'New Arrivals — New Scratch & Dent Appliances',
  description:
    'Just arrived at Bargain Bay: new scratch and dent appliances with a one-year warranty. Pickup, delivery & freight serving Pickering, Scarborough and the GTA.'
};

export default async function NewArrivalsPage() {
  const units = arrivalUnits(await decorate(await getAvailable(), await getSession()));
  return (
    <div>
      <section className="likenew-hero">
        <div>
          <span className="clearance-kicker">New arrivals</span>
          <h1>Brand new. Scratch &amp; dent prices.</h1>
          <p>{CONDITIONS['New Scratch & Dent']} Each is backed by a <b>one-year warranty</b>.</p>
        </div>
      </section>
      {units.length === 0 ? (
        <div className="panel" style={{ marginTop: 18, fontSize: 15, color: 'var(--muted)' }}>
          Nothing from this delivery is left — <a href="/shop" style={{ textDecoration: 'underline' }}>browse the full catalogue</a>.
        </div>
      ) : (
        <div className="grid" style={{ marginTop: 14 }}>
          {readyFirst(groupByModel(units)).map((g) => <ProductCard key={g.rep.id} unit={g.rep} count={g.count} />)}
        </div>
      )}
    </div>
  );
}
