// Create-your-own package: the saving grows with different appliances, matching brands add to it,
// and no unit is ever taken under its floor.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { DEFAULT_BUILD_RULES as R, quoteBuild, cleanBuildRules, missingKinds, rankPairs, brandKey } from '../lib/build-bundle-rules.js';
import { bestBuildDiscount, saveBuildRules, buildQuote } from '../lib/build-bundle.js';

suite('lib/build-bundle');

const u = (id, category, make, price = 1000, extra = {}) => ({ id, category, make, price, floor: 0, ...extra });

test('the discount grows with each different appliance', () => {
  const fridge = u('F', 'Refrigerator', 'LG');
  const range = u('R', 'Range', 'Bosch');
  const dish = u('D', 'Dishwasher', 'Beko');
  equal(quoteBuild([fridge], R).discount, 0);
  equal(quoteBuild([fridge, range], R).discount, 100);
  equal(quoteBuild([fridge, range, dish], R).discount, 240);
});

test('a Café stove with a Café fridge earns the matching-brand extra', () => {
  const q = quoteBuild([u('R', 'Range', 'Café'), u('F', 'fridge', 'GE Café')], R);
  equal(q.discount, 160);
  equal(q.brandPct, 3);
  equal(brandKey('Cafe'), brandKey('GE Café'));
});

test('two of a kind, accessories and cheap units are not pieces', () => {
  equal(quoteBuild([u('A', 'Refrigerator', 'LG'), u('B', 'Refrigerator', 'LG')], R).discount, 0);
  equal(quoteBuild([u('A', 'Refrigerator', 'LG'), u('V', 'Vacuum', 'LG')], R).discount, 0);
  equal(quoteBuild([u('A', 'Refrigerator', 'LG'), u('M', 'Microwave', 'LG', 150)], R).discount, 0);
});

test('a unit never goes under its floor', () => {
  const q = quoteBuild([u('F', 'Refrigerator', 'LG', 1000, { floor: 990 }), u('R', 'Range', 'Bosch', 1000, { floor: 1200 })], R);
  equal(q.discount, 10);
});

test('saved rates are bounded and a bigger set never earns less', () => {
  const r = cleanBuildRules({ tiers: [{ pieces: 2, pct: 90 }, { pieces: 3, pct: 1 }], brandPct: -4 });
  equal(r.tiers[0].pct, 30);
  equal(r.tiers[1].pct, 30);
  equal(r.brandPct, 0);
});

test('suggestions follow the room and prefer the same brand', () => {
  const kitchen = missingKinds([u('R', 'Range', 'Café')]);
  equal(kitchen[0], 'fridge');
  assert(!kitchen.includes('range'));
  equal(missingKinds([u('W', 'Washer', 'LG')]).join(), 'dryer');
  equal(missingKinds([u('C', 'Laundry Center', 'LG')]).length, 0);
  const ranked = rankPairs([u('1', 'Refrigerator', 'LG', 1000), u('2', 'Refrigerator', 'Café', 3000)], u('R', 'Range', 'Café', 1000));
  equal(ranked[0].id, '2');
});

test('at the till: member and clearance units earn nothing, and the switch turns it off', async () => {
  const { done } = await withTestDb();
  try {
    const items = [{ id: 'F', category: 'Refrigerator', make: 'LG', cost: 100 }, { id: 'R', category: 'Range', make: 'LG', cost: 100 }];
    const priced = (extra = {}) => new Map([['F', { price: 1000 }], ['R', { price: 1000, ...extra }]]);
    const hit = await bestBuildDiscount(items, priced());
    equal(hit.discount, 160);
    equal(hit.code, 'BUILD-2');
    equal(await bestBuildDiscount(items, priced({ onClearance: true })), null);
    equal(await bestBuildDiscount(items, priced({ isMemberPrice: true })), null);

    const units = items.map(({ cost, ...x }) => ({ ...x, price: 1000, title: x.id, model: x.id }));
    const costs = new Map(items.map((x) => [x.id, x.cost]));
    const out = await buildQuote(units, { skus: ['F'], anchor: 'F', costs });
    equal(out.suggestions[0].units[0].id, 'R');
    equal(out.suggestions[0].units[0].extraSaving, 160);
    assert(!JSON.stringify(out).includes('"cost"'), 'cost never leaves the server');

    await saveBuildRules({ enabled: false });
    equal(await bestBuildDiscount(items, priced()), null);
  } finally { done(); }
});
