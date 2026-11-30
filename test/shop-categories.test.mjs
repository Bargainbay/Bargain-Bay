// Categories on the shop: one name per kind of appliance, and filter counts that match what is on screen.
import { suite, test, equal } from './_harness.mjs';
import { normalizeCategory } from '../lib/category.js';
import { collectionFilter } from '../lib/constants.js';
import { filterUnits, facet, emptyCollectionSlugs } from '../lib/shop-facets.js';
import { addonsFor } from '../lib/addons.js';

suite('shop categories');

test('every laundry spelling lands in Washers & Dryers', () => {
  const inLaundry = collectionFilter('washers-dryers');
  for (const category of ['Laundry Centre', 'Laundry Center', 'laundry  centre', 'Washer Dryer Combo', 'Washer/Dryer Combo', 'All in One', 'Pedestal', 'Laundry Pedestal']) {
    equal(inLaundry({ category }), true, category);
  }
});

test('rows filed under Other / Appliance are placed by what they plainly are', () => {
  equal(normalizeCategory('Appliance', { title: 'ELECTROLUX EPWD257UTT', model: 'EPWD257UTT' }), 'Laundry Pedestal');
  equal(normalizeCategory('Other', { title: 'LG Styler Smart Steam Closet with Mirror Door', model: 'S3MFBN' }), 'Air Dresser');
  equal(normalizeCategory('Other', { title: 'Frigidaire Single-Door Freezer and Refrigerator Pairing Kit' }), 'Refrigerator Accessories');
  equal(normalizeCategory('Other', { title: 'Something unusual' }), 'Other');
  equal(normalizeCategory('Washer', { title: 'Washer with pedestal' }), 'Washer', 'a real category is never overridden');
  equal(normalizeCategory('Carpet Cleaner'), 'Vacuum');
  equal(normalizeCategory('Soundbar'), 'Soundbar', 'an unknown name is kept');
});

const U = (make, category, price = 700, condition = 'Like New') => ({ make, category, price, condition, kw: `${make} ${category}`.toLowerCase() });
const stock = [U('Frigidaire', 'Range'), U('Frigidaire', 'Wall Oven'), U('Frigidaire', 'Refrigerator'), U('Frigidaire', 'Refrigerator', 400), U('LG', 'Range')];
const asMap = (list) => Object.fromEntries(list.map((o) => [o.value, o.count]));

test('brand counts are for the collection on screen, not the whole store', () => {
  equal(asMap(facet(stock, { collection: 'ranges-ovens' }, 'make', 'make')), { Frigidaire: 2, LG: 1 });
});

test('each count equals what picking it shows', () => {
  const f = { collection: 'ranges-ovens', make: 'Frigidaire' };
  for (const o of facet(stock, f, 'cat', 'category', ['cat', 'style'])) {
    equal(filterUnits(stock, { ...f, cat: o.value }).length, o.count, o.value);
  }
  equal(asMap(facet(stock, { band: '0-500' }, 'make', 'make')), { Frigidaire: 1 });
});

test('a picked brand stays listed at 0 rather than vanishing', () => {
  equal(asMap(facet(stock, { collection: 'dishwashers', make: 'LG' }, 'make', 'make')), { LG: 0 });
});

test('a laundry centre is offered haul-away however it is spelled', () => {
  const keys = addonsFor({ id: 'A-1', category: 'Laundry Center' }).map((a) => a.key);
  equal(keys.includes('haul_away'), true);
});

test('the menu leaves out empty collections only, and hides nothing when the read came back empty', () => {
  const empty = emptyCollectionSlugs(stock);
  equal(empty.includes('tvs'), true);
  equal(empty.includes('ranges-ovens'), false);
  equal(empty.includes('under-500'), false);
  equal(emptyCollectionSlugs([...stock, U('LG', 'TV')]).includes('washers-dryers'), true);
  equal(emptyCollectionSlugs([]), []);
});
