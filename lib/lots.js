// The floor stock a wholesale buyer can put in a lot, priced server-side.
import { getAvailable } from './inventory';
import { decorate } from './pricing';
import { consignedSkus } from './consignment';
import { lotUnitPrice, LOT_RATE, TRUCKLOAD_RATE } from './lot-rules';

const APPLIANCES = new Set(['Refrigerator', 'Range', 'Dryer', 'Washer', 'Dishwasher', 'Freezer', 'Wall Oven',
  'Cooktop', 'Range Hood', 'Microwave', 'Laundry Centre', 'Washer Dryer Combo']);

// Our own stock only: no sellers' or Vesta units, nothing still on the way, and nothing we hold on
// consignment (Abi costs too much to sell at lot rates). `cost` is used for the floor and never returned.
export async function lotStock() {
  const [units, consigned] = await Promise.all([getAvailable(), consignedSkus()]);
  const own = units.filter((u) => APPLIANCES.has(u.category) && !u.comingSoon && !u.marketplace && !u.vesta
    && !consigned.has(u.id) && !/^VD-/i.test(u.id) && Number(u.compareAt) > 0);
  const priced = await decorate(own, null);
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
