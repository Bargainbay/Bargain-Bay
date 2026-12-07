// Pairs sold only as a set, for Google's two feeds: one entry, filed under the listed SKU, priced for both.
import { SET_LISTINGS, partnerOf } from './set-only';
import { setFigures } from './set-listing';
import { resolvePrices } from './pricing';
import { bestBundleDiscount } from './bundles';

/** `available` is getAvailable(): a pair with either half sold, held or not here yet has no entry. */
export async function availableSets(available) {
  const byId = new Map(available.filter((u) => !u.comingSoon).map((u) => [u.id, u]));
  const out = [];
  for (const [sku, listing] of Object.entries(SET_LISTINGS)) {
    const a = byId.get(sku);
    const b = byId.get(partnerOf(sku));
    if (!a || !b) continue;
    const priced = await resolvePrices([a, b], null);
    const pkg = await bestBundleDiscount([a, b], priced);
    out.push({ a, b, title: listing.title, price: setFigures(a, b, priced, pkg?.discount).current });
  }
  return out;
}
