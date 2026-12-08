// Assigning a delivery from the Orders screen must reach the dispatch board, or say why it did not.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { ensureJobSchema } from '../lib/jobs.js';
import { assignDelivery } from '../lib/drivers.js';

suite('assign delivery reaches the board');

async function seed(client, jobs = []) {
  await ensureJobSchema();
  const d = (await client.query(`INSERT INTO users (email, name, password_hash, is_driver) VALUES ('d@x.ca','Nick','x',true) RETURNING id`)).rows[0];
  const o = (await client.query(
    `INSERT INTO orders (order_number, name, email, total, status, delivery_method, address, city, postal)
     VALUES ('BB-1483','Ariel','a@x.ca',904,'ready','delivery','83 Rolling Acres Dr','Whitby','L1R2C1') RETURNING id`)).rows[0];
  await client.query(`INSERT INTO order_items (order_id, sku, title, price) VALUES ($1,'FR-22','Fridge',904)`, [o.id]);
  let n = 6000;
  for (const status of jobs) {
    n += 1;
    await client.query(`INSERT INTO jobs (job_number, type, status, order_id, address, customer_name, job_date) VALUES ($1,'delivery',$2,$3,'83 Rolling Acres Dr','Ariel','2026-11-25')`, [`RS-${n}`, status, o.id]);
  }
  return { d, o };
}
const day = async (client, orderId) => (await client.query(`SELECT status, job_date::text AS d, driver_id FROM jobs WHERE order_id = $1 AND status <> 'cancelled' ORDER BY id`, [orderId])).rows;

test('no stop yet: one is created on the day, with the driver', async () => {
  const { client, done } = await withTestDb();
  try {
    const { d, o } = await seed(client);
    const r = await assignDelivery(o.id, { deliveryDate: '2026-12-07', driverId: d.id });
    assert(r.board.ok, JSON.stringify(r.board));
    const rows = await day(client, o.id);
    equal(rows.length, 1); equal(rows[0].d, '2026-12-07'); equal(rows[0].driver_id, d.id);
  } finally { done(); }
});

test('an earlier FAILED stop is reopened and rebooked, not left behind', async () => {
  const { client, done } = await withTestDb();
  try {
    const { d, o } = await seed(client, ['failed']);
    const r = await assignDelivery(o.id, { deliveryDate: '2026-12-07', driverId: d.id });
    assert(r.board.ok, JSON.stringify(r.board));
    const rows = await day(client, o.id);
    equal(rows.length, 1); equal(rows[0].d, '2026-12-07'); equal(rows[0].status, 'scheduled');
  } finally { done(); }
});

test('a CANCELLED stop is reopened too: one RS number per delivery, not a second one', async () => {
  const { client, done } = await withTestDb();
  try {
    const { d, o } = await seed(client, ['cancelled']);
    const r = await assignDelivery(o.id, { deliveryDate: '2026-12-07', driverId: d.id });
    assert(r.board.ok, JSON.stringify(r.board));
    equal(r.board.job, 'RS-6001');
    const all = (await client.query(`SELECT job_number, status, job_date::text AS d FROM jobs WHERE order_id = $1`, [o.id])).rows;
    equal(all.length, 1); equal(all[0].status, 'scheduled'); equal(all[0].d, '2026-12-07');
  } finally { done(); }
});

test('a stop marked DONE on an order that is not delivered is reopened too', async () => {
  const { client, done } = await withTestDb();
  try {
    const { d, o } = await seed(client, ['done']);
    const r = await assignDelivery(o.id, { deliveryDate: '2026-12-07', driverId: d.id });
    assert(r.board.ok, JSON.stringify(r.board));
    const rows = await day(client, o.id);
    equal(rows.length, 1); equal(rows[0].d, '2026-12-07'); equal(rows[0].status, 'scheduled');
  } finally { done(); }
});

test('but never undoes a delivery the order says happened: the screen is told why', async () => {
  const { client, done } = await withTestDb();
  try {
    const { d, o } = await seed(client, ['done']);
    await client.query(`UPDATE orders SET status = 'delivered' WHERE id = $1`, [o.id]);
    const r = await assignDelivery(o.id, { deliveryDate: '2026-12-07', driverId: d.id });
    equal(r.board.ok, false);
    assert(/RS-6001/.test(r.board.reason), r.board.reason);
    equal((await day(client, o.id))[0].status, 'done');
  } finally { done(); }
});

test('a live stop is chosen over an older closed one', async () => {
  const { client, done } = await withTestDb();
  try {
    const { d, o } = await seed(client, ['failed', 'scheduled']);
    const r = await assignDelivery(o.id, { deliveryDate: '2026-12-07', driverId: d.id });
    assert(r.board.ok, JSON.stringify(r.board));
    const rows = await day(client, o.id);
    equal(rows.find((x) => x.d === '2026-12-07').status, 'scheduled');
    equal(rows.find((x) => x.status === 'failed').d, '2026-11-25'); // the failed one is untouched
  } finally { done(); }
});

test('"already on the board" names the stop, its state and its day', async () => {
  const { client, done } = await withTestDb();
  try {
    const { o } = await seed(client, ['failed']);
    const { importOneBargainBayOrder } = await import('../lib/jobs.js');
    const msg = await importOneBargainBayOrder('BB-1483', {}).catch((e) => e.message);
    assert(/RS-6001 \(failed on 2026-11-25\)/.test(msg), msg);
    void o;
  } finally { done(); }
});
