// The new-arrivals banners claim only what the lot's live units support.
import { suite, test, equal, assert } from './_harness.mjs';
import { arrivalSlides, giveawaySlide } from '../lib/arrivals.js';
import { DEALS, heroFor, bannerFor } from '../lib/deals-config.js';
import { PROMO_FREE_DELIVERY } from '../lib/delivery-zones.js';

const u = (id, category, price, compareAt = 1000, extra = {}) =>
  ({ id, category, price, compareAt, condition: 'New Scratch & Dent', image: `/x/${id}.jpg`, title: category, ...extra });

suite('new arrivals banners');
test('three slides, counted from the lot only, claiming the smallest saving', () => {
  const s = arrivalSlides([
    u('S-ORD116275-001', 'Refrigerator', 600), u('S-ORD116275-002', 'Range', 550), u('S-ORD116275-003', 'Dryer', 600),
    u('S-ORD116275-004', 'Wall Oven', 600), u('S-ORD116275-005', 'Refrigerator', 100, 1000, { title: 'Wine Cooler Refrigerator' }),
    u('OTHER-1', 'Range', 900)
  ], 'perk');
  equal(s.length, 3);
  equal(s[0].line2, '40% less.');
  assert(s[0].sub.startsWith('5 appliances'));
  equal(s[0].images.join(), '/x/S-ORD116275-001.jpg,/x/S-ORD116275-002.jpg,/x/S-ORD116275-003.jpg', 'no wine cooler as the fridge');
  assert(s[2].images.includes('/x/S-ORD116275-004.jpg'));
  assert(!/one of a kind|gone|hurry/i.test(JSON.stringify(s)));
});
test('nothing from the lot, nothing shown', () => {
  equal(arrivalSlides([u('OTHER-1', 'Range', 500)], 'perk'), null);
});
test('the promo and the delivery rule run the same days, and the hero follows it', () => {
  const d = DEALS.find((x) => x.id === 'new-arrivals');
  equal(d.from, PROMO_FREE_DELIVERY.from);
  equal(d.to, PROMO_FREE_DELIVERY.to);
  const snap = { active: [{ ...d, coupon: null }], giveaway: false };
  equal(heroFor(snap).scene, 'arrivals');
  equal(bannerFor(snap).href, '/new-arrivals');
});
test('the giveaway slide goes to the rules page and never shows placeholder art', () => {
  const g = giveawaySlide('/x/styler.jpg');
  equal(g.href, '/giveaway');
  equal(g.images.join(), '/x/styler.jpg');
  equal(giveawaySlide('/stock/appliance.svg').images.length, 0);
  assert(!/one of a kind|gone|hurry/i.test(JSON.stringify(g)));
});
