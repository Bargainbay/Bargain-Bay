import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { growthPlan } from '../lib/growth-rules.js';
import { growthReport } from '../lib/growth.js';

suite('growth plan — the size of the job');
test('five times the sales needs five times the units and stock', () => {
  const p = growthPlan({ sales: { revenue: 100000, units: 150, unitRevenue: 90000 }, stock: { onSale: 150 }, target: 500000, windowDays: 30.4, floor: { testedPerDay: 1 } });
  equal(p.monthlyRunRate, 100000);
  equal(p.timesToday, 5);
  equal(p.needed.unitsPerMonth, 750);
  equal(p.needed.unitsOnSaleNeeded, 750);
  equal(p.tightest.key, 'testing');
  equal(p.milestones[0].revenue, 150000);
});
test('no sales is said, not divided by', () => {
  const p = growthPlan({ sales: { revenue: 0, units: 0, unitRevenue: 0 }, target: 500000 });
  equal(p.enoughData, false);
});
test('a stage doing nothing is the tightest part', () => {
  const p = growthPlan({ sales: { revenue: 100000, units: 100, unitRevenue: 100000 }, target: 500000, stock: { onSale: 10 }, floor: { testedPerDay: 0 } });
  equal(p.tightest.key, 'testing');
  assert(p.tightest.stalled);
});

suite('growth report — the read');
test('counts sales before tax and leaves sold units out of stock', async () => {
  const { client, done } = await withTestDb();
  try {
    const o = (await client.query(`INSERT INTO orders (order_number,email,name,status,total,hst,subtotal) VALUES ('BB-G1','a@b.ca','A','confirmed',1130,130,1000) RETURNING id`)).rows[0].id;
    await client.query(`INSERT INTO order_items (order_id, sku, title, price) VALUES ($1,'S-1','Fridge',1000)`, [o]);
    await client.query(`INSERT INTO products (sku, title, price, active) VALUES ('S-1','Fridge',1000,true), ('S-2','Range',500,true)`);
    equal((await growthReport({})).target, 500000);   // his stated goal until he names another
    await growthReport({ target: 500000, remember: true });
    const r = await growthReport({});
    equal(r.target, 500000);
    equal(r.enoughData, true);
    equal(r.averageAppliancePrice, 1000);
    equal(r.stockNow.onSale, 1);
    equal(r.floorRead, false);
  } finally { done(); }
});
