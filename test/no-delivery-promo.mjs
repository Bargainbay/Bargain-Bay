// A dated free-delivery offer (DATED_DELIVERY_PROMOS) changes what checkout charges, so a test with
// fixed delivery figures would fail only while one is running. This switches them all off around a test.
// Not a *.test.mjs, so the runner does not treat it as a test.
import { DATED_DELIVERY_PROMOS } from '../lib/delivery-zones.js';

export async function withoutDeliveryPromo(fn) {
  const saved = DATED_DELIVERY_PROMOS.map((p) => p.zones);
  for (const p of DATED_DELIVERY_PROMOS) p.zones = [];
  try { return await fn(); } finally { DATED_DELIVERY_PROMOS.forEach((p, i) => { p.zones = saved[i]; }); }
}
