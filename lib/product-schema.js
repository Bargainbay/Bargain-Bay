// What a product page tells Google about the unit's name and delivery (schema.org). Pure.
import { deliveryFeeForKm, DELIVERY_ZONES } from './delivery-zones';

export const SCHEMA_NAME_MAX = 150;

/** Google rejects a longer product name. Cut at a word, never mid-word. */
export function schemaName(name) {
  const s = String(name || '').trim();
  if (s.length <= SCHEMA_NAME_MAX) return s;
  const cut = s.slice(0, SCHEMA_NAME_MAX + 1);
  return cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : SCHEMA_NAME_MAX).replace(/[\s,;:(-]+$/, '');
}

/**
 * OUR units only. Delivery is priced by distance, so the page states the ceiling for local delivery
 * (the farthest zone, with the owner's catalog price if set). Times: prepared in 1-3 business days
 * (/policies/shipping), 3-7 in total as Merchant Center already declares.
 */
export function shippingSchema(overrides = {}) {
  const farthest = DELIVERY_ZONES[DELIVERY_ZONES.length - 1];
  const days = (minValue, maxValue) => ({ '@type': 'QuantitativeValue', minValue, maxValue, unitCode: 'DAY' });
  return {
    '@type': 'OfferShippingDetails',
    shippingRate: { '@type': 'MonetaryAmount', maxValue: deliveryFeeForKm(farthest.maxKm, overrides).fee, currency: 'CAD' },
    shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'CA', addressRegion: 'ON' },
    deliveryTime: { '@type': 'ShippingDeliveryTime', handlingTime: days(1, 3), transitTime: days(2, 4) }
  };
}
