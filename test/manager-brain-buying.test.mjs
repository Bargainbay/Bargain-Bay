// The Manager's buying judgement: lots, bids, repairs, parts, days to sell,
// price tests, problem models, space, the wishlist and sets.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { TOOLS_BUY, NAMES_BUY, GATED_BUY, runToolBUY, readBackBUY } from '../lib/manager-brain-buying.js';

suite('manager — buying judgement');

const ago = (days) => new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
const row = (sku, o = {}) => ({
  sku, row: 1, lot: 'L-1', category: 'Refrigerator', make: 'LG', model: 'LRFCS2503S', description: 'LG 36" fridge',
  serial: '', vendor: 'SecondShop', invoice: 'PS-1', dateReceived: ago(100), retail: '$2,000', condition: 'Refurbished',
  status: 'Tested Working', cost: '400', partsCost: '', totalCost: '450', price: '1000', notes: '', soldPrice: '', dateSold: '', ...o
});
const sold = (sku, price, days, o = {}) => row(sku, { status: 'Sold', soldPrice: String(price), dateSold: ago(days), ...o });

const HISTORY = [
  sold('A1', 900, 90), sold('A2', 1000, 80), sold('A3', 1100, 70),
  row('A4'), row('A5', { dateReceived: ago(5) }),
  row('S1', { status: 'Salvage For Parts Only', cost: '', totalCost: '', price: '' }),
  row('W1', { lot: 'L-2', category: 'Washer', model: 'WM4000HWA', description: 'LG washer', invoice: 'PS-2', price: '600', cost: '200', totalCost: '200' }),
  row('D1', { lot: 'L-2', category: 'Dryer', model: 'DLEX4000W', description: 'LG dryer', invoice: 'PS-2', price: '600', cost: '200', totalCost: '200' })
];

const log = [];
const said = async (...a) => { log.push(a); };
const ask = (report, input = {}, rows = HISTORY) =>
  runToolBUY('buying_insight', { report, ...input }, { readTracker: async () => rows }, said);
const record = (input, extra = {}) =>
  runToolBUY('buying_record', input, { readTracker: async () => HISTORY, callId: 1, dept: 'gm', ...extra }, said);

async function db(fn) {
  const { done } = await withTestDb();
  try { log.length = 0; await fn(); } finally { done(); }
}

test('two small tools, only the writing one gated', () => {
  equal(TOOLS_BUY.length, 2);
  equal([...NAMES_BUY], ['buying_insight', 'buying_record']);
  equal(GATED_BUY, ['buying_record']);
});

test('an unreadable or empty tracker is an error, never all fine', () => db(async () => {
  const r = await runToolBUY('buying_insight', { report: 'sets' }, { readTracker: async () => { throw new Error('Quota exceeded'); } }, said);
  assert(/could not read the tracker/.test(r.error) && !r.headline, JSON.stringify(r));
  assert(/empty/.test((await ask('lot_scorecard', {}, [])).error));
}));

test('every report answers with a headline and at most eight rows', () => db(async () => {
  for (const report of TOOLS_BUY[0].input_schema.properties.report.enum) {
    const r = await ask(report, report === 'repair_or_scrap' ? { unit: 'A4' } : report === 'bid_ceiling' ? { model: 'LRFCS2503S' }
      : report === 'days_to_sell' ? { model: 'LRFCS2503S' } : {});
    assert(!r.error && typeof r.headline === 'string' && r.rows.length <= 8, `${report}: ${JSON.stringify(r)}`);
  }
  equal(log.length, 0);
}));

test('a lot with a missing cost is not given a profit', () => db(async () => {
  const r = await ask('lot_scorecard', { lot: 'L-1' });
  equal([r.summary.sold, r.summary.unsold, r.summary.scrapped, r.summary.revenue], [3, 2, 1, 3000]);
  equal([r.summary.earnedSoFar, r.summary.cost, r.summary.profitOnSoldWithCost], [null, null, 1650]);
  assert(/cannot be totalled/.test(r.headline), r.headline);
  const full = await ask('lot_scorecard', { lot: 'L-1' }, HISTORY.filter((u) => u.sku !== 'S1'));
  equal(full.summary.earnedSoFar, 3000 - 5 * 450);
}));

test('a real sale line beats the tracker, and a cancelled one does not count', () => db(async () => {
  const order = async (status, sku, price) => {
    const { rows } = await query(`INSERT INTO orders (email, status) VALUES ('a@x.ca',$1) RETURNING id`, [status]);
    await query('INSERT INTO order_items (order_id, sku, title, price) VALUES ($1,$2,$2,$3)', [rows[0].id, sku, price]);
  };
  await order('delivered', 'A1', 500);
  await order('cancelled', 'A4', 999);
  const r = await ask('lot_scorecard', { lot: 'L-1' });
  equal([r.summary.sold, r.summary.revenue], [3, 2600]);
}));

test('bid ceiling from history, and none where there is none', () => db(async () => {
  const r = await ask('bid_ceiling', { margin_pct: 50, items: [{ model: 'LRFCS2503S', qty: 2 }, { make: 'Bosch', category: 'Dishwasher', qty: 1 }] });
  // Settled: 3 sold, 1 unsold over 90 days, 1 scrapped = 60%; repairs $50 each.
  equal(r.rows[0].ceilingEach, Math.round(1000 * 0.6 * 0.5 - 50));
  equal(r.rows[1].ceilingEach, null);
  assert(/2 of 3/.test(r.headline), r.headline);
}));

test('repair or scrap', () => db(async () => {
  assert(/^Repair A4/.test((await ask('repair_or_scrap', { unit: 'A4', parts_cost: 100, labour_cost: 50 })).headline));
  assert(/^Do not repair/.test((await ask('repair_or_scrap', { unit: 'A4', parts_cost: 1200 })).headline));
  assert(/tell me the parts/.test((await ask('repair_or_scrap', { unit: 'A4' })).headline));
  assert(/Which SKU/.test((await ask('repair_or_scrap', { unit: 'LRFCS2503S' })).error));
}));

test('harvest compares stripped history with the unit whole', () => db(async () => {
  assert(/cannot compare/.test((await ask('harvest', { unit: 'A4' })).headline));
  const { rows } = await query(`INSERT INTO parts (name) VALUES ('Compressor') RETURNING id`);
  await query(`INSERT INTO part_moves (part_id, qty, est_value, reason, ref) VALUES ($1,1,1500,'harvest','S1')`, [rows[0].id]);
  assert(/^Strip A4/.test((await ask('harvest', { unit: 'A4' })).headline));
}));

test('days to sell', () => db(async () => {
  const r = await ask('days_to_sell', { unit: 'A4' });
  equal([r.sample, r.typicalDays, r.stillUnsold], [3, 20, 2]);
  assert(/Not enough/.test((await ask('days_to_sell', { category: 'Washer', make: 'LG' })).headline));
}));

test('price test: proposed, recorded only for real, no price changed', () => db(async () => {
  assert(/Nothing has been changed/.test((await ask('price_test')).headline));
  const input = { action: 'price_test_start', sku_a: 'A4', price_a: 1000, sku_b: 'A5', price_b: 900 };
  assert(/does not change/.test(await readBackBUY('buying_record', input, { readTracker: async () => HISTORY })));
  assert((await record(input, { dry: true })).said.startsWith('I would record'));
  equal((await query('SELECT count(*)::int AS n FROM manager_price_tests')).rows[0].n, 0);
  assert((await record(input)).ok);
  assert(/already in open test/.test((await record(input)).error));
  assert(/under what/.test((await record({ ...input, price_b: 10 })).error));
  assert(/not similar/.test((await record({ ...input, sku_b: 'W1' })).error));
  const r = await ask('price_test');
  assert(/neither has sold/.test(r.headline) && r.missing.some((m) => /A5/.test(m)), JSON.stringify(r));
  equal(log.length, 1);
  equal((await query('SELECT count(*)::int AS n FROM clearance')).rows[0].n, 0);
}));

test('problem models from service calls and refunds', () => db(async () => {
  assert(/No model/.test((await ask('problem_models')).headline));
  for (let i = 0; i < 2; i++) {
    await query(`INSERT INTO service_tickets (ticket_number, appliance, issue) VALUES ($1,'LG fridge LRFCS2503S','warm')`, [`SC-${i}`]);
  }
  await query(`INSERT INTO service_tickets (ticket_number, appliance) VALUES ('SC-9','a stove')`);
  const r = await ask('problem_models');
  equal([r.rows[0].serviceCalls, r.rows[0].sold], [2, 3]);
  assert(r.missing.some((m) => /could not be tied/.test(m)), JSON.stringify(r));
}));

test('space cost uses the rent list, and says when there is none', () => db(async () => {
  const none = await ask('space_cost');
  equal(none.rentPerWeek, null);
  assert(none.missing.some((m) => /no rent/.test(m)));
  await query(`INSERT INTO recurring_costs (name, category, amount, frequency, starts_on) VALUES ('Unit','Rent',400,'weekly','2020-01-01')`);
  const r = await ask('space_cost');
  equal([r.rentPerWeek, r.sample, r.rows.length], [400, 5, 4]);
}));

test('wishlist: recorded, matched, never messaged, never loosened', () => db(async () => {
  assert((await record({ action: 'wish_add', who: 'Ann', wants: 'LG washer', max_price: 700 })).ok);
  assert(/already on the wishlist/.test((await record({ action: 'wish_add', who: 'Ann', wants: 'LG washer' })).error));
  await record({ action: 'wish_add', who: 'Bo', wants: 'Bosch washer' });
  const r = await ask('wishlist');
  equal(r.rows.map((x) => [x.who, x.matches.map((m) => m.sku)]), [['Ann', ['W1']], ['Bo', []]]);
  assert(/close Ann/.test(await readBackBUY('buying_record', { action: 'wish_close', who: 'Ann' })));
  assert((await record({ action: 'wish_close', who: 'Ann' })).ok);
  equal((await ask('wishlist')).rows.length, 1);
}));

test('sets stay above cost and skip uncosted singles', () => db(async () => {
  const r = await ask('sets');
  equal([r.rows[0].skus, r.rows[0].packagePrice], [['W1', 'D1'], 1140]);
  const thin = HISTORY.map((u) => (['W1', 'D1'].includes(u.sku) ? { ...u, cost: '600', totalCost: '600' } : u));
  equal((await ask('sets', {}, thin)).rows.length, 0);
  const blind = HISTORY.map((u) => (u.sku === 'D1' ? { ...u, cost: '', totalCost: '0' } : u));
  const b = await ask('sets', {}, blind);
  assert(b.rows.length === 0 && b.missing.length === 1, JSON.stringify(b));
}));
