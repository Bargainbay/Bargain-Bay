// The floor stock a wholesale buyer can put in a lot, priced server-side.
import { getAvailable } from './inventory';
import { decorate, isApprovedMember } from './pricing';
import { isStaff } from './auth';
import { consignedSkus } from './consignment';
import { lotUnitPrice, LOT_RATE, TRUCKLOAD_RATE } from './lot-rules';

const APPLIANCES = new Set(['Refrigerator', 'Range', 'Dryer', 'Washer', 'Dishwasher', 'Freezer', 'Wall Oven',
  'Cooktop', 'Range Hood', 'Microwave', 'Laundry Centre', 'Washer Dryer Combo']);

// Lots are for approved resellers only (owner, 2026-12-14). Staff see them too, to check and to help on a call.
export async function canBuyLots(session) {
  return !!session && (isStaff(session) || isApprovedMember(session));
}

// Our own stock only: no sellers' or Vesta units, nothing still on the way, and nothing we hold on
// consignment (Abi costs too much to sell at lot rates). `cost` is used for the floor and never returned.
// Pass the buyer's session: a unit never costs more in a lot than they pay for it on its own.
export async function lotStock(session) {
  const [units, consigned] = await Promise.all([getAvailable(), consignedSkus()]);
  const own = units.filter((u) => APPLIANCES.has(u.category) && !u.comingSoon && !u.marketplace && !u.vesta
    && !consigned.has(u.id) && !/^VD-/i.test(u.id) && Number(u.compareAt) > 0);
  const priced = await decorate(own, session);
  return priced.map((u) => {
    const base = { retail: Number(u.compareAt), sitePrice: Number(u.price) || 0, cost: Number(u.cost) || 0 };
    return {
      id: u.id,
      title: u.title || `${u.make} ${u.model}`,
      make: u.make,
      category: u.category,
      condition: u.condition,
      image: u.image,
      retail: base.retail,
      lot: lotUnitPrice(base, LOT_RATE),
      truckload: lotUnitPrice(base, TRUCKLOAD_RATE)
    };
  }).filter((u) => u.lot > 0 && u.truckload > 0)
    .sort((a, b) => a.lot - b.lot);
}
