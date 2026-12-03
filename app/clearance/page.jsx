import SmsSubscribe from '../../components/SmsSubscribe';
import { getAvailable } from '../../lib/inventory';
import { getSession } from '../../lib/auth';
import { decorate } from '../../lib/pricing';
import { money, REFURBISHED_WARRANTY_MONTHS, WARRANTY_SUMMARY } from '../../lib/constants';
import ProductCard from '../../components/ProductCard';
import { groupByModel, readyFirst } from '../../lib/group-units';

export const dynamic = 'force-dynamic';

export const metadata = {
  alternates: { canonical: '/clearance' },
  title: 'Clearance — Heavy Markdowns on Tested Appliances',
  description:
    `Clearance appliances at Bargain Bay — heavily marked-down tested units. Every clearance appliance is bench-tested and backed by our ${WARRANTY_SUMMARY}. While they last.`
};

export default async function ClearancePage() {
  const session = await getSession();
  const units = (await decorate(await getAvailable(), session)).filter((u) => u.onClearance);
  const totalSaved = units.reduce(
    (s, u) => s + Math.max(0, (u.compareAt || u.price) - u.price), 0
  );

  return (
    <div>
      <section className="clearance-hero">
        <div>
          <span className="clearance-kicker">Clearance</span>
          <h1>Final markdowns. While they last.</h1>
          <p>
            Heavily discounted tested appliances we&apos;re clearing out. Every unit is bench-tested and
            working, backed by our <b>one-year warranty</b> ({REFURBISHED_WARRANTY_MONTHS} months on refurbished units).
          </p>
        </div>
      </section>

      <SmsSubscribe where="clearance page" />

      {units.length === 0 ? (
        <div className="panel" style={{ marginTop: 18, fontSize: 15, color: 'var(--muted)' }}>
          No clearance units right now — check back soon, or <a href="/shop" style={{ textDecoration: 'underline' }}>browse the full catalogue</a>.
        </div>
      ) : (
        <>
          <div className="hint" style={{ margin: '14px 0' }}>
            {units.length} clearance {units.length === 1 ? 'unit' : 'units'} · {money(totalSaved)} in total savings off retail
          </div>
          <div className="grid">
            {readyFirst(groupByModel(units)).map((g) => <ProductCard key={g.rep.id} unit={g.rep} count={g.count} />)}
          </div>
        </>
      )}
    </div>
  );
}
