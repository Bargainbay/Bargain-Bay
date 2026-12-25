import { suite, test, assert, equal } from './_harness.mjs';
import { minimumFor, minimumProblem, findUnder, isElectricStove } from '../lib/price-minimums.js';
import { unitPrices } from '../lib/pricing.js';

suite('price minimums: washers, dishwashers, electric stoves');

const u = (category, compareAt, extra = {}) => ({ id: 'X-1', make: 'LG', model: 'M1', category, compareAt, ...extra });
const electric = (compareAt) => u('Range', compareAt, { title: '30 Inch Electric Range' });

test('washers, dishwashers and electric stoves: 80% public, 70% members', () => {
  for (const unit of [u('Washer', 1000), u('Dishwasher', 1000), electric(1000)]) {
    equal(minimumFor(unit).public, 800);
    equal(minimumFor(unit).member, 700);
  }
  equal(minimumFor(electric(2000)).public, 1600);
});

test('an electric stove over $2,000 may go cheaper; a dear washer or dishwasher may not', () => {
  equal(minimumFor(electric(3000)).public, 2100);
  equal(minimumFor(electric(3000)).member, 1800);
  equal(minimumFor(u('Washer', 3000)).public, 2400);
  equal(minimumFor(u('Dishwasher', 3000)).public, 2400);
});

test('dryers, fridges, gas stoves and everything else are regular pricing', () => {
  for (const c of ['Dryer', 'Refrigerator', 'Range Hood', 'Laundry Pedestal', 'Cooktop', 'Washer Dryer Combo']) equal(minimumFor(u(c, 1000)), null);
  equal(minimumFor(u('Range', 1000, { title: '30 in Gas Range' })), null);
  equal(minimumFor(u('Washer', 0)), null);
});

test('tells an electric stove by its name or its model, and never guesses', () => {
  const stove = (model, title = '') => isElectricStove({ model, title });
  assert(stove('CHS90XM2NS5', 'Convection and Induction Slide-In Range, Platinum Glass'));
  assert(stove('YWFE50M4HS'));
  assert(!stove('WFG550S0LW1', 'Whirlpool WFG550S0LW1 Range'));
  assert(!stove('C2Y366', 'Dual Fuel Range with Electric Oven'));
  assert(!stove('ZZZ123', 'Range'));
});

test('the shop price and the member price are lifted to the minimum, even on a markdown', () => {
  const washer = u('Washer', 1000, { price: 500, cost: 200 });
  const shop = unitPrices(washer, { cl: { price: 450 } });
  assert(shop.price >= 800 && shop.price < 801, String(shop.price));
  const member = unitPrices(washer, { member: true });
  assert(member.price >= 700 && member.price < 701, String(member.price));
  assert(unitPrices(u('Dryer', 1000, { price: 500, cost: 200 })).price < 501, 'a dryer is left alone');
});

test('a price ending that is under by less than a dollar is fine', () => {
  equal(minimumProblem(u('Washer', 1000), 799.49), '');
  assert(minimumProblem(u('Washer', 1000), 700).includes('cannot go under'));
  assert(minimumProblem(u('Washer', 1000), 650, 'member').includes('member'));
});

test('finds public and member prices that are too low', () => {
  const r = findUnder([
    { unit: u('Washer', 1000), price: 600, memberPrice: 550 },
    { unit: u('Dishwasher', 1000, { id: 'X-2' }), price: 850, memberPrice: 750 },
    { unit: u('Dryer', 1000, { id: 'X-3' }), price: 100, memberPrice: 100 }
  ]);
  equal(r.checked, 2);
  equal(r.public.map((x) => x.sku).join(), 'X-1');
  equal(r.member.map((x) => x.sku).join(), 'X-1');
});

test('a unit the owner exempted keeps its own price', () => {
  const unit = { id: 'SS-114240-002', category: 'Dishwasher', compareAt: 2499.99, price: 624.99 };
  equal(minimumFor(unit), null);
  equal(minimumFor({ ...unit, id: undefined, sku: 'SS-114240-002' }), null);
  assert(minimumFor({ ...unit, id: 'X-1' }));
});

test('Midea top-load washers are $499.99 whatever the tracker or retail says', () => {
  for (const [model, price, compareAt] of [['MLTW52M2BGG', 759.99, 949.99], ['MLTW52M2BWW', 479.49, 599], ['MLV47C4AWW', 300, 700]]) {
    const unit = { id: 'X-2', make: 'Midea', model, category: 'Washer', price, compareAt };
    equal(unitPrices(unit).clientPrice, 499.99);
    equal(unitPrices(unit, { stage: 399.99 }).clientPrice, 499.99);
    assert(unitPrices(unit, { member: true }).price <= 499.99);
  }
  equal(unitPrices({ id: 'X-3', make: 'LG', model: 'WT8200CW', category: 'Washer', price: 500, compareAt: 1000 }).clientPrice, 800.49);
});
