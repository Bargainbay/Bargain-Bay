import { getAvailable } from '../lib/inventory';
import { decorate, resolvePrices } from '../lib/pricing';
import { pedestalDiscount } from '../lib/pedestals';
import { applianceFamily, pedestalFamily, fits, PEDESTAL_PCT } from '../lib/pedestal-rules';
import { money, productPath, round2 } from '../lib/constants';
import AddPedestalButton from './AddPedestalButton';

// On a washer or dryer: the pedestals in stock that fit it, at the saving checkout
// will apply. On a pedestal: what it fits. Shows nothing when there is nothing to offer.
export default async function PedestalOffer({ unit, session }) {
  const isPedestal = !!pedestalFamily(unit);
  if (!isPedestal && !applianceFamily(unit)) return null;
  const stock = await getAvailable().catch(() => []);

  if (isPedestal) {
    const seen = new Set();
    const goesWith = (await decorate(stock.filter((x) => fits(unit, x)), session))
      .filter((x) => !seen.has(x.model) && seen.add(x.model))
      .sort((a, b) => a.price - b.price).slice(0, 6);
    if (!goesWith.length) return null;
    return (
      <div className="panel" style={{ margin: '16px 0' }}>
        <h3 style={{ marginTop: 0 }}>Save {PEDESTAL_PCT}% on this pedestal when you buy it with a washer or dryer it fits</h3>
        <ul style={{ paddingLeft: 18, margin: 0 }}>
          {goesWith.map((x) => (
            <li key={x.id}><a href={productPath(x)} style={{ textDecoration: 'underline' }}>{x.title || `${x.make} ${x.model}`}</a> — {money(x.price)}</li>
          ))}
        </ul>
      </div>
    );
  }

  const mine = stock.find((x) => x.id === unit.id) || unit;
  const peds = stock.filter((x) => fits(x, unit));
  if (!peds.length) return null;
  const priced = await resolvePrices([mine, ...peds], session);
  const shown = await decorate(peds, session);
  const seen = new Set();
  const offers = [];
  for (const p of shown.sort((a, b) => a.price - b.price)) {
    if (seen.has(p.model)) continue;
    const raw = peds.find((x) => x.id === p.id);
    const { discount } = await pedestalDiscount([mine, raw], priced);
    if (!(discount > 0)) continue;
    seen.add(p.model);
    offers.push({ ...p, now: round2(p.price - discount) });
  }
  if (!offers.length) return null;
  return (
    <div className="panel" style={{ margin: '16px 0' }}>
      <h3 style={{ marginTop: 0 }}>Add a matching pedestal and save {PEDESTAL_PCT}% on it</h3>
      {offers.slice(0, 4).map((p) => (
        <div key={p.id} style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', padding: '8px 0' }}>
          <img src={p.image} alt="" loading="lazy" style={{ width: 64, height: 64, objectFit: 'contain' }} />
          <a href={productPath(p)} style={{ flex: '1 1 200px' }}>{p.title || `${p.make} ${p.model}`}</a>
          <span><b>{money(p.now)}</b> <span className="compare">{money(p.price)}</span></span>
          <AddPedestalButton sku={p.id} />
        </div>
      ))}
    </div>
  );
}
