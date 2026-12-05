import { money, pctOff, productPath } from '../lib/constants';
import ConditionPill from './ConditionPill';
import AddToCartButton from './AddToCartButton';
import { partnerOf } from '../lib/set-only';

// Server-safe card; the add-to-cart button inside is a client component.
// When `count` > 1 the card represents a model group: it shows the cheapest
// unit, a "N available" badge, "from" pricing, and links to that unit's page
// (where the other units of the model are listed) instead of an add-to-cart.
// Cards show the name up to the first comma ("…French Door Refrigerator, 29.3 Cu. Ft. …" is spec text the
// product page carries in full); the full title stays on hover and in alt text.
function shortTitle(t) {
  const i = t.indexOf(',');
  return i >= 25 ? t.slice(0, i) : t;
}

export default function ProductCard({ unit, count = 1 }) {
  const grouped = count > 1;
  const off = pctOff(unit.price, unit.compareAt);
  const href = productPath(unit.id);
  const name = unit.title || `${unit.make} ${unit.model}`;
  return (
    <div className={'card' + (unit.onClearance ? ' card-clearance' : '')}>
      {unit.comingSoon
        ? <span className="clearance-badge soon-badge">Coming soon</span>
        : unit.onClearance
        ? (/black friday/i.test(unit.clearanceNote || '')
          ? <span className="clearance-badge bf-badge">Cyber Monday Deal</span>
          : <span className="clearance-badge">Clearance</span>)
        : off > 0 && <span className="off-badge">{off}% off</span>}
      {/* Shown only while the holiday look is on (app/christmas.css). Our own stock only: we don't set a seller's price. */}
      {!unit.vendor && !unit.vesta && <span className="season-banner">Holiday season price</span>}
      <a href={href} className="thumb">
        <img src={unit.image} alt={name} loading="lazy" />
        {/* Inside the tile, so "bottom-left" means the photo's, not the card's (where the button is). */}
        {grouped && <span className="count-badge">{count} available</span>}
      </a>
      <div className="card-body">
        <ConditionPill condition={unit.condition} />
        <a href={href} className="card-title" title={name}>{shortTitle(name)}</a>
        <div className="card-model">{unit.make} · {unit.model}</div>
        {unit.vendor && <div className="sold-by">Sold by <b>{unit.vendor.name}</b></div>}
        <div className="price-row">
          {grouped && <span className="from-label">from</span>}
          <span className={'price' + (unit.onClearance ? ' price-clearance' : '') + (unit.isMemberPrice ? ' price-member' : '')}>{money(unit.price)}</span>
          {!grouped && unit.compareAt > unit.price && <span className="compare">{money(unit.compareAt)}</span>}
          {!grouped && unit.compareAt > unit.price && <span className="save-tag">{off >= 40 ? `${off}% off` : `Save ${money(Math.round(unit.compareAt - unit.price)).replace(/\.00$/, '')}`}</span>}
        </div>
        {partnerOf(unit.id) && <div className="member-tag">Sold only as a washer &amp; dryer set</div>}
        {unit.isMemberPrice && <div className="member-tag">Member price</div>}
        <div style={{ marginTop: 'auto', paddingTop: 8 }}>
          {grouped
            ? <a className="btn block" href={href}>View {count} units →</a>
            : (unit.vendor || unit.vesta) && !unit.orderable
              ? <a className="btn block" href={href}>View details →</a>
              : <AddToCartButton sku={unit.id} small price={unit.price} name={name} label={unit.comingSoon ? 'Pre-order' : partnerOf(unit.id) ? 'Add set to cart' : undefined} />}
        </div>
      </div>
    </div>
  );
}
