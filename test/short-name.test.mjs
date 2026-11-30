// Banner names: size and kind, never the whole catalogue title.
import { suite, test, equal } from './_harness.mjs';
import { shortName } from '../lib/short-name.js';

suite('short names');
const cases = [
  ['Dishwasher', 'Cafe 24 Inch Fully Integrated Smart Built-In Dishwasher with 16 Place Settings, Stainless Steel - CDT875P2NS1', '24" Dishwasher'],
  ['Refrigerator', 'Whirlpool 33-inch W 21 cu. ft. Side by Side Refrigerator in Fingerprint Resistant - WRS321SDHZ', '33" Side-by-Side Fridge'],
  ['Freezer', '24in Built-In Column Freezer, Stainless Steel', '24" Column Freezer'],
  ['Range', 'Fulgor Milano Sofia 36 Inch Professional Gas Range with 6 Burners, 5.2 cu. ft. Capacity', '36" Gas Range'],
  ['Range', 'Frigidaire 30 Inch Electric Range with EvenTemp Cooktop and Steam Clean Oven, White', '30" Electric Range'],
  ['Refrigerator', 'Frigidaire 29.5 Inch 18.17 Cu. Ft. Garage Ready Top Freezer Refrigerator', 'Top-Freezer Fridge'],
  ['Dryer', 'Maytag 27” Electric Dryer', '27" Electric Dryer'],
  ['Washer', 'LG 5.5 cu ft Smart Top Load Washer, Alpine White', 'Top-Load Washer'],
  ['Laundry Center', 'Frigidaire Electric Washer/Dryer Laundry Center 4.5/5.5 Cu. Ft.', 'Laundry Centre'],
  ['Washer', 'Samsung WF42H5200AP/A2', 'Washer'],
  ['Microwave', 'Frigidaire 30 Inch Over-the-Range Microwave, 1.9 cu ft, Stainless Steel', '30" Over-the-Range Microwave'],
  ['Appliance', 'GE Dishwasher', 'Dishwasher'],
  ['Vacuum', 'Shark Robot Vacuum, Ultra Matrix Clean, Self-Empty Bagless Base', 'Robot Vacuum']
];
test('real catalogue titles become short names', () => {
  for (const [category, title, want] of cases) equal(shortName({ category, title }), want, title);
});
test('an unknown kind falls back to the first few words, never an empty name', () => {
  equal(shortName({ category: 'Appliance', title: 'Zephyr Presrv Dual Zone Cellar Thing Deluxe, Black' }), 'Zephyr Presrv Dual Zone Cellar');
  equal(shortName({}), 'Appliance');
});

test('a decimal width keeps its whole inches, never the digits after the point', () => {
  equal(shortName({ category: 'Dishwasher', title: 'Forno 28.14 in. Stainless Steel Hood Type Commercial Dishwasher' }), '28" Dishwasher');
});
