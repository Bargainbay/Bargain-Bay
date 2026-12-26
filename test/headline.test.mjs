import { suite, test, equal } from './_harness.mjs';
import { setAutoSpecs } from '../lib/model-specs.js';
import { withHeadline } from '../lib/headline.js';
import { setAutoRetail, withAutoRetail } from '../lib/auto-retail.js';
import { minimumFor } from '../lib/price-minimums.js';
import { priceTag } from '../lib/price-tag.js';
import { pricePrinted } from '../lib/retail-finder.js';

suite('titles and market prices');

test('a bare tracker row is titled from its specs, on the site and the sticker', () => {
  setAutoSpecs({ TESTRANGE1: { configuration: 'Slide-In Gas Range', capacity: '6.3 cu ft', finish: 'Stainless Steel', width_in: 29.9 } });
  const u = withHeadline({ id: 'A-1', make: 'LG', model: 'TESTRANGE1', category: 'Range', title: 'LG TESTRANGE1 Range', condition: 'New Scratch & Dent', price: 999 });
  equal(u.title, 'LG 30 Inch 6.3 Cu Ft Slide-In Gas Range, Stainless Steel - TESTRANGE1');
  const tag = priceTag(u);
  equal(tag.name, 'LG 30 Inch Slide-In Gas Range');
  equal(tag.detail, '6.3 cu ft · Stainless Steel');
  setAutoSpecs({});
});

test('a found market price fills only a blank, and never one below our price', () => {
  setAutoRetail({ M1: { price: 1500 }, M2: { price: 100 } });
  equal(withAutoRetail({ model: 'M1', price: 999, compareAt: 0 }).compareAt, 1500);
  equal(withAutoRetail({ model: 'M1', price: 999, compareAt: 1800 }).compareAt, 1800);
  equal(withAutoRetail({ model: 'M2', price: 999, compareAt: 0 }).compareAt, 0);
  const looked = withAutoRetail({ model: 'M1', price: 999, compareAt: 0 });
  equal(minimumFor({ ...looked, category: 'Range', title: 'Electric Range' }), null);
  setAutoRetail({});
});

test('a price counts only when the page prints it', () => {
  equal(pricePrinted(1999.99, 'Now only $1,999.99 at'), true);
  equal(pricePrinted(1999, 'Price $1999.00'), true);
  equal(pricePrinted(1999, 'Price $1,999.99'), false);
  equal(pricePrinted(999, 'model 999 $1,999'), false);
});
