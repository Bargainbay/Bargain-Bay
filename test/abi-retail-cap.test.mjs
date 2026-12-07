// Nothing a vendor dropped off is listed above retail (owner, 2026-11-30).
import { suite, test, assert, equal } from './_harness.mjs';
import { consignmentFloor, vendorListPrice } from '../lib/constants.js';
import { upgradeLegacyUplift, hasListRule, wrapPriceFormula } from '../lib/vendor-formula.js';
import { consignmentFloors, correctConsignmentCost, markConsignmentPaid } from '../lib/consignment.js';
import { withTestDb } from './db.mjs';

suite('the drop-off floor is capped at retail');

test('the floor stops at 90% of retail, never under cost, never over retail', () => {
  equal(consignmentFloor(799, 945), 850);
  equal(consignmentFloor(900, 945), 900);     // 90% would be under what we owe
  equal(consignmentFloor(1000, 945), 945);
  equal(consignmentFloor(850, 1199.99), 1020);
  equal(consignmentFloor(799), 959);          // no retail on record: nothing to cap against
  equal(consignmentFloor(0, 945), 0);
});

test('the floor read from the database uses the unit’s retail', async () => {
  const { client, done } = await withTestDb();
  try {
    const { ensureConsignmentSchema } = await import('../lib/consignment.js');
    if (ensureConsignmentSchema) await ensureConsignmentSchema();
    await client.query("INSERT INTO products (sku, price, compare_at) VALUES ($1, 803.25, 945)", ['VD-A']);
    await client.query("INSERT INTO consignment_units (sku, vendor, cost) VALUES ($1, 'Abi', 799), ($2, 'Abi', 500)", ['VD-A', 'VD-NOPRODUCT']);
    const floors = await consignmentFloors(['VD-A', 'VD-NOPRODUCT']);
    equal(floors.get('VD-A').floor, 850);
    equal(floors.get('VD-NOPRODUCT').floor, 600);
    equal((await consignmentFloors()).size, 2);
  } finally { done(); }
});

test('a condition the rule does not name is still held at retail', () => {
  equal(vendorListPrice(1100, 999, 'Abi', 'Tested & Working'), 999);
  equal(vendorListPrice(1100, 999, 'SecondShop', 'Tested & Working'), 1100);
});

suite('the old +20% buried in a tracker formula');

const OPTS = { vendorCell: 'H4', retailCell: 'K4', condCell: 'L4', rates: { nib: 90, nob: 85, refurb: 60 } };
const BASE = 'IF(K4<1000,MIN(MAX(K4*M4,N(W4)+250),K4*0.9),K4*M4)';
const legacy = wrapPriceFormula(`=${BASE}`, { vendorCell: 'H4', factor: '1.2' }).slice(1);
const nested = `=IF(L4="like new",ROUND(K4*M4,2),(IF(L4="x",MIN(K4,ROUND((${legacy})+K4*5/100,2)),(${legacy}))))`;

test('every copy is swapped for the list rule and the rest is untouched', () => {
  const out = upgradeLegacyUplift(nested, OPTS);
  assert(out && !out.includes('*1.2'), 'uplift gone');
  assert(hasListRule(out, OPTS), 'rule in');
  assert(out.startsWith('=IF(L4="like new",ROUND(K4*M4,2),(IF(L4="x",MIN(K4,ROUND((IF(LOWER(TRIM(H4))="abi",IF(AND('), 'outer layers kept');
  assert(out.endsWith(`,(${BASE})))))`) || out.includes(`(${BASE})`), 'original formula kept');
  equal((out.match(/\(/g) || []).length, (out.match(/\)/g) || []).length);
  equal(upgradeLegacyUplift(out, OPTS), null);   // idempotent
});

test('typed values and formulas without the uplift are left alone', () => {
  equal(upgradeLegacyUplift('399', OPTS), null);
  equal(upgradeLegacyUplift(`=${BASE}`, OPTS), null);
  equal(hasListRule(`=${BASE}`, OPTS), false);
});

suite('correcting a drop-off’s cost');

test('the amount owed follows, unless it has already been paid', async () => {
  const { client, done } = await withTestDb();
  try {
    await client.query("INSERT INTO consignment_units (sku, vendor, cost) VALUES ($1, 'Abi', 799)", ['VD-A']);
    const r = await correctConsignmentCost('VD-A', 600);
    assert(r.updated); equal(r.was, 799);
    equal((await consignmentFloors(['VD-A'])).get('VD-A').cost, 600);
    equal(await correctConsignmentCost('NOT-CONSIGNED', 600), null);
    await markConsignmentPaid('VD-A', { paidOn: '2026-11-30' });
    equal((await correctConsignmentCost('VD-A', 500)).updated, false);
    equal((await consignmentFloors(['VD-A'])).get('VD-A').cost, 600);
  } finally { done(); }
});
