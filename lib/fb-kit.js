// Facebook Marketplace listing kit: title, caption and the photo list for a unit.
// Pure functions (no imports from ./db) so the page, the zip route and the test share them.
// Nothing here is written to Facebook - staff copy it and post it by hand.
import { warrantyPhrase, parseTitle } from './specs.js';
import { imageFor, hasRealImage } from './images.js';
import { SITE_URL } from './site.js';
import { productPath, REFURBISHED_WARRANTY_MONTHS } from './constants.js';
import { isFinalSale } from './return-rules.js';
import specs from '../data/specs.json';
import { specFor } from './model-specs.js';
import fbFeatures from '../data/fb-features.json';

export const FB_TITLE_MAX = 100; // Marketplace's own limit

const abs = (u) => (!u ? '' : /^https?:\/\//i.test(u) ? u : `${SITE_URL}${u.startsWith('/') ? '' : '/'}${u}`);
const money = (n) => '$' + Number(n).toLocaleString('en-CA', { maximumFractionDigits: 0 });

const CONDITION_LINE = {
  'New in Box': 'Brand new, unused, in the original box.',
  'New Open Box': 'New and never used - the box was opened (floor model or return).',
  'New Scratch & Dent': 'Brand new with a cosmetic scratch or dent. Works perfectly.',
  'Scratch & Dent': 'Fully working with a cosmetic scratch or dent.',
  'Like New': 'May show small signs of use. Certified tested and fully working.',
  'Refurbished': 'Inspected, repaired where needed and tested back to full working order.',
  'Used': 'Previously owned, tested and working.',
  'Tested & Working': 'Tested and confirmed working.',
};

export function fbTitle(u) {
  const base = String(u.title || `${u.make || ''} ${u.model || ''} ${u.category || ''}`).replace(/\s+/g, ' ').trim();
  const tag = u.condition ? ` - ${u.condition}` : '';
  if ((base + tag).length <= FB_TITLE_MAX) return base + tag;
  if (base.length <= FB_TITLE_MAX) return base;
  return base.slice(0, FB_TITLE_MAX - 1).replace(/\s+\S*$/, '') + '…';
}

// What the unit is and what it does. Hand-checked entry by model first, then the spec table
// (data/specs.json, by SKU), then only what the title itself states. Nothing is invented.
export function fbDescription(u) {
  const named = fbFeatures[u.model];
  const spec = specs[u.id];
  const byModel = specFor(u);
  const p = parseTitle(u.title);
  let summary = '';
  let features = [];
  if (named) { summary = named.summary; features = named.features || []; }
  else if (byModel?.summary) {
    summary = byModel.summary;
    features = byModel.features || [];
  } else if (spec) {
    summary = spec.sales_note || [spec.configuration, spec.capacity, spec.finish].filter(Boolean).join(', ');
    features = spec.key_features || [];
  } else {
    const bits = [p.width && p.width.replace('"', '-inch'), p.capacity, p.finish && p.finish.toLowerCase()].filter(Boolean);
    summary = `${[u.make, u.model].filter(Boolean).join(' ')} ${String(u.category || 'appliance').toLowerCase()}${bits.length ? ` - ${bits.join(', ')}` : ''}.`;
  }
  const out = [];
  if (summary) out.push(summary);
  if (features.length) { out.push('Features:'); features.slice(0, 7).forEach((f) => out.push(`- ${f}`)); }
  return out.join('\n');
}

// Facebook listings only: refurbished units carry a 3-month warranty (owner, 2026-11-05).
// The pickup address is deliberately NOT in the caption on this profile.
export function fbWarrantyMonths(u) { return u.condition === 'Refurbished' ? REFURBISHED_WARRANTY_MONTHS : u.warrantyMonths; }

// `partner` (optional) = { code, pct } for a LEAD GENERATOR's posting: their own link and discount code replace nothing else;
// the same facts, the same public price. Without it the caption is exactly what it always was.
export function fbCaption(u, partner = null) {
  const lines = [];
  lines.push(`${[u.make, u.model].filter(Boolean).join(' ')} ${u.category || ''}`.trim());
  lines.push('');
  lines.push(fbDescription(u));
  lines.push('');
  lines.push(`Condition: ${u.condition || 'Tested & Working'}. ${CONDITION_LINE[u.condition] || CONDITION_LINE['Tested & Working']}`);
  lines.push(`Backed by our ${warrantyPhrase(fbWarrantyMonths(u))}.`);
  if (isFinalSale(u.price, u.compareAt, u.id)) lines.push('Final sale: no refunds or exchanges.');
  if (u.compareAt && u.compareAt > u.price) lines.push(`Retail ${money(u.compareAt)} - ours ${money(u.price)} + HST.`);
  else lines.push(`${money(u.price)} + HST.`);
  lines.push('');
  lines.push('Delivery available across the GTA.');
  lines.push(`Model ${u.model || 'n/a'} | Ref ${u.id}`);
  if (partner && partner.code) {
    lines.push('');
    lines.push(`See it on bargainbay.ca: ${SITE_URL}${productPath(u)}${productPath(u).includes('?') ? '&' : '?'}ref=${encodeURIComponent(partner.code)}`);
    if (partner.pct > 0) lines.push(`Use code ${partner.code} at checkout for ${partner.pct}% off.`);
  }
  lines.push('');
  lines.push('Check out my profile to see all of our other listings.');
  lines.push('Message me for more info.');
  return lines.join('\n');
}

// Stock picture first (as on the site), then photos of the actual unit. Each is labelled so staff
// know which they are posting; a unit with real photos should lead with those on Marketplace.
export function fbPhotos(u) {
  const out = [];
  if (hasRealImage(u)) out.push({ kind: 'stock', url: abs(imageFor(u)) });
  for (const p of u.photos || []) if (p?.url) out.push({ kind: 'unit', url: abs(p.url) });
  for (const p of u.rsopsPhotos || []) if (p?.url) out.push({ kind: 'unit', url: abs(p.url) });
  return out;
}

export function fbListing(u, partner = null) {
  return { sku: u.id, make: u.make, model: u.model, category: u.category, condition: u.condition,
    price: Math.round(Number(u.price)), title: fbTitle(u), caption: fbCaption(u, partner), photos: fbPhotos(u) };
}
