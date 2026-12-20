// Google Analytics 4 for the storefront (property "Website" under bargain.bay.save,
// linked to Google Ads 709-651-0801). Client-safe: no imports.
//
// Browsing steps are sent from here. PURCHASE is not: like Meta's, it is sent
// from the server once an order is PAID (lib/google-purchases.js).

export const GA_ID = process.env.NEXT_PUBLIC_GA4_ID || 'G-QL992BMC7Z';

// The Google Ads tag of account 709-651-0801. It rides the same loader and the
// same public-pages rule. Conversions are still imported from Analytics, so no
// Ads conversion event is sent from here (that would count an order twice).
export const ADS_ID = 'AW-17495282002';

// An allow-list, not a block-list: invoice, quote, order, client and sign-in
// addresses carry private tokens that must never be sent to anybody.
const PUBLIC_PAGES = /^\/(?:(?:shop|cart|checkout|clearance|refurbished|like-new|new-arrivals|premium|deals|black-friday|bundles|bundle|contact|resellers|affiliate|giveaway|brands|vesta|visit|product|policies|marketplace\/(?:policies|guides|sell))(?:\/.*)?)?$/;
export const isPublicPage = (path) => PUBLIC_PAGES.test(path || '');

const KEEP = /^(utm_[a-z_]+|gclid|gbraid|wbraid|gad_source|gad_campaignid)$/;
// The address with only the ad-tracking parameters left on it.
export function cleanUrl(href) {
  try {
    const u = new URL(href);
    const q = new URLSearchParams();
    for (const [k, v] of u.searchParams) if (KEEP.test(k)) q.append(k, v);
    const s = q.toString();
    return u.origin + u.pathname + (s ? `?${s}` : '');
  } catch {
    return '';
  }
}

// A referrer from a private page of ours is reduced to the home page.
export function cleanReferrer(ref) {
  try {
    const u = new URL(ref);
    if (/(^|\.)bargainbay\.ca$/.test(u.hostname)) return isPublicPage(u.pathname) ? cleanUrl(ref) : `${u.origin}/`;
    return u.origin + u.pathname;
  } catch {
    return '';
  }
}

// Only the live shop on a public page. Previews and the office screens send nothing.
export function gaAllowed() {
  return typeof window !== 'undefined' && !!GA_ID
    && /(^|\.)bargainbay\.ca$/.test(window.location.hostname)
    && isPublicPage(window.location.pathname);
}

// Queue the setup ahead of the first event, whichever component runs first.
// gtag.js reads the queue when it arrives, so nothing fired early is lost.
function ensure() {
  if (window.__bbGtag) return;
  window.__bbGtag = true;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function gtag() { window.dataLayer.push(arguments); };
  // No personalised ad audiences: the privacy page says so. These go first.
  window.gtag('consent', 'default', { ad_personalization: 'denied' });
  window.gtag('set', 'allow_ad_personalization_signals', false);
  window.gtag('js', new Date());
  const address = {
    page_location: cleanUrl(window.location.href),
    page_referrer: cleanReferrer(document.referrer)
  };
  window.gtag('config', GA_ID, { send_page_view: false, ...address });
  window.gtag('config', ADS_ID, address);
}

export function gaEvent(name, params = {}) {
  try {
    if (!gaAllowed()) return;
    ensure();
    window.gtag('event', name, { send_to: GA_ID, page_location: cleanUrl(window.location.href), ...params });
  } catch { /* tracking must never break the shop */ }
}

const item = ({ id, name, value }) => ({ item_id: String(id), item_name: name, price: Number(value) || 0, quantity: 1 });

export const gaViewItem = (u) =>
  gaEvent('view_item', { currency: 'CAD', value: Number(u.value) || 0, items: [item(u)] });
export const gaAddToCart = (u) =>
  gaEvent('add_to_cart', { currency: 'CAD', value: Number(u.value) || 0, items: [item(u)] });
export const gaBeginCheckout = ({ ids = [], value }) =>
  gaEvent('begin_checkout', { currency: 'CAD', value: Number(value) || 0, items: ids.map((id) => ({ item_id: String(id), quantity: 1 })) });
// A form somebody sent us. One event name each, so they are counted apart in
// Analytics. Nothing the person typed is ever passed.
export const ENQUIRY_EVENTS = [
  'quote_request', 'price_offer', 'reseller_application', 'affiliate_application',
  'seller_application', 'giveaway_entry', 'sms_signup', 'visit_request', 'stock_alert',
  'giveaway_instagram_click', 'giveaway_bonus_click'
];
export const gaEnquiry = (name) => { if (ENQUIRY_EVENTS.includes(name)) gaEvent(name); };
// Placed, not yet paid. Never counted as a sale.
export const gaOrderPlaced = ({ orderNumber, value }) =>
  gaEvent('order_placed', { currency: 'CAD', value: Number(value) || 0, order_number: String(orderNumber || '') });

// Hands the Ads tag what a shopper typed when they ordered or enquired, so an
// in-store sale can later be matched to the ad they clicked. The tag hashes it
// before it leaves the browser. The privacy policy says so ("Measuring our ads").
export function userData({ email, phone } = {}) {
  const out = {};
  const e = String(email || '').trim().toLowerCase();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) out.email = e;
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length === 10) out.phone_number = `+1${d}`;
  else if (d.length === 11 && d.startsWith('1')) out.phone_number = `+${d}`;
  return Object.keys(out).length ? out : null;
}
export function gaUserData(who) {
  try {
    const data = userData(who);
    if (!data || !gaAllowed()) return;
    ensure();
    window.gtag('set', 'user_data', data);
    window.gtag('event', 'form_submit', { send_to: ADS_ID, page_location: cleanUrl(window.location.href) });
  } catch { /* tracking must never break the shop */ }
}
