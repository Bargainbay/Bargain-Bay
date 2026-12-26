// Delivery pricing by distance from our Pickering warehouse. PURE and client-safe — because the
// checkout page previews the fee in the browser and /api/checkout prices it again on the server.
//
// Prices are the "RS Solutions Delivery Rate Sheet 2026" zones. The owner changes one in the
// service price catalog (/admin/sales-services): a service with the zone's NAME overrides its
// price. A zone with no price keeps the rate-sheet price — delivery must always be chargeable,
// so switching a zone "off" in the catalog does not stop checkout charging for delivery.
//
//   Zone A 0–50 km $94.99 · Zone B 51–100 km $139.99 · Zone C 101–150 km $224.99
//   Beyond Zone C: Zone C plus $2 for each km past 150 (one way, the sheet's own rule).
//   Distance unknown (no key, lookup failed, address not found): Zone A, flagged `verified: false`
//   so staff check the address — an invented distance would set a price.
import { charmPrice } from './constants';

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export const DELIVERY_ZONES = [
  { zone: 'A', name: 'Delivery – Zone A', maxKm: 50, fee: 94.99, label: 'Zone A (0–50 km)' },
  { zone: 'B', name: 'Delivery – Zone B', maxKm: 100, fee: 139.99, label: 'Zone B (51–100 km)' },
  { zone: 'C', name: 'Delivery – Zone C', maxKm: 150, fee: 224.99, label: 'Zone C (101–150 km)' }
];
export const PER_KM_BEYOND = 2;
// Free local delivery on orders over this, measured on the GOODS after any discount (before tax,
// add-ons and delivery). It waives OUR shipment's zone fee only: past 150 km is not "local", and a
// marketplace seller's own shipment is theirs to ship. An address we could not measure is treated as
// local (the fee is flagged for staff anyway).
export const FREE_DELIVERY_OVER = 5000;
// New arrivals week (owner, 2026-11-30): over $1,500 is enough, to Zone A only, for these Toronto days.
export const PROMO_FREE_DELIVERY = { from: '2026-12-02', to: '2026-12-08', over: 1500, zones: ['A'] };
// Holiday season stages, Pre-Boxing through Boxing Week (owner, 2026-12-14): the same offer again.
export const HOLIDAY_FREE_DELIVERY = { from: '2026-12-17', to: '2027-01-03', over: 1500, zones: ['A'] };
// Every dated offer. Exported so tests with fixed delivery figures switch ALL of them off.
export const DATED_DELIVERY_PROMOS = [PROMO_FREE_DELIVERY, HOLIDAY_FREE_DELIVERY];
const promoOn = (now) => { const d = torontoDay(now); return DATED_DELIVERY_PROMOS.find((p) => d >= p.from && d <= p.to) || null; };
const torontoDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
export function freeDeliveryOver(quote, now = new Date()) {
  const p = promoOn(now);
  return p && p.zones.includes(quote?.zone) ? p.over : FREE_DELIVERY_OVER;
}
// How far a free-delivery threshold reaches: the offer's own zone is 50 km, the standing rule 150.
export const freeDeliveryKm = (quote, now = new Date()) =>
  (freeDeliveryOver(quote, now) === FREE_DELIVERY_OVER ? DELIVERY_ZONES[DELIVERY_ZONES.length - 1] : DELIVERY_ZONES[0]).maxKm;
// The one-line wording for a shopper who has not given an address yet. Never a threshold without its distance.
export function freeDeliveryLine(now = new Date()) {
  const dollars = (n) => `$${n.toLocaleString('en-US')}`;
  const standing = `over ${dollars(FREE_DELIVERY_OVER)} within ${DELIVERY_ZONES[DELIVERY_ZONES.length - 1].maxKm} km`;
  const a = { zone: DELIVERY_ZONES[0].zone };
  const over = freeDeliveryOver(a, now);
  if (over === FREE_DELIVERY_OVER) return `free ${standing}`;
  const until = new Date(`${promoOn(now).to}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `free over ${dollars(over)} within ${freeDeliveryKm(a, now)} km until ${until}, or ${standing}`;
}
export const freeDeliveryApplies = (goodsAfterDiscount, quote, now = new Date()) =>
  !!quote && quote.zone !== 'beyond' && Number(goodsAfterDiscount) > freeDeliveryOver(quote, now);

function priceOf(z, overrides) {
  const o = overrides?.[z.name];
  return o && o.price != null && Number.isFinite(Number(o.price)) && Number(o.price) >= 0 ? charmPrice(o.price) : z.fee;
}

/**
 * @param {number|null} km driving distance from Pickering, or null when unknown
 * @param {Record<string,{price:number|null,active:boolean}>} overrides from the service catalog
 * @returns {{ fee:number, zone:string, label:string, km:number|null, verified:boolean }}
 */
export function deliveryFeeForKm(km, overrides = {}) {
  const a = DELIVERY_ZONES[0];
  const n = km == null || km === '' ? NaN : Number(km);
  if (!Number.isFinite(n) || n < 0) {
    return { fee: priceOf(a, overrides), zone: a.zone, label: `${a.label} — distance not verified`, km: null, verified: false };
  }
  for (const z of DELIVERY_ZONES) {
    if (n <= z.maxKm) return { fee: priceOf(z, overrides), zone: z.zone, label: z.label, km: n, verified: true };
  }
  const c = DELIVERY_ZONES[DELIVERY_ZONES.length - 1];
  const extraKm = Math.ceil(n - c.maxKm);
  return {
    fee: round2(priceOf(c, overrides) + extraKm * PER_KM_BEYOND), zone: 'beyond',
    label: `${Math.round(n)} km (Zone C + $${PER_KM_BEYOND}/km past ${c.maxKm} km)`, km: n, verified: true
  };
}

/**
 * What the delivery line comes to. Everything WE move is one shipment, priced by distance
 * (`zoneFee`); each marketplace seller who ships their own unit (lane C) is another, at the
 * flat `flatFee` — they do not ship from Pickering, so distance from it means nothing.
 */
export function deliveryTotal(items = [], zoneFee, flatFee, { free = false } = {}) {
  const laneC = new Set();
  let ours = false;
  for (const u of items) {
    if (u?.marketplace && u.lane === 'C') laneC.add(u.vendor?.id); else ours = true;
  }
  const shipments = (ours ? 1 : 0) + laneC.size;
  return { shipments, ours, total: round2((ours && !free ? zoneFee : 0) + laneC.size * flatFee), free: !!(ours && free) };
}
