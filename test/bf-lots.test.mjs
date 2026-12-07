// The Black Friday slides: every banner deal gets a slide; a model that sells out keeps one with a SOLD OUT stamp.
import { readFileSync } from 'node:fs';
import { suite, test, assert, equal } from './_harness.mjs';
import { productPath } from '../lib/constants.js';
import { mergeLots, lotsToSlides, firstLive } from '../lib/bf-lots.js';

const u = (id, make, model, price, compareAt, extra = {}) => ({
  id, make, model, price, compareAt, category: 'Refrigerator', title: `${make} 33 Inch French Door Refrigerator`,
  image: `https://x.test/${id}.jpg`, condition: 'New Scratch & Dent', onClearance: true, clearanceNote: 'Black Friday', ...extra
});

suite('black friday lots');
const stock = [
  u('F1', 'Whirlpool', 'WRS', 712, 1695),
  u('W1', 'Electrolux', 'EFLS', 799, 1343, { condition: 'Refurbished' }),
  u('R1', 'Cafe', 'CHS', 1499, 4499, { condition: 'Like New' }),
  u('D1', 'Maytag', 'MED', 1200, 1295),
  u('D2', 'Maytag', 'MED', 1100, 1295)
];

test('every banner deal gets a slide, whatever its condition, biggest saving first, one per model', () => {
  const slides = lotsToSlides(mergeLots([], stock), stock);
  equal(slides.map((s) => s.id), ['R1', 'F1', 'W1', 'D2']);
  equal(slides.map((s) => s.n), [1, 2, 3, 4]);
  equal(slides[3].left, 2); equal(slides[3].price, 1100);
  equal(slides[1].name, '33" French Door Fridge');
});

test('no banner, a seller, Vesta or coming soon: not on the slides', () => {
  const others = [
    u('N1', 'LG', 'A', 100, 900, { clearanceNote: 'Aged stock' }),
    u('N2', 'LG', 'B', 100, 900, { onClearance: false }),
    u('N3', 'LG', 'C', 100, 900, { vendor: { id: 1 } }),
    u('VS-1', 'LG', 'D', 100, 900),
    u('N5', 'LG', 'E', 100, 900, { comingSoon: { label: 'Coming soon' } })
  ];
  equal(mergeLots([], others).length, 0);
});

test('a model that sells out stays as a SOLD slide drawn from its snapshot, ranked where it was', () => {
  const lots = mergeLots([], stock);
  const live = stock.filter((x) => x.id !== 'F1');
  const slides = lotsToSlides(mergeLots(lots, live), live);
  equal(slides.length, 4);
  equal(slides[1].sold, true);
  equal(slides[1].price, 712); equal(slides[1].was, 1695);
  equal(slides[1].image, 'https://x.test/F1.jpg');
});

test('a model with another unit left has NOT sold out', () => {
  const lots = mergeLots([], stock);
  const live = stock.filter((x) => x.id !== 'D2');
  const maytag = lotsToSlides(mergeLots(lots, live), live).find((s) => s.make === 'Maytag');
  equal(maytag.sold, false); equal(maytag.id, 'D1'); equal(maytag.left, 1);
});

test('the SOLD slide shows the last price it was offered at', () => {
  let lots = mergeLots([], stock);
  const cheaper = stock.map((x) => (x.id === 'F1' ? { ...x, price: 650 } : x));
  lots = mergeLots(lots, cheaper);
  const gone = cheaper.filter((x) => x.id !== 'F1');
  equal(lotsToSlides(mergeLots(lots, gone), gone).find((s) => s.sold).price, 650);
});

test('a new deal is added; nothing new means the same list (no write)', () => {
  const lots = mergeLots([], stock);
  assert(mergeLots(lots, stock) === lots);
  const more = mergeLots(lots, [...stock, u('X1', 'GE', 'GTD', 400, 800)]);
  equal(more.length, lots.length + 1);
});

test('a deal taken off the sale while still listed is dropped, not stamped sold', () => {
  const lots = mergeLots([], stock);
  const off = stock.map((x) => (x.id === 'F1' ? { ...x, onClearance: false, clearanceNote: '' } : x));
  const slides = lotsToSlides(mergeLots(lots, off), off);
  equal(slides.length, 3);
  assert(slides.every((s) => !s.sold));
});

test('lots are saved at the PUBLIC price even when a signed-in member renders first', () => {
  const asMember = stock.map((x) => ({ ...x, clientPrice: x.price, price: Math.round(x.price / 2) }));
  equal(mergeLots([], asMember), mergeLots([], stock));
});

test('opens on the first slide still for sale', () => {
  const lots = mergeLots([], stock);
  const live = stock.filter((x) => x.id !== 'R1');
  equal(firstLive(lotsToSlides(lots, live)), 1);
  equal(firstLive([]), 0);
});

test('a blank brand is taken from a one-word title, and from nothing longer', () => {
  const rows = [u('M1', '', 'H1', 100, 900, { title: 'Miele' }), u('M2', '', 'H2', 100, 800, { title: '24in Column Freezer' })];
  equal(lotsToSlides(mergeLots([], rows), rows).map((s) => s.make), ['Miele', '']);
});

test('slide links use the public SKU, never the internal lot name', () => {
  const src = readFileSync(new URL('../components/BfSlides.jsx', import.meta.url), 'utf8');
  assert(!src.includes('/product/${s.id}'));
  equal(productPath('SS-Haulaways-020'), '/product/SS-HA-020');
});

