'use client';
import { useEffect, useState } from 'react';
import { getCart, removeFromCart, onCartChange } from '../../lib/cart';
import { productPath, money, round2, HST_RATE, DELIVERY_FEE } from '../../lib/constants';
import ConditionPill from '../../components/ConditionPill';
import { isFinalSale } from '../../lib/return-rules';
import { freeDeliveryLine } from '../../lib/delivery-zones';
import { PREORDER_TERMS } from '../../lib/coming-soon-rules';
import useBuildQuote from '../../components/useBuildQuote';
import SaveLadder from '../../components/SaveLadder';
import PairSuggestions from '../../components/PairSuggestions';

export default function CartClient({ catalog, member }) {
  const [skus, setSkus] = useState(null); // null = not hydrated yet
  const [gone, setGone] = useState([]); // SKUs that sold / got reserved since being added

  const [dropped, setDropped] = useState(0); // no longer listed at all, so taken out

  useEffect(() => {
    // A unit that sold and left the site can't be drawn, but the header still counted it.
    // An empty catalogue means the read failed, so nothing is removed then.
    const stale = catalog.length ? getCart().filter((sku) => !catalog.some((u) => u.id === sku)) : [];
    stale.forEach(removeFromCart);
    if (stale.length) setDropped(stale.length);
    const current = getCart();
    setSkus(current);
    if (current.length) {
      fetch(`/api/availability?skus=${encodeURIComponent(current.join(','))}`)
        .then((r) => (r.ok ? r.json() : { unavailable: [] }))
        .then((d) => setGone(Array.isArray(d.unavailable) ? d.unavailable : []))
        .catch(() => {});
    }
    return onCartChange(setSkus);
  }, [catalog]);

  // The discount the cart earns on its own (a package or automatic promotion); checkout decides again.
  const [auto, setAuto] = useState(null);
  const cartKey = (skus || []).join(',');
  useEffect(() => {
    if (!cartKey) { setAuto(null); return undefined; }
    let live = true;
    fetch('/api/coupon', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auto: true, skus: cartKey.split(',') }) })
      .then((r) => r.json())
      .then((d) => { if (live) setAuto(d?.ok && d.auto ? d : null); })
      .catch(() => { if (live) setAuto(null); });
    return () => { live = false; };
  }, [cartKey]);
  const build = useBuildQuote(skus);

  if (skus === null) return <p>Loading your cart…</p>;

  const items = skus.map((sku) => catalog.find((u) => u.id === sku)).filter(Boolean);
  const subtotal = round2(items.reduce((a, u) => a + Number(u.price), 0));
  const discount = Math.min(Number(auto?.discount) || 0, subtotal);
  const hst = round2((subtotal - discount) * HST_RATE);
  const total = round2(subtotal - discount + hst);

  const droppedNote = dropped > 0 && (
    <div className="error-box">
      {dropped === 1 ? 'An item in your cart is' : `${dropped} items in your cart are`} no longer available, so we removed {dropped === 1 ? 'it' : 'them'}.
    </div>
  );

  if (items.length === 0) {
    return (
      <div style={{ textAlign: 'center', padding: '60px 0' }}>
        {droppedNote}
        <h1 style={{ color: 'var(--charcoal)' }}>Your cart is empty</h1>
        <p style={{ color: 'var(--muted)' }}>See what is in stock today.</p>
        <a href="/shop" className="btn accent">Browse inventory</a>
      </div>
    );
  }

  return (
    <div>
      <h1 style={{ color: 'var(--charcoal)' }}>Your cart</h1>
      {droppedNote}
      {gone.some((g) => skus.includes(g)) && (
        <div className="error-box">
          Heads up — {gone.filter((g) => skus.includes(g)).length === 1 ? 'an item in your cart is' : 'some items in your cart are'} no
          longer available (sold or held by another checkout). Remove {gone.filter((g) => skus.includes(g)).length === 1 ? 'it' : 'them'} to continue.
        </div>
      )}
      {items.some((u) => u.comingSoon) && (
        <div className="soon-box"><b>Your cart has a pre-order.</b> {PREORDER_TERMS}</div>
      )}
      <div className="checkout-layout">
        <div>
          {items.map((u) => (
            <div className="cart-line" key={u.id}>
              <a href={productPath(u)} className="thumb">
                <img src={u.image} alt={u.title} />
              </a>
              <div>
                <a href={productPath(u)} style={{ fontWeight: 600 }}>
                  {u.title || `${u.make} ${u.model}`}
                </a>
                <div style={{ fontSize: 12.5, color: 'var(--muted)', margin: '2px 0 6px' }}>
                  {u.make} · {u.model} · qty 1
                </div>
                <ConditionPill condition={u.condition} />
                {u.comingSoon && <span className="pill" style={{ marginLeft: 6, background: '#1d4ed8', color: '#fff' }}>Pre-order · {u.comingSoon.label}</span>}
                {isFinalSale(u.price, u.compareAt, u.id) && <span className="final-sale-tag">Final sale — no refunds or exchanges</span>}
                {gone.includes(u.id) && <span className="pill sold" style={{ marginLeft: 6 }}>No longer available</span>}
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="price" style={{ fontSize: 16 }}>{money(u.price)}</div>
                <button className="btn danger" style={{ marginTop: 8, padding: '5px 10px', fontSize: 12.5 }} onClick={() => removeFromCart(u.id)}>
                  Remove
                </button>
              </div>
            </div>
          ))}
          {build?.suggestions?.length > 0 && (
            <div className="panel" style={{ marginTop: 18 }}>
              <h2>{build.rules.enabled && !build.memberPricing ? `Complete your ${build.room} and save more` : `Complete your ${build.room}`}</h2>
              {!build.memberPricing && <SaveLadder rules={build.rules} quote={build.quote} />}
              <PairSuggestions suggestions={build.suggestions} limit={3} perKind={2} />
              <a href="/bundle" className="btn block">Build your own package</a>
            </div>
          )}
        </div>
        <div className="summary-card">
          <div className="summary-row"><span>Subtotal ({items.length} item{items.length > 1 ? 's' : ''})</span><span>{money(subtotal)}</span></div>
          {discount > 0 && <div className="summary-row" style={{ color: 'var(--ok)' }}><span>{String(auto.code || '').startsWith('BU') ? 'Package saving' : 'Automatic discount'}</span><span>−{money(discount)}</span></div>}
          {discount > 0 && <div className="summary-row" style={{ fontWeight: 600 }}><span>Your price before tax</span><span>{money(round2(subtotal - discount))}</span></div>}
          <div className="summary-row"><span>HST (13%)</span><span>{money(hst)}</span></div>
          <div className="summary-row"><span>Pickup / delivery</span><span>chosen at checkout</span></div>
          <div className="summary-row total"><span>Total</span><span>{money(total)}</span></div>
          {member && <div className="hint" style={{ marginTop: 8, color: '#0B6B3A', fontWeight: 600 }}>✓ Reseller pricing applied</div>}
          <a href="/checkout" className="btn primary block" style={{ marginTop: 14 }}>Checkout</a>
          <div className="hint" style={{ marginTop: 10 }}>
            Free warehouse pickup, or delivery priced by distance from Pickering ({freeDeliveryLine()}; shown at checkout, plus HST).
          </div>
        </div>
      </div>
    </div>
  );
}
