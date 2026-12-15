import { SALES_EMAIL, PICKUP_ADDRESS, SALES_PHONE, callHref } from '../lib/constants';
import SmsSubscribe from './SmsSubscribe';

export default function Footer() {
  return (
    <footer className="site-footer">
      <div className="wrap">
        <SmsSubscribe where="footer" variant="footer" />
        <div className="cols">
          <div>
            <img src="/bargain-bay-logo-on-charcoal.png" alt="Bargain Bay" className="footer-logo" />
            <p className="tagline">Tested. Working. Warrantied. Durham Region &amp; the GTA.</p>
            <p style={{ fontSize: 14, margin: '0 0 8px' }}>
              Name-brand appliances at liquidation prices — every unit tested &amp; working and backed
              by a warranty (one year; 3 months on refurbished units). Pickup, delivery &amp; freight serving Pickering, Scarborough and the GTA.
              <br />1135 Squires Beach Rd, Pickering, ON L1W 3T9 · Open 7 days, 10am–8pm (pickup by appointment).
            </p>
            <p style={{ fontSize: 13.5, margin: 0 }}>
              {PICKUP_ADDRESS}<br />
              Call or text <a href={callHref()} style={{ display: 'inline', padding: 0, color: 'var(--line)' }}>{SALES_PHONE}</a><br />
              <a href={`mailto:${SALES_EMAIL}`} style={{ display: 'inline', padding: 0, color: 'var(--line)' }}>{SALES_EMAIL}</a>
            </p>
          </div>
          <div>
            <h4>Shop</h4>
            <a href="/shop">All inventory</a>
            <a href="/category/under-500">Deals under $500</a>
            <a href="/brands">Shop by brand</a>
            <a href="/new-arrivals">New arrivals</a>
            <a href="/refurbished">Refurbished</a>
            <a href="/cart">Cart</a>
            <a href="/track">Track your order</a>
            <a href="/guides">Buying guides</a>
            <a href="/appliances">Areas we serve</a>
            <a href="/marketplace">Marketplace</a>
            <a href="/marketplace/sell">Sell on Bargain Bay</a>
            <a href="/lots">Truckloads &amp; lots</a>
            <a href="/resellers">Wholesale for businesses</a>
            <a href="/affiliate">Earn as an affiliate</a>
            <a href="/marketplace/guides">Seller guides</a>
            <a href="/marketplace/policies">Marketplace policies</a>
          </div>
          <div>
            <h4>Policies</h4>
            <a href="/policies/returns">Returns &amp; Refunds</a>
            <a href="/policies/shipping">Shipping &amp; Delivery</a>
            <a href="/policies/privacy">Privacy Policy</a>
            <a href="/policies/terms">Terms of Service</a>
            <a href="/contact">Contact Us</a>
            <a href="/visit">Book a pickup or viewing</a>
            <a href="/texts">Deals by text</a>
          </div>
        </div>
        <div className="legal">
          © {new Date().getFullYear()} Bargain Bay / RS Solutions · Pickering, Ontario — serving Pickering, Scarborough &amp; the GTA · All prices in CAD, HST added at checkout.
          <span style={{ margin: '0 6px' }}>·</span>
          <a href="/admin" className="owner-portal-link">Owner Portal →</a>
        </div>
      </div>
    </footer>
  );
}
