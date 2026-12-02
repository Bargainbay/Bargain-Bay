// "Tell me when one arrives": what a shopper asked for, and what matches it. Pure and client-safe.
import { COLLECTIONS, collectionFilter } from './constants';
import { WIDTH_OPTIONS, fitsWidth } from './widths';

export const ALERT_COLLECTIONS = COLLECTIONS.filter((c) => c.cats);
export const ALERT_DAYS = 180;

export const alertConsentText = (channel) => (channel === 'sms'
  ? 'Text me when a matching appliance arrives at Bargain Bay (RS Solutions, 1135 Squires Beach Rd, Pickering, ON; sales@bargainbay.ca). Alerts last 6 months. Message and data rates may apply. Reply STOP to unsubscribe.'
  : 'Email me when a matching appliance arrives at Bargain Bay (RS Solutions, 1135 Squires Beach Rd, Pickering, ON; sales@bargainbay.ca). Alerts last 6 months, and every email has a link to stop them.');

export function normalizeCriteria(input = {}) {
  const collection = ALERT_COLLECTIONS.some((c) => c.slug === input.collection) ? input.collection : null;
  if (!collection) return null;
  const price = Math.round(Number(input.maxPrice));
  const width = Number(input.maxWidth);
  return {
    collection,
    maxPrice: Number.isFinite(price) && price > 0 && price < 100000 ? price : null,
    maxWidth: WIDTH_OPTIONS.includes(width) ? width : null
  };
}

export function matchesAlert(unit, c) {
  if (unit.comingSoon || unit.marketplace || unit.vesta) return false;
  if (!collectionFilter(c.collection)(unit)) return false;
  if (c.maxPrice && !(Number(unit.price) <= c.maxPrice)) return false;
  if (c.maxWidth && !fitsWidth(unit.widthIn, c.maxWidth)) return false;
  return true;
}

export function describeAlert(c) {
  const label = ALERT_COLLECTIONS.find((x) => x.slug === c.collection)?.label || 'Appliances';
  return [label, c.maxPrice ? `up to $${c.maxPrice}` : null, c.maxWidth ? `up to ${c.maxWidth}" wide` : null].filter(Boolean).join(', ');
}
