'use client';
import { useEffect, useState } from 'react';
import { money, pctOff, PICKUP_ADDRESS, modelUrl, productPath, urlModel, publicSku } from '../lib/constants';
import { warrantyPhrase } from '../lib/specs';
import ConditionPill from './ConditionPill';
import AddToCartButton from './AddToCartButton';
import { partnerOf } from '../lib/set-only';
import MakeOffer from './MakeOffer';
import ProductGallery from './ProductGallery';
import { isFinalSale, DOA_REPORT_HOURS } from '../lib/return-rules';
import { CallLink, TextLink } from './ContactButtons';
import { GoogleRatingLine } from './GoogleReviews';
import { PREORDER_TERMS } from '../lib/coming-soon-rules';
import DeliveryCheck from './DeliveryCheck';

const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// Buy panel for a model that may have several identical in-stock units.
// `units` is every available unit of the same make+model (cheapest first),
// each already decorated for this viewer. Picking a unit swaps the photo,
// price, condition and Add-to-Cart live — no page reload — and rewrites the
// URL to the chosen unit so the page stays shareable/bookmarkable.
export default function ProductBuyPanel({ units, initialId, plainId, partners = {} }) {
  const [id, setId] = useState(initialId);
  const sel = units.find((u) => u.id === id) || units[0];
  const multi = units.length > 1;
  const off = pctOff(sel.price, sel.compareAt);
  const name = sel.title || `${sel.make} ${sel.model}`;

  // A set-only unit (lib/set-only.js): what it must be bought with, if that is still for sale.
  const needs = partnerOf(sel.id);
  const partner = needs ? partners[needs] : null;

  // The one buy button, shown in the column and again in the phone's pinned bar.
  const buy = sel.vesta && !sel.inStock
    ? <button className="btn block" disabled>Out of stock</button>
    : (sel.marketplace || sel.vesta) && !sel.orderable
    ? <button className="btn block" disabled>Ordering opens soon</button>
    : needs && !sel.sold && !partner
    ? <button className="btn block" disabled>Sold as a set — call us</button>
    : <AddToCartButton sku={sel.id} available={!sel.sold} price={sel.price} name={name} label={sel.comingSoon ? 'Pre-order · add to cart' : needs ? 'Add the set to cart' : undefined} />;

  // The address bar shows the model number; ?unit= stays only when it is needed
  // to bring back this particular unit.
  useEffect(() => {
    const url = new URL(window.location.href);
    url.pathname = modelUrl(sel);
    if (urlModel(sel) && sel.id !== plainId) url.searchParams.set('unit', publicSku(sel.id));
    else url.searchParams.delete('unit');
    if (url.href !== window.location.href) window.history.replaceState(null, '', url);
  }, [sel, plainId]);

  const choose = (u) => setId(u.id);

  // Stock photo first, then every real photograph of THIS unit: the ones the
  // sales floor took at intake (`photos`), then RS Ops's inspection set. Same
  // order rule the cards and the Meta feed follow.
  const slides = sel.vesta
    // Every photograph Vesta publishes for the product, in their order; none is "the actual unit".
    ? (sel.vestaImages || []).map((url, n) => ({ url, kind: 'vesta', label: `photo ${n + 1} of ${sel.vestaImages.length}` }))
    : [
    { url: sel.image, kind: 'stock', label: 'stock photo' },
    // The manufacturer's other angles, inside shots and feature close-ups of the model.
    ...(sel.stockPhotos || []).map((p, n) => ({ url: p.url, thumb: p.thumb, kind: 'stock', label: `stock photo ${n + 2}` })),
    // A vendor's own photographs of this exact unit, captioned as the seller's.
    ...(sel.vendorPhotos || []).map((p, n) => ({ url: p.url, kind: 'vendor', label: `photo ${n + 1}`, by: sel.vendor?.name })),
    ...(sel.photos || []).map((p, n) => ({ url: p.url, kind: 'own', label: `photo ${n + 1}` })),
    ...(sel.rsopsPhotos || []).map((p) => ({ url: p.url, kind: 'rsops', label: p.slot || 'inspection' }))
    ].filter((x, n, all) => x.url && all.findIndex((y) => y.url === x.url) === n);
  // The video of this exact unit sits right after the stock picture, so it is never buried behind the other angles.
  if (sel.video && !sel.vesta) slides.splice(Math.min(1, slides.length), 0, { url: sel.video.url, kind: 'video', label: 'video', thumb: sel.image });

  return (
    <div className="product-layout">
      <ProductGallery
        images={slides}
        alt={name}
        badge={sel.comingSoon ? <span className="clearance-badge soon-badge product-clearance-badge">Coming soon</span> : sel.onClearance ? (sel.bf ? <span className="clearance-badge bf-badge product-clearance-badge">Cyber Monday Deal</span> : <span className="clearance-badge product-clearance-badge">Clearance</span>) : null}
      />
      <div className="pl-info">
        {/* Phones show this block above the photos (globals.css). */}
        <div className="pl-head">
        <ConditionPill condition={sel.condition} />
        {sel.onClearance && <span className="pill clearance-pill" style={{ marginLeft: 8 }}>Clearance</span>}
        {sel.sold && <span className="pill sold" style={{ marginLeft: 8 }}>Sold / on hold</span>}
        {sel.comingSoon && <span className="pill" style={{ marginLeft: 8, background: '#1d4ed8', color: '#fff' }}>Coming soon</span>}
        <h1 style={{ margin: '10px 0 4px' }}>{name}</h1>
        <div style={{ color: 'var(--muted)', fontSize: 14 }}>{sel.category} · {sel.make}</div>
        {sel.vendor && (
          <div className="sold-by sold-by-lg">
            Sold by <a href={`/marketplace/v/${sel.vendor.slug}`}><b>{sel.vendor.name}</b></a>
            {sel.lane === 'C' ? ' · shipped by the seller' : ' · delivery arranged by Bargain Bay'}
          </div>
        )}

        <div className="price-row" style={{ margin: '14px 0 4px' }}>
          <span className={'product-price' + (sel.onClearance ? ' price-clearance' : '')}>{money(sel.price)}</span>
          {sel.compareAt > sel.price && <span className="compare" style={{ fontSize: 16 }}>{money(sel.compareAt)}</span>}
        </div>
        {needs && !sel.sold && (
          <div className="final-sale-note">
            <b>Sold only as a washer and dryer set.</b>{' '}
            {partner
              ? <><a href={productPath(partner.id)}>{partner.name}</a> is {money(partner.price)}. <b>Set total {money(sel.price + partner.price - partner.off)}</b> + HST{partner.off > 0 ? `, a ${money(partner.off)} package saving applied at checkout` : ''}.</>
              : <>The other half of the set is not available right now.</>}
          </div>
        )}
        {off > 0 && <div className="savings">You save {money(sel.compareAt - sel.price)} ({off}% off retail)</div>}
        {sel.offerAccepted && <div className="member-was">Your agreed price · held for you · listed {money(sel.priceBeforeOffer)}</div>}
        {sel.isMemberPrice && <div className="member-was">Member price · client price {money(sel.clientPrice)}</div>}
        <div className="hint">+ 13% HST at checkout · prices in CAD</div>
        </div>

        {/* Why it is safe to buy, then the terms. */}
        <ul className="trust-box">
          <li><span aria-hidden="true">⭐</span><GoogleRatingLine /></li>
          <li><span aria-hidden="true">🛡️</span><span>{sel.vesta
            ? <>Brand new, with Vesta&apos;s manufacturer warranty</>
            : <><b>{capital(warrantyPhrase(sel.warrantyMonths))}</b> included{sel.vendor ? `, from ${sel.vendor.name}` : ''}: stops working in normal use? It&apos;s repaired or replaced</>}</span></li>
          <li><span aria-hidden="true">🔁</span><span>{sel.comingSoon
            ? <><b>Fails testing?</b> We swap it or refund you</>
            : <><b>Dead on arrival?</b> Tell us within {DOA_REPORT_HOURS} hours for an exchange</>}</span></li>
        </ul>

        {sel.comingSoon && (
          <div className="soon-box">
            <b>Pre-order. {sel.comingSoon.label}.</b> Order it now at this price. {PREORDER_TERMS} Its condition and
            photos are confirmed after testing. <a href="/contact" style={{ textDecoration: 'underline' }}>Questions?</a>
          </div>
        )}

        <div className="cond-box"><b>{sel.condition}:</b> {sel.explainer}</div>
        {!sel.sold && !sel.comingSoon && !sel.vesta && !sel.vendor && !slides.some((x) => x.kind !== 'stock') && (
          <TextLink className="ask-photos" body={`Hi, can you send me photos of the actual ${name} (${publicSku(sel.id)}), including any marks? https://bargainbay.ca${productPath(sel.id)}`}>
            📷 Want to see this exact unit? Text us for photos
          </TextLink>
        )}

        <div className="meta-list">
          <div>Model #: <b style={{ color: 'var(--ink)' }}>{sel.model}</b></div>
          <div>SKU: {publicSku(sel.id)}</div>
          {sel.vesta
            ? <div>🆕 <b style={{ color: 'var(--ink)' }}>New</b> — {sel.inStock ? 'in stock at Vesta Kitchen' : 'currently out of stock at Vesta Kitchen'}.</div>
            : sel.vendor
            ? <div>✓ <b style={{ color: 'var(--ink)' }}>In stock</b> from a seller on our marketplace.</div>
            : multi
            ? <div>⚡ <b style={{ color: 'var(--ink)' }}>{units.length} of this model available</b> — each a separate{sel.comingSoon ? '' : ', individually-tested'} unit. Pick yours below.</div>
            : sel.comingSoon
            ? null
            : <div>✓ <b style={{ color: 'var(--ink)' }}>In stock</b> — the unit listed here is the one you get.</div>}
        </div>

        {multi && (
          <div className="unit-picker">
            <div className="unit-picker-head">Choose your unit — {units.length} available</div>
            <div className="unit-options" role="radiogroup" aria-label="Choose your unit">
              {units.map((u) => {
                const uoff = pctOff(u.price, u.compareAt);
                const active = u.id === sel.id;
                return (
                  <button
                    key={u.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={'unit-option' + (active ? ' active' : '')}
                    onClick={() => choose(u)}
                    disabled={u.sold}
                  >
                    <span className="unit-radio" aria-hidden="true" />
                    <span className="unit-option-main">
                      <ConditionPill condition={u.condition} />
                      <span className="unit-option-sku">SKU {publicSku(u.id)}{u.sold ? ' · sold' : ''}{u.vendor ? ` · sold by ${u.vendor.name}` : ''}</span>
                    </span>
                    <span className="unit-option-price">
                      <span className="price">{money(u.price)}</span>
                      {uoff > 0 && <span className="unit-option-off">{uoff}% off</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div style={{ maxWidth: 360, marginTop: 14 }}>
          {buy}
          {isFinalSale(sel.price, sel.compareAt, sel.id) && (
            <div className="final-sale-note">
              <b>Final sale</b> (more than 30% off retail): no returns, refunds or exchanges, apart from
              {sel.comingSoon ? ' a unit that fails testing or is dead on arrival' : ' a unit that is dead on arrival'}.{' '}
              <a href="/policies/returns">Returns policy</a>
            </div>
          )}
          {!sel.sold && !sel.comingSoon && !needs && sel.openToOffers && <MakeOffer key={sel.id} sku={sel.id} price={sel.price} />}
          {!sel.sold && !sel.vesta && !sel.vendor && <DeliveryCheck key={sel.id} price={sel.price} />}
          <div className="contact-row">
            <CallLink className="btn">📞 Call us</CallLink>
            <TextLink className="btn" body={`Hi, I'm interested in the ${name} (${publicSku(sel.id)}): https://bargainbay.ca${productPath(sel.id)}`}>💬 Text about this</TextLink>
          </div>
          {!sel.sold && !sel.comingSoon && !sel.vesta && !sel.vendor && (
            <a className="visit-link" href={`/visit?sku=${encodeURIComponent(sel.id)}`}>Book a time to see or pick it up →</a>
          )}
        </div>

        <div className="meta-list" style={{ marginTop: 18 }}>
          {sel.vesta ? (
            <>
              <div>🚚 Delivery arranged by Bargain Bay to Pickering, Scarborough &amp; the GTA.</div>
              <div>✔️ Brand new, with Vesta&apos;s manufacturer warranty.</div>
              <div>📄 <a href="/policies/returns" style={{ textDecoration: 'underline' }}>Returns policy</a></div>
            </>
          ) : sel.vendor ? (
            <>
              <div>{sel.lane === 'C'
                ? '🚚 Shipped by the seller to your address.'
                : '🚚 Delivered by Bargain Bay — flat-fee local delivery or freight to Pickering, Scarborough & the GTA.'}</div>
              <div>✔️ Tested and described by {sel.vendor.name}, who backs it with a {sel.warrantyMonths || 12}-month warranty.</div>
              <div>📄 <a href="/policies/returns" style={{ textDecoration: 'underline' }}>Returns &amp; warranty</a></div>
            </>
          ) : (
            <>
              <div>🚚 Free pickup at {PICKUP_ADDRESS} (by appointment), flat-fee local delivery, or freight — Pickering, Scarborough &amp; the GTA.</div>
              <div>✔️ {sel.comingSoon ? 'Tested before it leaves our warehouse.' : <>Bench-tested &amp; certified working before listing.</>}</div>
              <div>📄 <a href="/policies/returns" style={{ textDecoration: 'underline' }}>Returns &amp; {warrantyPhrase(sel.warrantyMonths)}</a></div>
            </>
          )}
        </div>

        <a className="btn" href="/shop" style={{ marginTop: 18 }}>← Back to catalogue</a>
      </div>
      {/* Phones: the price and the button stay in reach while reading. */}
      <div className="buy-bar">
        <div>
          <div className={'buy-bar-price' + (sel.onClearance ? ' price-clearance' : '')}>{money(sel.price)}</div>
          {off > 0 && <div className="buy-bar-off">{off}% off retail</div>}
        </div>
        <div className="buy-bar-btn">{buy}</div>
      </div>
    </div>
  );
}
