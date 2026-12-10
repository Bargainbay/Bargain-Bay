// Server side of the pedestal saving (rules in lib/pedestal-rules.js).
import { consignmentFloors } from './consignment';
import { quotePedestals } from './pedestal-rules';

// What a cart saves on pedestals. `items` are catalogue units (they carry `cost`),
// `priced` is resolvePrices' map. `exclude` holds pedestals already inside a package
// price. Members, accepted offers, sellers' and Vesta units earn nothing. Never throws.
export async function pedestalDiscount(items, priced, { exclude = [] } = {}) {
  try {
    if (!items?.length) return { discount: 0, skus: [] };
    const floors = await consignmentFloors(items.map((u) => u.id));
    const skip = new Set(exclude);
    return quotePedestals(items.map((u) => {
      const p = priced.get(u.id);
      return {
        id: u.id, make: u.make, model: u.model, category: u.category,
        price: Number(p?.price ?? u.price) || 0,
        floor: floors.has(u.id) ? floors.get(u.id).floor : Number(u.cost) || 0,
        eligible: !skip.has(u.id) && !u.marketplace && !u.vesta && !p?.isMemberPrice && !p?.offerAccepted
      };
    }));
  } catch (e) {
    console.error('pedestal saving unavailable', e?.message || e);
    return { discount: 0, skus: [] };
  }
}
