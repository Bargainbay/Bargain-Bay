import { getAvailable } from '../../lib/inventory';
import { getSession } from '../../lib/auth';
import { decorate } from '../../lib/pricing';
import { liveBundles } from '../../lib/bundles';
import { money, productPath, WARRANTY_SUMMARY } from '../../lib/constants';
import AddBundleButton from '../../components/AddBundleButton';
import { fits, PEDESTAL_PCT } from '../../lib/pedestal-rules';

// A washer and a dryer (plus pedestals, if any) and nothing else.
function isLaundrySet(b) {
  const cats = b.units.map((u) => u.category);
  return cats.includes('Washer') && cats.includes('Dryer')
    && cats.every((c) => ['Washer', 'Dryer', 'Laundry Pedestal'].includes(c));
}

// Washer & dryer sets get their own section; the rest are 2-piece first.
// Cheapest first inside each section.
function sections(bundles, laundryOnly) {
  const m = new Map();
  for (const b of [...bundles].sort((x, y) => x.units.length - y.units.length || x.price - y.price)) {
    const laundry = isLaundrySet(b);
    if (laundryOnly && !laundry) continue;
    const name = laundry ? 'Washer & Dryer Sets' : `${b.units.length}-piece packages`;
    if (!m.has(name)) m.set(name, []);
    m.get(name).push(b);
  }
  return [...m].sort(([a], [b]) => (b === 'Washer & Dryer Sets') - (a === 'Washer & Dryer Sets'));
}

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Appliance Packages — Washer & Dryer Pairs and Kitchen Bundles',
  description: `Buy appliances together and save: washer and dryer pairs, whole-kitchen packages. Every unit tested with a ${WARRANTY_SUMMARY}.`,
  alternates: { canonical: '/bundles' }
};

export default async function BundlesPage({ searchParams }) {
  const laundryOnly = (await searchParams)?.type === 'washer-dryer';
  const session = await getSession();
  const units = await decorate(await getAvailable(), session).catch(() => []);
  const bundles = await liveBundles(units);
  const shown = sections(bundles, laundryOnly);
  return (
    <div>
      <h1 style={{ color: 'var(--charcoal)' }}>{laundryOnly ? 'Washer & Dryer Sets' : 'Packages — buy together, save more'}</h1>
      <p style={{ color: 'var(--muted)', maxWidth: 640 }}>
        {laundryOnly ? 'Matched washer and dryer pairs at one price.' : 'Matched pairs and whole-room sets at one package price.'} Each unit is tested with a {WARRANTY_SUMMARY}.
        {laundryOnly && <> <a href="/bundles" style={{ textDecoration: 'underline' }}>See all packages</a>.</>}
      </p>
      <a href="/bundle" className="clearance-banner likenew-banner">
        <span className="clearance-banner-txt">
          <strong>Bundle &amp; Save — build your own package</strong>
          <span className="clearance-banner-sub">Pick the appliances you want and save more with every piece you add.</span>
        </span>
        <span className="clearance-banner-cta">Start building →</span>
      </a>
      {!shown.length && <p>No {laundryOnly ? 'washer and dryer sets' : 'packages'} right now — check back soon, or <a href="/bundle">ask for a custom package price</a>.</p>}
      {shown.map(([name, list]) => (
        <section key={name}>
          {!laundryOnly && <h2 style={{ color: 'var(--charcoal)', margin: '24px 0 10px' }}>{name}</h2>}
          <div className="grid">
            {list.map((b) => (
              <div key={b.id} id={`package-${b.id}`} className="card" style={{ scrollMarginTop: 90 }}>
                <span className="off-badge">Save {money(b.retailSave)}</span>
                <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.min(b.units.length, 3)}, 1fr)`, gap: b.units.length === 2 ? 6 : 4, padding: '40px 8px 8px', background: '#fff' }}>
                  {b.units.map((u, i) => (
                    <a key={u.id} href={productPath(u)}>
                      {/* Trimmed, standing on one floor line, and a pair meets in the middle. */}
                      <img src={`/api/package-photo?sku=${encodeURIComponent(u.id)}`} alt={u.title || `${u.make} ${u.model}`} loading="lazy"
                        style={{ width: '100%', height: 150, objectFit: 'contain', display: 'block', objectPosition: b.units.length === 2 ? `${i === 0 ? 'right' : 'left'} bottom` : 'center bottom' }} />
                    </a>
                  ))}
                </div>
                <div className="card-body">
                  <div className="card-title">{b.title}</div>
                  {b.blurb && <div className="card-model">{b.blurb}</div>}
                  <ul style={{ paddingLeft: 18, margin: '8px 0', fontSize: 14 }}>
                    {b.units.map((u) => (
                      <li key={u.id}><a href={productPath(u)}>{u.title || `${u.make} ${u.model}`}</a> <span style={{ color: 'var(--muted)' }}>{u.condition}</span></li>
                    ))}
                  </ul>
                  <div className="price-row">
                    <span className="price">{money(b.price)}</span>
                    <span style={{ color: 'var(--muted)', fontSize: 13 }}>+ HST</span>
                    <span style={{ color: 'var(--muted)', fontSize: 13 }}>Retail</span> <span className="compare">{money(b.retail)}</span>
                  </div>
                  {(() => {
                    const ped = isLaundrySet(b) && units.find((x) => !b.skus.includes(x.id) && b.units.some((u) => fits(x, u)));
                    return ped ? <a href={productPath(ped)} style={{ fontSize: 13, textDecoration: 'underline' }}>Add a matching pedestal and save {PEDESTAL_PCT}% on it</a> : null;
                  })()}
                  <div style={{ marginTop: 'auto', paddingTop: 8 }}><AddBundleButton skus={b.skus} /></div>
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
