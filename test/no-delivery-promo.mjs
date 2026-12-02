// A dated free-delivery week (PROMO_FREE_DELIVERY) changes what checkout charges, so a test with
// fixed delivery figures would fail only while one is running. This switches it off around a test.
// Not a *.test.mjs, so the runner does not treat it as a test.
import { PROMO_FREE_DELIVERY } from '../lib/delivery-zones.js';

export async function withoutDeliveryPromo(fn) {
  const zones = PROMO_FREE_DELIVERY.zones;
  PROMO_FREE_DELIVERY.zones = [];
  try { return await fn(); } finally { PROMO_FREE_DELIVERY.zones = zones; }
}
