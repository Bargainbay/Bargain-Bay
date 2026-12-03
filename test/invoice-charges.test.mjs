// What the driver's stop says was charged, and the invoice lines behind it.
import { suite, test, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { chargeSummary } from '../lib/invoice-charges.js';
import { ADDONS } from '../lib/addons.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { driverJobs } from '../lib/driver-jobs.js';

suite('lib/invoice-charges');

const svc = (description, amount, more = {}) => ({ description, amount, kind: 'service', ...more });
const by = (lines, stop) => Object.fromEntries(chargeSummary(lines, stop).map((r) => [r.key, r]));

test('delivery only: nothing else reads as charged', () => {
  const r = by([{ description: 'LG washer with install kit', amount: 500, kind: 'unit', sku: 'BB-1' }, svc('Delivery — Zone A', 94.99)]);
  equal(r.delivery.status, 'charged');
  equal(r.delivery.amount, 94.99);
  equal(r.install.status, 'none');
  equal(r.haul_away.status, 'none');
  equal(r.door_removal.status, 'none');
});

test('every checkout add-on lands in its own row', () => {
  for (const a of ADDONS) {
    const want = a.key === 'haul_away' ? 'haul_away' : a.key.endsWith('door_removal') ? 'door_removal' : 'install';
    const hit = chargeSummary([svc(a.name, a.price)]).filter((r) => r.status === 'charged').map((r) => r.key);
    equal(hit.join(), want, a.name);
  }
});

test('a negation, a combined line and a refund', () => {
  equal(by([svc('Delivery only, no installation', 90)]).install.status, 'none');
  equal(by([svc('Delivery and installation', 150)]).install.combined, true);
  equal(by([svc('Haul away', 20, { refunded: true })]).haul_away.status, 'refunded');
});

test('a tagged stop or a cash note is never answered "not on invoice"', () => {
  equal(by([svc('Delivery', 90)], { services: ['install'] }).install.status, 'check');
  equal(by([svc('Delivery', 90)], { cashNote: '$20 haul away at the door' }).haul_away.status, 'check');
});

test("a driver's stop carries the lines of a PAID invoice, never the cost, never a void one", async () => {
  const { client, done } = await withTestDb();
  try {
    await ensureJobSchema();
    const one = async (sql, args) => (await client.query(sql, args)).rows[0];
    const u = await one(`INSERT INTO users (email, name, password_hash) VALUES ('d@x.y','D','x') RETURNING id`);
    const o = await one(`INSERT INTO orders (order_number, name, email, total) VALUES ('BB-77','A','a@b.c',1) RETURNING id`);
    const inv = async (number, status) => one(
      `INSERT INTO invoices (number, email, status, subtotal, hst, total, order_id) VALUES ($1,'a@b.c',$2,94.99,12.35,107.34,$3) RETURNING id`,
      [number, status, o.id]);
    const live = await inv('INV-77', 'paid');
    const dead = await inv('INV-78', 'void');
    for (const id of [live.id, dead.id]) {
      await client.query(`INSERT INTO invoice_items (invoice_id, description, amount, kind, cost) VALUES ($1,'Delivery',94.99,'service',40)`, [id]);
    }
    await client.query(`INSERT INTO jobs (job_number, type, status, order_id, driver_id, job_date) VALUES ('RS-77','delivery','scheduled',$1,$2,(now() AT TIME ZONE 'America/Toronto')::date)`, [o.id, u.id]);
    const [stop] = (await driverJobs(u.id)).stops;
    equal(stop.invoiceNumber, 'INV-77');
    equal(stop.invoices.length, 1);
    equal(stop.invoices[0].lines[0].amount, 94.99);
    equal('cost' in stop.invoices[0].lines[0], false);
  } finally { done(); }
});
