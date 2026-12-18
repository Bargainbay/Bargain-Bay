// The look of every marketing email: a headline banner, product photos with prices and buttons, and the
// Gmail "Promotions" markup that puts a picture and a discount badge on the email in the inbox list.
// Owner, 2026-11-29: campaigns are designed marketing emails, never letter-style notes listing stock.
//
// Pure (no database, no network), so it is tested directly. Every figure comes from the units handed in.
// Email HTML rules apply: tables and inline styles only, absolute image URLs, no SVG, no web fonts.
import { pickDoorbusters } from './bf-hero';
import { shortName } from './short-name';
import { isFinalSale, FINAL_SALE_LABEL } from './return-rules';
import { productPath, money, BUSINESS_ADDRESS, BUSINESS_HOURS, WARRANTY_SUMMARY } from './constants';
import { SITE_URL } from './site';

const THEMES = {
  bf: { bar: '#ffd24a', bg: '#111111', title: '#ffd24a', text: '#ffffff', btn: '#ffd24a', btnText: '#111111', badge: '#111111', badgeText: '#ffd24a' },
  arrivals: { bar: '#f0c46b', bg: '#4a0f1c', title: '#f7ead2', text: '#f7ead2', btn: '#4a0f1c', btnText: '#ffffff', badge: '#4a0f1c', badgeText: '#f0c46b' },
  brand: { bar: '#c9a24b', bg: '#3a3937', title: '#ffffff', text: '#f3efe8', btn: '#3a3937', btnText: '#ffffff', badge: '#b3261e', badgeText: '#ffffff' }
};
const FONT = 'font-family:Arial,Helvetica,sans-serif';
const PRICE_RED = '#b3261e';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const pctOffRetail = (u) => (u && u.compareAt > u.price && u.price > 0 ? Math.round((1 - u.price / u.compareAt) * 100) : 0);

// A photo that will actually show in an inbox and sit level beside its neighbour: our own files and AJ Madison
// (both squared to the same canvas). Several manufacturer sites refuse the mail providers' image fetchers, which
// would leave a broken picture in the middle of an advert.
export function emailImage(image) {
  const src = String(image || '').trim();
  if (!src || /\.svg(\?|$)/i.test(src)) return null;
  if (src.startsWith('/') && !src.startsWith('//')) return encodeURI(`${SITE_URL}${src}`);
  if (/^https:\/\/assets\.ajmadison\.com\//i.test(src)) return src;
  if (src.startsWith(`${SITE_URL}/`)) return src;
  return null;
}

/** The units to show, one per model, big appliances first. `rotate` moves on through the list so sends differ. */
// `allow` widens which units may be shown (a new-arrivals email is all Like New, which the ordinary picker leaves out).
export function pickEmailDeals(units = [], { count = 7, rotate = 0, allow } = {}) {
  const pool = units.filter((u) => emailImage(u.image));
  const groups = pickDoorbusters(pool, count * 4, { minRetail: 0, minOff: 1, ...(allow ? { allow } : {}) });
  if (!groups.length) return [];
  const start = (rotate * count) % groups.length;
  return [...groups.slice(start), ...groups.slice(0, start)].slice(0, count).map((g) => {
    const u = g.rep;
    return {
      id: u.id,
      name: [u.make, shortName(u)].filter(Boolean).join(' '),
      model: u.model || '',
      condition: u.condition || '',
      price: u.price,
      was: u.compareAt > u.price ? u.compareAt : 0,
      pct: pctOffRetail(u),
      saves: u.compareAt > u.price ? Math.round(u.compareAt - u.price) : 0,
      count: g.count,
      finalSale: isFinalSale(u.price, u.compareAt, u.id),
      image: emailImage(u.image),
      url: `${SITE_URL}${productPath(u)}`
    };
  });
}

const button = (url, label, t, wide = false) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center"${wide ? ' width="100%"' : ''} style="margin:0 auto"><tr><td align="center" bgcolor="${t.btn}" style="border-radius:6px">
<a href="${esc(url)}" style="display:block;padding:${wide ? '11px 8px' : '15px 34px'};${FONT};font-size:${wide ? 13 : 16}px;font-weight:bold;letter-spacing:.04em;color:${t.btnText};text-decoration:none">${esc(label)}</a></td></tr></table>`;

const badge = (d, t) => (d.pct > 0
  ? `<span style="display:inline-block;background:${t.badge};color:${t.badgeText};${FONT};font-size:13px;font-weight:bold;padding:5px 10px;border-radius:4px">${d.pct}% OFF</span>`
  : '');

// Short on the card (the full terms are in the strip underneath). The line is always there, so cards stay level.
const finalTag = (d) => `<div style="${FONT};font-size:11px;font-weight:bold;color:${PRICE_RED};text-transform:uppercase;padding-top:6px;height:14px">${d.finalSale ? 'Final sale' : '&nbsp;'}</div>`;

const was = (d, size) => (d.was
  ? `<div style="${FONT};font-size:${size}px;color:#777777"><s>${money(d.was)}</s> &nbsp;<b style="color:#1d7a46">Save ${money(d.saves)}</b></div>`
  : '');

function featured(d, t) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:2px solid ${t.bar};border-radius:10px;background:#ffffff">
<tr><td style="padding:14px 14px 0">${badge(d, t)}</td></tr>
<tr><td align="center" style="padding:6px 14px"><a href="${esc(d.url)}"><img src="${esc(d.image)}" width="420" alt="${esc(d.name)}" style="display:block;width:100%;max-width:420px;height:auto;border:0"/></a></td></tr>
<tr><td align="center" style="padding:4px 18px 20px">
<div style="${FONT};font-size:20px;font-weight:bold;color:#222222;line-height:1.3">${esc(d.name)}</div>
<div style="${FONT};font-size:13px;color:#777777;padding:4px 0 8px">${esc([d.condition, d.model].filter(Boolean).join(' · '))}</div>
<div style="${FONT};font-size:40px;font-weight:bold;color:${PRICE_RED};line-height:1.1">${money(d.price)}</div>
${was(d, 15)}${finalTag(d)}
<div style="padding-top:14px">${button(d.url, 'GRAB THIS DEAL', t)}</div>
</td></tr></table>`;
}

function card(d, t) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #e4e0d8;border-radius:10px;background:#ffffff">
<tr><td style="padding:10px 10px 0;height:26px">${badge(d, t)}</td></tr>
<tr><td align="center" style="padding:4px 8px"><a href="${esc(d.url)}"><img src="${esc(d.image)}" width="250" alt="${esc(d.name)}" style="display:block;width:100%;max-width:250px;height:auto;border:0"/></a></td></tr>
<tr><td align="center" style="padding:4px 10px 12px">
<div style="${FONT};font-size:14px;font-weight:bold;color:#222222;line-height:1.3;height:37px;overflow:hidden">${esc(d.name)}</div>
<div style="${FONT};font-size:11px;color:#777777;padding:3px 0 6px">${esc(d.condition || ' ')}</div>
<div style="${FONT};font-size:24px;font-weight:bold;color:${PRICE_RED}">${money(d.price)}</div>
${was(d, 12)}${finalTag(d)}
<div style="padding-top:10px">${button(d.url, 'SHOP NOW', t, true)}</div>
</td></tr></table>`;
}

function grid(deals, t) {
  const rows = [];
  for (let i = 0; i < deals.length; i += 2) {
    const [a, b] = [deals[i], deals[i + 1]];
    rows.push(`<tr><td width="50%" valign="top" style="padding:6px">${card(a, t)}</td><td width="50%" valign="top" style="padding:6px">${b ? card(b, t) : '&nbsp;'}</td></tr>`);
  }
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed">${rows.join('')}</table>`;
}

/** Live packages as email cards, cheapest first. One with no photo that shows in an inbox is left out. */
export function packageDeals(bundles = []) {
  return [...bundles].sort((a, b) => a.price - b.price).map((b) => {
    const photos = b.units.map((u) => ({ image: emailImage(u.image), name: [u.make, shortName(u)].filter(Boolean).join(' ') })).filter((x) => x.image);
    const share = b.regular > 0 ? b.price / b.regular : 1;   // "sold for" is after the package saving
    return {
      id: b.id,
      name: String(b.title).replace(/\s*\(\d+ piece\)/i, ''),
      pieces: b.units.length,
      items: b.units.map((u) => [[u.make, shortName(u)].filter(Boolean).join(' '), u.condition].filter(Boolean).join(' · ')),
      photos,
      image: photos[0]?.image || null,
      price: b.price,
      was: b.retail,                     // savings are quoted against retail
      save: b.retailSave,
      pct: b.retail > 0 ? Math.round((b.retailSave / b.retail) * 100) : 0,
      finalSale: b.units.some((u) => isFinalSale(u.price * share, u.compareAt, u.id)),
      url: `${SITE_URL}/bundles`
    };
  }).filter((d) => d.image);
}

function packageCard(d, t) {
  const width = Math.floor(100 / d.photos.length);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #e4e0d8;border-radius:10px;background:#ffffff">
<tr><td style="padding:10px 8px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed"><tr>${d.photos.map((x) => `<td width="${width}%" align="center" valign="middle" style="padding:2px"><a href="${esc(d.url)}"><img src="${esc(x.image)}" width="${Math.min(240, Math.floor(540 / d.photos.length))}" alt="${esc(x.name)}" style="display:block;width:100%;max-width:240px;height:auto;border:0"/></a></td>`).join('')}</tr></table></td></tr>
<tr><td align="center" style="padding:6px 14px 16px">
<div style="${FONT};font-size:11px;font-weight:bold;letter-spacing:.16em;color:#8a7a68">${d.pieces} PIECES</div>
<div style="${FONT};font-size:18px;font-weight:bold;color:#222222;line-height:1.3;padding:3px 0 6px">${esc(d.name)}</div>
<div style="${FONT};font-size:12px;line-height:1.6;color:#6d6963">${d.items.map(esc).join('<br/>')}</div>
<div style="${FONT};font-size:32px;font-weight:bold;color:${PRICE_RED};padding-top:8px">${money(d.price)}</div>
${d.was > d.price ? `<div style="${FONT};font-size:13px;color:#777777">Retail <s>${money(d.was)}</s> &nbsp;<b style="color:#1d7a46">Save ${money(d.save)}</b></div>` : ''}${d.finalSale ? finalTag(d) : ''}
<div style="padding-top:12px">${button(d.url, 'GET THIS PACKAGE', t)}</div>
</td></tr></table>`;
}

/**
 * The body of a campaign email (the CASL footer is added by the sender, not here).
 * `intro` is staff-typed plain text; `deals` come from pickEmailDeals.
 */
export function renderCampaignBody({ theme = 'brand', kicker = '', headline, subhead = '', intro = '', deals = [], packages = [], cta = {}, preheader = '' }) {
  const t = THEMES[theme] || THEMES.brand;
  const url = cta.url || `${SITE_URL}/shop`;
  const label = cta.label || 'SHOP ALL DEALS';
  const [first, ...rest] = deals;
  const row = (inner, pad = '0 0') => `<tr><td style="padding:${pad}">${inner}</td></tr>`;
  return `${preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px">${esc(preheader)}</div>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;margin:0 auto;background:#ffffff">
<tr><td align="center" bgcolor="${t.bg}" style="border-top:6px solid ${t.bar};padding:20px 18px 28px">
<a href="${esc(SITE_URL)}"><img src="${esc(SITE_URL)}/bargain-bay-logo-on-charcoal.png" width="104" alt="Bargain Bay" style="display:block;border:0;border-radius:8px;margin:0 auto"/></a>
${kicker ? `<div style="${FONT};font-size:12px;font-weight:bold;letter-spacing:.18em;text-transform:uppercase;color:${t.bar};padding-top:14px">${esc(kicker)}</div>` : ''}
<div style="${FONT};font-size:${String(headline).length > 24 ? 30 : 42}px;line-height:1.12;font-weight:bold;text-transform:uppercase;color:${t.title};padding-top:10px">${esc(headline)}</div>
${subhead ? `<div style="${FONT};font-size:20px;line-height:1.3;font-weight:bold;color:${t.text};padding-top:10px">${esc(subhead)}</div>` : ''}
<div style="padding-top:20px">${button(url, label, { ...t, btn: t.bar, btnText: '#111111' })}</div>
</td></tr>
${intro ? row(`<div style="${FONT};font-size:16px;line-height:1.55;color:#2e2d2b;text-align:center">${esc(intro).replace(/\n/g, '<br/>')}</div>`, '22px 22px 4px') : ''}
${first ? row(featured(first, t), '18px 12px 6px') : ''}
${rest.length ? row(grid(rest, t), '4px 6px') : ''}
${packages.map((d) => row(packageCard(d, t), '8px 12px')).join('')}
${row(button(url, label, t), '16px 12px 22px')}
<tr><td align="center" bgcolor="#f5f2ec" style="padding:18px 16px;${FONT};font-size:13px;line-height:1.7;color:#4a4845">
<b>Tested and working</b>, with a ${esc(WARRANTY_SUMMARY)}<br/>
<b>Pick up in Pickering</b> or ask us about delivery<br/>
${esc(BUSINESS_ADDRESS)} · ${esc(BUSINESS_HOURS)}<br/>
${[...deals, ...packages].some((d) => d.finalSale) ? `${esc(FINAL_SALE_LABEL)}.<br/>` : ''}
<span style="color:#8a857d">Prices before HST, correct when sent. <a href="${esc(SITE_URL)}/policies/returns" style="color:#8a857d">Returns policy</a></span>
</td></tr>
</table>`;
}

/**
 * Gmail's Promotions-tab markup (developers.google.com/workspace/gmail/promotab): a discount badge, a "Shop now"
 * card and a product-photo carousel beside the subject line. Google decides whether to show it; it does not move
 * mail between tabs. Rules: description at most 45 characters naming a real discount, 2 to 10 cards with unique
 * square JPG/PNG images, and discountValue is the dollars off `price` (so price is retail, and ours shows).
 */
export function promoAnnotations({ deals = [], topPct = 0, url, startsAt = null, endsAt = null }) {
  const out = [];
  if (topPct > 0) {
    out.push({
      '@context': 'http://schema.org/', '@type': 'DiscountOffer',
      description: `Save up to ${topPct}%`,
      ...(startsAt ? { availabilityStarts: startsAt } : {}),
      ...(endsAt ? { availabilityEnds: endsAt } : {}),
      offerPageUrl: url, merchantHomepageUrl: SITE_URL
    });
  }
  const seen = new Set();
  const cards = deals.filter((d) => /\.(jpe?g|png)(\?|$)/i.test(d.image) && !seen.has(d.image) && seen.add(d.image)).slice(0, 10);
  if (cards.length >= 2) {
    cards.forEach((d, i) => out.push({
      '@context': 'http://schema.org/', '@type': 'PromotionCard',
      image: d.image, url: d.url, headline: d.name,
      price: Number((d.was || d.price).toFixed(2)), priceCurrency: 'CAD',
      ...(d.was ? { discountValue: Number((d.was - d.price).toFixed(2)) } : {}),
      position: i + 1
    }));
  }
  if (!out.length) return '';
  // "<" is escaped so nothing in a product name can close the script tag.
  return `<script type="application/ld+json">${JSON.stringify(out).replace(/</g, '\\u003c')}</script>`;
}
