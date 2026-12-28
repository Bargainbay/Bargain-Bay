'use client';
import { useEffect, useState, useRef } from 'react';
import { getCart, removeFromCart, clearCart, onCartChange } from '../../lib/cart';
import { money, round2, HST_RATE, DELIVERY_FEE, PICKUP_ADDRESS, ETRANSFER_EMAIL, CARD_MAX_ONLINE } from '../../lib/constants';
import { priceAddons } from '../../lib/addons';
import { deliveryTotal, freeDeliveryApplies, freeDeliveryOver, freeDeliveryKm, DELIVERY_ZONES } from '../../lib/delivery-zones';
import DeliveryScope from '../../components/DeliveryScope';
import CheckoutAddOns from '../../components/CheckoutAddOns';
import { shipmentCount, notPickable } from '../../lib/marketplace-rules';
import { loadGoogleMaps, placesReady, mapsKey } from '../../lib/maps';
import { readCartOffer } from '../../components/CartOfferBar';
import { CART_OFFER_KEY, CART_OFFER_EVENT } from '../../lib/cart-offer-rules';
import HoneypotField from '../../components/HoneypotField';
import MarketingOptIn, { CONSENT_TEXT } from '../../components/MarketingOptIn';
import SmsOptIn from '../../components/SmsOptIn';
import { initiateCheckout, newEventId } from '../../lib/fpixel';
import { gaOrderPlaced, gaUserData } from '../../lib/gtag';
import { isFinalSale, DOA_REPORT_HOURS } from '../../lib/return-rules';
import { PREORDER_TERMS } from '../../lib/coming-soon-rules';

export default function CheckoutClient({ catalog, session, prefill, addonOverrides = {}, cardOn = false }) {
  const [skus, setSkus] = useState(null);
  const [addonSel, setAddonSel] = useState({});
  // Delivery priced by distance from Pickering: asked of the server once the address is filled in.
  // Display only — /api/checkout prices it again from the address.
  const [zone, setZone] = useState(null);       // { fee, label, verified } for the address now typed
  const [zoneBusy, setZoneBusy] = useState(false);
  const [form, setForm] = useState({
    name: session?.name || prefill?.name || '',
    email: session?.email || '',
    phone: prefill?.phone || '',
    deliveryMethod: 'pickup',
    address: prefill?.address || '', city: prefill?.city || '', postal: prefill?.postal || '',
    paymentMethod: 'etransfer',
    password: '',
    // Honeypot — stays '' for every real customer and rides along in the POST
    // body via the {...form} spread in submit().
    website: '',
    marketingOptIn: false,
    smsOptIn: false
  });
  const [error, setError] = useState('');
  // Required when the order holds a final sale item: they have to have seen it before they buy.
  const [finalOk, setFinalOk] = useState(false);
  const [busy, setBusy] = useState(false);
  // Promo code. `applied` is what the server said the code is worth; it is only
  // ever a preview — /api/checkout recomputes the discount from its own prices,
  // so a stale figure here can't turn into a stale figure on the order.
  const [promo, setPromo] = useState('');
  const [applied, setApplied] = useState(null);
  const [promoMsg, setPromoMsg] = useState('');
  const [promoBusy, setPromoBusy] = useState(false);
  // Store credit: a transferable code worth a dollar balance. Like the promo it is only a
  // preview here; /api/checkout takes the real amount off the code itself.
  const [credit, setCredit] = useState('');
  const [creditApplied, setCreditApplied] = useState(null);
  const [creditMsg, setCreditMsg] = useState('');
  const [creditBusy, setCreditBusy] = useState(false);
  const acDone = useRef(false);
  // An automatic promotion the cart qualifies for (no code typed). Only a
  // preview: /api/checkout works the real figure out again.
  const [auto, setAuto] = useState(null);
  // What the 30-minute cart offer takes off (preview only; /api/checkout decides).
  const [offerOff, setOfferOff] = useState(0);

  useEffect(() => {
    setSkus(getCart());
    return onCartChange(setSkus);
  }, []);

  // Somebody arrived through an affiliate's link (components/RefCapture.jsx remembers it for 30
  // days): try their code once, as if the shopper had typed it. A code that does not hold is
  // dropped without a word - the shopper never asked for it.
  const refTried = useRef(false);
  useEffect(() => {
    if (refTried.current || !skus || skus.length === 0) return;
    refTried.current = true;
    let code = '';
    try {
      const r = JSON.parse(localStorage.getItem('bb_ref') || 'null');
      if (r && r.code && Date.now() - r.at < 30 * 86400000) code = String(r.code);
    } catch { /* storage blocked: no referral */ }
    if (!code) return;
    fetch('/api/coupon', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, skus }) })
      .then((res) => res.json())
      .then((d) => { if (d && d.ok && d.code) { setPromo(code); setApplied({ code: d.code, discount: Number(d.discount) || 0, label: d.label }); } })
      .catch(() => {});
  }, [skus]);

  useEffect(() => {
    if (!skus || skus.length === 0) { setAuto(null); return undefined; }
    let live = true;
    fetch('/api/coupon', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto: true, skus, email: form.email })
    })
      .then((r) => r.json())
      .then((d) => { if (live) setAuto(d && d.ok && d.auto ? { auto: true, code: d.code, discount: Number(d.discount) || 0, label: d.label, capped: !!d.capped } : null); })
      .catch(() => { if (live) setAuto(null); });
    return () => { live = false; };
  }, [skus, form.email]);

  // InitiateCheckout, once per visit, when there is something in the cart. The
  // helper in lib/fpixel.js existed and nothing called it, so Meta never saw a
  // checkout start — which is also why it could not optimise past Add to cart.
  const checkoutTracked = useRef(false);
  useEffect(() => {
    if (checkoutTracked.current || !skus || skus.length === 0) return;
    const items = skus.map((sku) => catalog.find((u) => u.id === sku)).filter(Boolean);
    if (items.length === 0) return;
    checkoutTracked.current = true;
    initiateCheckout({
      ids: items.map((u) => u.id),
      value: round2(items.reduce((a, u) => a + Number(u.price), 0)),
      numItems: items.length
    }, newEventId());
  }, [skus, catalog]);

  // Google Places autocomplete on the delivery street address (same pattern as
  // the admin invoice form): attach on first focus, poll until Places is
  // actually ready. No-op without NEXT_PUBLIC_GOOGLE_MAPS_API_KEY.
  async function attachAutocomplete(e) {
    if (acDone.current || !mapsKey()) return;
    const input = e.currentTarget;
    await loadGoogleMaps();
    const places = await placesReady();
    if (acDone.current || !places || !input) return;
    acDone.current = true;
    try {
      const ac = new places.Autocomplete(input, {
        componentRestrictions: { country: 'ca' },
        fields: ['address_components'],
        types: ['address']
      });
      ac.addListener('place_changed', () => {
        const comps = ac.getPlace()?.address_components || [];
        const get = (type, short) => comps.find((c) => c.types.includes(type))?.[short ? 'short_name' : 'long_name'] || '';
        const street = [get('street_number'), get('route')].filter(Boolean).join(' ');
        const town = get('locality') || get('postal_town') || get('sublocality_level_1') || '';
        const code = get('postal_code', true);
        setForm((f) => ({ ...f, address: street || f.address, city: town || f.city, postal: code || f.postal }));
      });
    } catch { acDone.current = false; }
  }

  const wantsDelivery = form.deliveryMethod === 'delivery' || (skus || []).some((sku) => notPickable(catalog.find((u) => u.id === sku)));
  useEffect(() => {
    if (!wantsDelivery || !form.address.trim() || !form.city.trim()) { setZone(null); return undefined; }
    let live = true;
    setZoneBusy(true);
    const t = setTimeout(async () => {
      try {
        const res = await fetch('/api/delivery-quote', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ address: form.address, city: form.city, postal: form.postal })
        });
        const j = await res.json().catch(() => ({}));
        if (live) setZone(res.ok && j.ok ? { fee: j.fee, label: j.label, verified: j.verified } : null);
      } catch { if (live) setZone(null); } finally { if (live) setZoneBusy(false); }
    }, 600);
    return () => { live = false; clearTimeout(t); };
  }, [wantsDelivery, form.address, form.city, form.postal]);

  const offerBase = Math.max(Number(applied?.discount) || 0, Number(auto?.discount) || 0);
  useEffect(() => {
    let live = true;
    let timer;
    const load = () => {
      clearTimeout(timer);
      const o = readCartOffer();
      if (!o || !skus || !skus.length) { setOfferOff(0); return; }
      timer = setTimeout(load, Math.max(1000, o.until - Date.now() + 500));
      fetch('/api/cart-offer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: o.id, t: o.t, skus, otherDiscount: offerBase }) })
        .then((r) => r.json())
        .then((d) => { if (live) setOfferOff(d && d.ok ? Number(d.discount) || 0 : 0); })
        .catch(() => {});
    };
    load();
    window.addEventListener(CART_OFFER_EVENT, load);
    return () => { live = false; clearTimeout(timer); window.removeEventListener(CART_OFFER_EVENT, load); };
  }, [skus, offerBase]);

  if (skus === null) return <p>Loading checkout…</p>;

  const items = skus.map((sku) => catalog.find((u) => u.id === sku)).filter(Boolean);
  if (items.length === 0) {
    return (
      <div style={{ textAlign: 'center', padding: '60px 0' }}>
        <h1 style={{ color: 'var(--charcoal)' }}>Nothing to check out</h1>
        <a href="/shop" className="btn accent">Browse inventory</a>
      </div>
    );
  }

  // A seller's unit that is not in our building (collected by our crew, or shipped by the seller)
  // cannot be picked up at the warehouse, so those carts are delivery-only. Each separate shipment
  // — everything WE move is one, and each self-shipping seller is another — carries its own fee.
  const mustDeliver = items.some(notPickable);
  const method = mustDeliver ? 'delivery' : form.deliveryMethod;
  const shipments = Math.max(1, shipmentCount(items));
  // Sellers who ship their own unit are given the customer's contact details (Marketplace Terms), so the
  // customer is told here, at the moment they agree to buy — not only on a policy page.
  const sellerShips = [...new Set(items.filter((u) => u.marketplace && u.lane === 'C').map((u) => u.vendor?.name).filter(Boolean))];
  // Until the address is measured, show the lowest zone fee; the line says so.
  const zoneFee = zone ? zone.fee : DELIVERY_ZONES[0].fee;
  const subtotal = round2(items.reduce((a, u) => a + Number(u.price), 0));
  // A typed code and an automatic promotion never stack; the shopper gets the
  // better one, exactly as the server will decide.
  const shown = applied && (!auto || applied.discount >= auto.discount) ? applied : auto;
  const mainOff = shown ? Math.min(shown.discount, subtotal) : 0;
  const discount = round2(Math.min(mainOff + offerOff, subtotal));
  // "Sold for" is after the discount, spread over the units, exactly as the invoice judges it.
  const paidShare = subtotal > 0 ? (subtotal - discount) / subtotal : 1;
  const isFinal = (u) => isFinalSale(Number(u.price) * paidShare, u.compareAt, u.id);
  const freeShip = method === 'delivery' && freeDeliveryApplies(round2(Math.max(0, subtotal - discount)), zone || { zone: 'A' });
  const delivery = method === 'delivery' ? deliveryTotal(items, zoneFee, DELIVERY_FEE, { free: freeShip }).total : 0;
  // Installation / haul-away add-ons: only on a delivery order; the server prices them again.
  const addons = priceAddons(addonSel, items, { deliveryMethod: method, priceOverrides: addonOverrides });
  const hst = round2((subtotal - discount + addons.total + delivery) * HST_RATE);
  const total = round2(subtotal - discount + addons.total + delivery + hst);
  const creditUsed = creditApplied ? round2(Math.min(creditApplied.balance, total)) : 0;
  const dueNow = round2(total - creditUsed);
  const cardAllowed = cardOn && total <= CARD_MAX_ONLINE;
  const payBy = form.paymentMethod === 'card' && !cardAllowed ? 'etransfer' : form.paymentMethod;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function applyCredit() {
    setCreditBusy(true); setCreditMsg('');
    try {
      const res = await fetch('/api/store-credit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: credit }) });
      const d = await res.json();
      if (res.ok && d.ok) { setCreditApplied({ code: d.code, balance: Number(d.balance) || 0 }); setCredit(''); }
      else setCreditMsg(d.error || 'That code didn’t work.');
    } catch { setCreditMsg('Couldn’t check that code. Please try again.'); }
    finally { setCreditBusy(false); }
  }

  async function applyPromo() {
    const code = promo.trim();
    if (!code) { setPromoMsg('Enter a promo code.'); return; }
    setPromoBusy(true); setPromoMsg('');
    try {
      const res = await fetch('/api/coupon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, skus, email: form.email })
      });
      const d = await res.json();
      if (!d.ok) { setApplied(null); setPromoMsg(d.error || 'That code isn’t valid.'); return; }
      setApplied({ code: d.code, discount: Number(d.discount) || 0, label: d.label });
      setPromoMsg('');
    } catch {
      setPromoMsg('Couldn’t check that code — please try again.');
    } finally {
      setPromoBusy(false);
    }
  }

  function clearPromo() {
    setApplied(null); setPromo(''); setPromoMsg('');
  }

  const readCardRetry = () => {
    try { return JSON.parse(sessionStorage.getItem('bb_card_retry') || 'null'); } catch { return null; }
  };

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          skus, ...form, cartOffer: readCartOffer(), deliveryMethod: method,
          cardRetry: readCardRetry(),
          paymentMethod: payBy,
          addons: addons.lines.map((l) => ({ sku: l.sku, key: l.key })),
          couponCode: applied ? applied.code : '',
          storeCreditCode: creditApplied ? creditApplied.code : '',
          // The sentence they were actually shown travels with the tick. That
          // wording is what makes the consent record proof of anything.
          marketingOptInText: form.marketingOptIn ? CONSENT_TEXT : ''
        })
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.offerGone) { localStorage.removeItem(CART_OFFER_KEY); window.dispatchEvent(new Event(CART_OFFER_EVENT)); }
        if (res.status === 409 && Array.isArray(data.unavailable)) {
          data.unavailable.forEach((sku) => removeFromCart(sku));
          setError(data.error || 'Some items just sold and were removed from your cart.');
        } else {
          setError(data.error || 'Checkout failed. Please try again.');
        }
        return;
      }
      // The server has the final say on the code. If it dropped it, the order
      // still stands — say so rather than sending them on believing otherwise.
      if (applied && data.couponError) {
        setApplied(null);
        setError(`${data.couponError} Your order was placed at full price — check the summary before you send payment.`);
      }
      // A card buyer keeps the cart until Clover says paid (the order page clears it).
      if (data.url) {
        try { sessionStorage.setItem('bb_card_retry', JSON.stringify(data.cardRetry)); } catch {}
      } else clearCart();
      if (data.orderNumber) { localStorage.removeItem(CART_OFFER_KEY); window.dispatchEvent(new Event(CART_OFFER_EVENT)); }
      gaUserData({ email: form.email, phone: form.phone });
      gaOrderPlaced({ orderNumber: data.orderNumber, value: data.total });
      window.location.href = data.url || data.orderUrl;
    } catch {
      setError('Network error — please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h1 style={{ color: 'var(--charcoal)' }}>Checkout</h1>
      <form onSubmit={submit}>
        <HoneypotField value={form.website} onChange={set('website')} />
        <div className="checkout-layout">
          <div>
            <div className="panel">
              <h2>Contact info</h2>
              <div className="form-2col">
                <div className="field">
                  <label htmlFor="co-name">Full name</label>
                  <input id="co-name" required autoComplete="name" value={form.name} onChange={set('name')} />
                </div>
                <div className="field">
                  <label htmlFor="co-phone">Phone</label>
                  <input id="co-phone" type="tel" required autoComplete="tel" value={form.phone} onChange={set('phone')} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="co-email">Email</label>
                <input id="co-email" type="email" required autoComplete="email" value={form.email} onChange={set('email')} disabled={!!session} />
                {session && <div className="hint">Logged in as {session.email}</div>}
              </div>
              <MarketingOptIn
                id="co-marketing"
                checked={form.marketingOptIn}
                onChange={(v) => setForm((f) => ({ ...f, marketingOptIn: v }))}
              />
              <SmsOptIn
                id="co-sms"
                checked={form.smsOptIn}
                onChange={(v) => setForm((f) => ({ ...f, smsOptIn: v }))}
              />
              {!session && (
                <div className="field" style={{ background: '#f4f7fc', borderRadius: 10, padding: '12px 14px' }}>
                  <label htmlFor="co-pass">Create an account to track your order <span style={{ fontWeight: 400, color: 'var(--muted)' }}>(optional)</span></label>
                  <input id="co-pass" type="password" minLength={8} autoComplete="new-password" placeholder="Choose a password (8+ characters)" value={form.password} onChange={set('password')} />
                  <div className="hint">Leave blank to check out as a guest — we&apos;ll email you a tracking link either way.</div>
                </div>
              )}
            </div>

            <div className="panel">
              <h2>Pickup or delivery</h2>
              <label className={'radio-card' + (method === 'pickup' ? ' active' : '')}>
                <input type="radio" name="deliveryMethod" value="pickup" disabled={mustDeliver} checked={method === 'pickup'} onChange={() => setForm((f) => ({ ...f, deliveryMethod: 'pickup' }))} />
                <span>
                  <b>Warehouse pickup — Free</b>
                  <span className="sub" style={{ display: 'block' }}>{mustDeliver
                    ? 'Not available for this cart — an item is with one of our marketplace sellers, so it has to be delivered.'
                    : <>{PICKUP_ADDRESS}. By appointment — we&apos;ll email you to schedule.</>}</span>
                </span>
              </label>
              <label className={'radio-card' + (method === 'delivery' ? ' active' : '')}>
                <input type="radio" name="deliveryMethod" value="delivery" checked={method === 'delivery'} onChange={() => setForm((f) => ({ ...f, deliveryMethod: 'delivery', paymentMethod: f.paymentMethod === 'in_person' ? 'etransfer' : f.paymentMethod }))} />
                <span>
                  <b>Delivery — {freeShip ? `FREE over ${money(freeDeliveryOver(zone || { zone: 'A' }))}${zone ? '' : ` within ${freeDeliveryKm({ zone: 'A' })} km`}` : zone ? `${money(zone.fee)} · ${zone.label}` : zoneBusy ? 'pricing your address…' : `from ${money(DELIVERY_ZONES[0].fee)}, priced by distance`}{shipments > 1 ? ` (+ ${money(DELIVERY_FEE)} per seller shipment)` : ''}</b>
                  <span className="sub" style={{ display: 'block' }}>Priced by driving distance from our Pickering warehouse once you enter your address. Room-of-choice delivery. Installation, haul-away and door removal are extra.</span>
                </span>
              </label>
              {method === 'delivery' && <DeliveryScope />}
              {method === 'delivery' && <CheckoutAddOns items={items} selection={addonSel} onChange={setAddonSel} priceOverrides={addonOverrides} />}
              {method === 'delivery' && (
                <div style={{ marginTop: 12 }}>
                  <div className="field">
                    <label htmlFor="co-addr">Street address</label>
                    <input id="co-addr" required autoComplete="off" onFocus={attachAutocomplete}
                      placeholder={mapsKey() ? 'Start typing your address…' : undefined}
                      value={form.address} onChange={set('address')} />
                  </div>
                  <div className="form-2col">
                    <div className="field">
                      <label htmlFor="co-city">City</label>
                      <input id="co-city" required autoComplete="address-level2" value={form.city} onChange={set('city')} />
                    </div>
                    <div className="field">
                      <label htmlFor="co-postal">Postal code</label>
                      <input id="co-postal" required autoComplete="postal-code" value={form.postal} onChange={set('postal')} />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {(
              <div className="panel">
                <h2>How you&apos;ll pay</h2>
                <p className="hint" style={{ marginTop: 0 }}>
                  {cardOn && !cardAllowed
                    ? `Card payment online is for orders up to $${CARD_MAX_ONLINE.toLocaleString('en-CA')}. Pay this one by Interac e-transfer.`
                    : cardOn
                    ? 'Pay by Interac e-transfer with no extra fees, or pay by card.'
                    : <>We&apos;re not taking card payments online right now. Place your order and pay by Interac e-transfer
                      {method === 'pickup' ? ' (or in person at pickup)' : ''} — we hold your unit for 24 hours
                      while we confirm payment.</>}
                </p>
                <label className={'radio-card' + (payBy === 'etransfer' ? ' active' : '')}>
                  <input type="radio" name="paymentMethod" value="etransfer" checked={payBy === 'etransfer'} onChange={set('paymentMethod')} />
                  <span>
                    <b>Interac e-Transfer (recommended, no extra fees)</b>
                    <span className="sub" style={{ display: 'block' }}>
                      Send to <b>{ETRANSFER_EMAIL}</b> (auto-deposit — no security question). Put your order number in the message.
                    </span>
                  </span>
                </label>
                {cardAllowed && (
                  <label className={'radio-card' + (payBy === 'card' ? ' active' : '')}>
                    <input type="radio" name="paymentMethod" value="card" checked={payBy === 'card'} onChange={set('paymentMethod')} />
                    <span>
                      <b>Card, pay now</b>
                      <span className="sub" style={{ display: 'block' }}>
                        Secure payment page: <b>Bargain Bay, powered by RS Solutions</b>.
                      </span>
                    </span>
                  </label>
                )}
                {method === 'pickup' && (
                  <label className={'radio-card' + (payBy === 'in_person' ? ' active' : '')}>
                    <input type="radio" name="paymentMethod" value="in_person" checked={payBy === 'in_person'} onChange={set('paymentMethod')} />
                    <span>
                      <b>Pay on pickup</b>
                      <span className="sub" style={{ display: 'block' }}>
                        Cash, debit, or credit card in person when you pick up.
                      </span>
                    </span>
                  </label>
                )}
              </div>
            )}
          </div>

          <div className="summary-card">
            <h2 style={{ marginTop: 0, fontSize: 17, color: 'var(--charcoal)' }}>Order summary</h2>
            {items.map((u) => (
              <div className="summary-row" key={u.id}>
                <span style={{ paddingRight: 10 }}>
                  {u.make} {u.model}
                  {isFinal(u) && <span className="final-sale-tag">Final sale</span>}
                </span>
                <span>{money(u.price)}</span>
              </div>
            ))}
            <div className="summary-row" style={{ borderTop: '1px solid var(--line)', marginTop: 6, paddingTop: 10 }}>
              <span>Subtotal</span><span>{money(subtotal)}</span>
            </div>
            {offerOff > 0 && (
              <div className="summary-row" style={{ color: '#b3261e', fontWeight: 700 }}>
                <span>Extra 5% off (30-minute offer)</span><span>−{money(offerOff)}</span>
              </div>
            )}
            {mainOff > 0 && (
              <div className="summary-row">
                <span>{shown.auto ? 'Automatic discount' : `Promo ${shown.code}`}{shown.label ? ` (${shown.label})` : ''}</span><span>−{money(mainOff)}</span>
              </div>
            )}
            {addons.lines.map((l) => (
              <div className="summary-row" key={`${l.sku}-${l.key}`}>
                <span style={{ paddingRight: 10 }}>{l.description.replace(/ \([^)]*\)$/, '')}</span><span>{money(l.amount)}</span>
              </div>
            ))}
            <div className="summary-row"><span>{method === 'delivery' ? (zone && shipments === 1 ? `Delivery — ${zone.label}${freeShip ? ` — free over ${money(freeDeliveryOver(zone))}` : ''}` : 'Delivery') : 'Warehouse pickup'}</span><span>{delivery ? money(delivery) : 'Free'}</span></div>
            <div style={{ margin: '10px 0 4px' }}>
              {applied ? (
                <div className="hint" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                  <span><b>{applied.code}</b> applied — {applied.label}</span>
                  <button type="button" className="linkish" onClick={clearPromo}>Remove</button>
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input aria-label="Promo code" placeholder="Promo code" value={promo}
                      onChange={(e) => setPromo(e.target.value.toUpperCase())}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyPromo(); } }}
                      style={{ flex: 1, minWidth: 0, fontSize: 16, textTransform: 'uppercase' }} />
                    <button type="button" className="btn" disabled={promoBusy || !promo.trim()} onClick={applyPromo}>
                      {promoBusy ? '…' : 'Apply'}
                    </button>
                  </div>
                  {promoMsg && <div className="hint" style={{ color: 'var(--danger, #c0392b)', marginTop: 6 }}>{promoMsg}</div>}
                </>
              )}
            </div>
            <div className="summary-row"><span>HST (13%)</span><span>{money(hst)}</span></div>
            <div className="summary-row total"><span>Total (CAD)</span><span>{money(total)}</span></div>
            <div style={{ margin: '10px 0 4px' }}>
              {creditApplied ? (
                <div className="hint" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                  <span>Store credit <b>{creditApplied.code}</b> — {money(creditApplied.balance)} available</span>
                  <button type="button" className="linkish" onClick={() => setCreditApplied(null)}>Remove</button>
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input aria-label="Store credit code" placeholder="Store credit code" value={credit}
                      onChange={(e) => setCredit(e.target.value.toUpperCase())}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyCredit(); } }}
                      style={{ flex: 1, minWidth: 0, fontSize: 16, textTransform: 'uppercase' }} />
                    <button type="button" className="btn" disabled={creditBusy || !credit.trim()} onClick={applyCredit}>
                      {creditBusy ? '…' : 'Apply'}
                    </button>
                  </div>
                  {creditMsg && <div className="hint" style={{ color: 'var(--danger, #c0392b)', marginTop: 6 }}>{creditMsg}</div>}
                </>
              )}
            </div>
            {creditUsed > 0 && (
              <>
                <div className="summary-row"><span>Store credit applied</span><span>−{money(creditUsed)}</span></div>
                <div className="summary-row total"><span>{dueNow > 0 ? 'Left to pay' : 'Left to pay (nothing)'}</span><span>{money(dueNow)}</span></div>
              </>
            )}
            {error && <div className="error-box">{error}</div>}
            {items.some((u) => u.comingSoon) && (
              <div className="soon-box">
                <b>Pre-order:</b> {items.filter((u) => u.comingSoon).map((u) => `${u.make} ${u.model} (${u.comingSoon.label.toLowerCase()})`).join(', ')}. {PREORDER_TERMS}
              </div>
            )}
            {sellerShips.length > 0 && (
              <div className="hint" style={{ marginTop: 12, padding: 10, border: '1px solid var(--line, #ddd)', borderRadius: 8 }}>
                <b>Shipped by the seller.</b> {sellerShips.join(' and ')} ship{sellerShips.length === 1 ? 's' : ''} {sellerShips.length === 1 ? 'a unit in your order' : 'units in your order'} directly.
                By placing this order you agree that we give {sellerShips.length === 1 ? 'that seller' : 'those sellers'} your <b>name, delivery address, phone number and email address</b> so
                they can ship it and contact you about the delivery. They may use them only for this order and may not market to you.{' '}
                <a href="/marketplace/policies/marketplace-terms" target="_blank" rel="noreferrer">Details</a>
              </div>
            )}
            {items.some(isFinal) ? (
              <label className="final-sale-box" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', cursor: 'pointer' }}>
                <input type="checkbox" required checked={finalOk} onChange={(e) => setFinalOk(e.target.checked)} style={{ width: 'auto', marginTop: 3 }} />
                <span>
                  I understand items marked <b>Final sale</b> cannot be returned, refunded or exchanged. A unit that is
                  dead on arrival must be reported within {DOA_REPORT_HOURS} hours for an exchange. All refunds carry a
                  20% restocking fee. <a href="/policies/returns" target="_blank" rel="noreferrer">Returns policy</a>
                </span>
              </label>
            ) : (
              <div className="hint" style={{ marginTop: 12 }}>
                All refunds carry a 20% restocking fee. <a href="/policies/returns" target="_blank" rel="noreferrer">Returns policy</a>
              </div>
            )}
            <button className="btn accent block" style={{ marginTop: 14 }} disabled={busy}>
              {busy ? 'Placing order…' : payBy === 'card' ? 'Pay by card' : 'Place order'}
            </button>
            <div className="hint" style={{ marginTop: 10 }}>
              {payBy === 'card'
                ? 'Your unit is held for 30 minutes while you pay on the Bargain Bay, powered by RS Solutions page.'
                : payBy === 'etransfer'
                  ? <>After you place the order, send your e-transfer to <b>{ETRANSFER_EMAIL}</b> with your order number. We hold your unit until it arrives.</>
                  : <>We&apos;ll hold your unit and email you to arrange {method === 'delivery' ? 'delivery' : 'pickup'} — pay in person then.</>}
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
