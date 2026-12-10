import { suite, test, equal, assert } from './_harness.mjs';
import { applianceFamily, pedestalFamily, fits, quotePedestals } from '../lib/pedestal-rules.js';

suite('lib/pedestal-rules');

const app = (make, model, category = 'Dryer') => ({ make, model, category, price: 700, id: model });
const ped = (make, model, price = 200, floor = 0) => ({ make, model, category: 'Laundry Pedestal', price, floor, id: `${model}-${price}` });

test('a pedestal only fits its own maker and family', () => {
  assert(fits(ped('LG', 'WDP6B'), app('LG', 'DLEX6700B')));
  assert(fits(ped('LG', 'WD100CV'), app('LG', 'WM6700HBA', 'Washer')));
  assert(fits(ped('LG', 'WDP4V'), app('LG', 'DLE3400W')));
  assert(fits(ped('Electrolux', 'EPWD257UTT'), app('Electrolux', 'ELFE763CAT1')));
  assert(fits(ped('Electrolux', 'ELPWD27AA'), app('Electrolux', 'ELFE773CAA')));
  assert(fits(ped('Samsung', 'WE502NV'), app('Samsung', 'DVE46BB6700V')));
  assert(fits(ped('Samsung', 'WE402NV'), app('Samsung', 'DVE50R8500V')));
  assert(!fits(ped('Samsung', 'WE402NV'), app('Samsung', 'DVE46BB6700V')));
  assert(!fits(ped('Samsung', 'WE402NV'), app('Samsung', 'DV25B6800HW')));
  assert(!fits(ped('LG', 'WDP6B'), app('Samsung', 'DVE50R8500V')));
  equal(applianceFamily(app('LG', 'WKHC152HWA', 'Washer')), null);
  equal(pedestalFamily(app('LG', 'DLEX6700B')), null);
});

test('10% per pedestal, one per washer or dryer, never under the floor', () => {
  const dryer = app('LG', 'DLEX6700B');
  equal(quotePedestals([ped('LG', 'WDP6B', 200)]).discount, 0);
  equal(quotePedestals([dryer, ped('LG', 'WDP6B', 200)]).discount, 20);
  equal(quotePedestals([dryer, ped('LG', 'WDP6B', 200), ped('LG', 'WDP4V', 150)]).discount, 20);
  equal(quotePedestals([dryer, ped('LG', 'WDP6B', 200, 190)]).discount, 10);
  equal(quotePedestals([dryer, { ...ped('LG', 'WDP6B', 200), eligible: false }]).discount, 0);
});
