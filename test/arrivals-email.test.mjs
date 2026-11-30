// A new-arrivals email can show the Like New lot, which the ordinary picker leaves out.
import { suite, test, equal, assert } from './_harness.mjs';
import { pickEmailDeals } from '../lib/campaign-design.js';
import { arrivalUnits } from '../lib/arrivals.js';

const u = (id, category, extra = {}) => ({ id, make: 'LG', model: id, category, price: 600, compareAt: 1000, condition: 'Like New', comingSoon: true, image: `/m/${id}.jpg`, title: category, ...extra });

suite('new arrivals email');
test('the ordinary picker leaves Like New out; the arrivals one shows the lot only', () => {
  const units = [u('S-ORD116275-001', 'Refrigerator'), u('S-ORD116275-002', 'Range'), u('OTHER-1', 'Dryer')];
  equal(pickEmailDeals(units).length, 0);
  const deals = pickEmailDeals(arrivalUnits(units), { allow: () => true });
  equal(deals.map((d) => d.id).sort().join(), 'S-ORD116275-001,S-ORD116275-002');
  assert(deals.every((d) => d.finalSale), '40% off is final sale and says so');
});
