'use client';
import { useEffect, useRef, useState } from 'react';
import { getCart, onCartChange } from '../lib/cart';
import { SALES_PHONE } from '../lib/constants';
import { CallLink, TextLink } from './ContactButtons';

export default function Header({ promo = null, categories = null, season = null }) {
  const [count, setCount] = useState(0);
  const [user, setUser] = useState(null);
  const [portals, setPortals] = useState({});
  const [open, setOpen] = useState(false);
  const [retail, setRetail] = useState(false);
  const [more, setMore] = useState(false);

  // On a phone only the logo row and categories stay pinned: the announcement
  // scrolls away (globals.css reads its height from this variable).
  const head = useRef(null);
  useEffect(() => {
    const el = head.current;
    const strip = el?.querySelector('.announce');
    if (!strip || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => el.style.setProperty('--announce-h', `${strip.offsetHeight}px`));
    ro.observe(strip);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    setCount(getCart().length);
    try { setRetail(/(?:^|;\s*)bb_view=retail/.test(document.cookie)); } catch {}
    const unsub = onCartChange((cart) => setCount(cart.length));
    fetch('/api/auth/me')
      .then((r) => (r.ok ? r.json() : { user: null }))
      .then((d) => { setUser(d.user || null); setPortals(d.portals || {}); })
      .catch(() => {});
    return unsub;
  }, []);

  return (
    <header className="site-header" ref={head}>
      <div className="announce">
        {promo || (<>New lot just landed — tested &amp; working, <b>up to ~70% off retail</b>. <a href="/shop">Shop now →</a></>)}
      </div>
      <div className="wrap">
        <div className="header-row">
          <a href="/" className="logo" aria-label="Bargain Bay home">
            <img src="/bargain-bay-logo-transparent.png" alt="Bargain Bay" />
            <span className="logo-sub">Liquidation appliances · Durham Region / GTA</span>
          </a>
          <nav className={'main-nav' + (open ? ' open' : '')} onClick={() => { setOpen(false); setMore(false); }}>
            <a href="/shop">Shop</a>
            <a href="/deals" className="nav-clearance">Deals</a>
            <a href="/clearance" className="nav-clearance">Clearance</a>
            <a href="/new-arrivals" className="nav-likenew">New Arrivals</a>
            <a href="/refurbished" className="nav-refurb">Refurbished</a>
            <a href="/bundles" className="nav-clearance">Packages</a>
            <a href="/contact">Contact</a>
            <div className={'nav-more' + (more ? ' open' : '')}>
              <button type="button" className="nav-more-btn" aria-expanded={more}
                onClick={(e) => { e.stopPropagation(); setMore((m) => !m); }}>More ▾</button>
              <div className="nav-more-list">
                <a href="/premium" className="nav-premium">Premium Brands</a>
                <a href="/vesta">Vesta</a>
                <a href="/bundle">Bundle &amp; Save</a>
                <a href="/visit">Book a visit</a>
                <a href="/lots">Truckloads &amp; Lots</a>
                <a href="/resellers">Resellers</a>
                <a href="/track">Track Order</a>
              </div>
            </div>
          </nav>
          <div className="header-actions">
            <CallLink className="btn hdr-contact hdr-call" aria-label={`Call ${SALES_PHONE}`}>
              <span aria-hidden="true">📞</span><span className="hdr-contact-label">{SALES_PHONE}</span>
            </CallLink>
            <TextLink className="btn hdr-contact" aria-label={`Text ${SALES_PHONE}`}>
              <span aria-hidden="true">💬</span><span className="hdr-contact-label">Text</span>
            </TextLink>
            {/* One click back to wherever they work — nobody should have to type a URL.
                On a phone this group drops to its own row (globals.css): in one row
                it pushed the logo and the menu off the screen. */}
            {(portals.staff || portals.vendor) && <div className="hdr-portals">
            {portals.staff && <a href="/admin" className="btn primary" style={{ padding: '7px 12px' }}>← {portals.admin ? 'Admin dashboard' : 'Sales portal'}</a>}
            {portals.staff && (
              <button type="button" className="btn" style={{ padding: '7px 12px', fontWeight: 700, background: retail ? '#fff4d6' : undefined }}
                title="Shows the site exactly as the public sees it (no member prices). Click again to go back."
                onClick={() => {
                  document.cookie = retail ? 'bb_view=; path=/; max-age=0; samesite=lax' : 'bb_view=retail; path=/; max-age=2592000; samesite=lax';
                  window.location.reload();
                }}>
                {retail ? 'Retail view ON · back to member view' : 'See retail view'}
              </button>
            )}
            {portals.vendor && <a href="/vendor" className="btn primary" style={{ padding: '7px 12px' }}>Vendor portal</a>}
            </div>}
            <a href={user ? '/account' : '/login'} className="btn" style={{ padding: '7px 12px' }}>
              {user ? (user.name ? user.name.split(' ')[0] : 'Account') : 'Login'}
            </a>
            <a href="/cart" className="cart-link" aria-label={`Cart, ${count} items`}>
              🛒{count > 0 && <span className="cart-count">{count}</span>}
            </a>
            <button className="menu-btn" aria-label="Menu" onClick={() => setOpen((o) => !o)}>☰</button>
          </div>
        </div>
        <div className="cats-row">
          {categories}
          <a href="/bundles?type=washer-dryer">Washer &amp; Dryer Sets</a>
        </div>
      </div>
      {season}
    </header>
  );
}
