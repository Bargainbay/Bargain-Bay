// Five things he can say: close a stop, fix a clock, record gas, book in a
// drop-off, order a part. Each is checked for the question it asks back, the
// practice call, and the write.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createJob, ensureJobSchema } from '../lib/jobs.js';
import { TOOLS_G, runToolG, readBackG, precheckG } from '../lib/manager-tools-g.js';
import { torontoToday } from '../lib/constants.js';

suite('manager — stops, clocks, gas, drop-offs, part orders');

async function inDb(fn) {
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    const log = [];
    const said = async (...a) => { log.push(a); };
    const run = (name, input, ctx = {}) => runToolG(name, input, { callId: 1, dept: 'gm', ...ctx }, said);
    await fn(run, log);
  } finally {
    done();
  }
}

const count = async (sql) => (await query(sql)).rows.length;
const job = (customerName) => createJob({ type: 'delivery', customerName, address: '1 Main St', city: 'Ajax' }, { name: 'Test' });

test('every tool has a name and a schema', () => {
  equal(TOOLS_G.map((t) => t.name), ['finish_stop', 'fix_shift', 'record_gas', 'book_dropoff', 'order_part']);
});

test('two matching stops is a question; a practice call and a missing reason change nothing', () => inDb(async (run) => {
  await job('Ariel Gomez');
  await job('Ariel Singh');
  assert(/Which one/.test((await run('finish_stop', { who: 'Ariel', outcome: 'done' })).error));
  assert(/Why did it fail/.test((await run('finish_stop', { who: 'Gomez', outcome: 'failed' })).error));
  const dry = await run('finish_stop', { who: 'Gomez', outcome: 'done' }, { dry: true });
  assert(/^I would mark RS-/.test(dry.said), JSON.stringify(dry));
  equal(await count(`SELECT 1 FROM jobs WHERE status IN ('done','failed')`), 0);
}));

test('a failed stop records why, and cannot be closed twice', () => inDb(async (run, log) => {
  await job('Ariel Gomez');
  const r = await run('finish_stop', { who: 'Ariel', outcome: 'failed', reason: 'no_answer' });
  assert(r.ok && /Nobody home/.test(r.said), JSON.stringify(r));
  equal((await query('SELECT status, fail_reason FROM jobs')).rows[0], { status: 'failed', fail_reason: 'no_answer' });
  equal(log.length, 1);
  assert(/already failed/.test((await run('finish_stop', { who: 'Ariel', outcome: 'done' })).error));
}));

test('done on a Bargain Bay delivery moves the order to delivered', () => inDb(async (run) => {
  const { rows: [o] } = await query(
    `INSERT INTO orders (order_number, name, email, phone, address, city, delivery_method, status, subtotal, hst, total)
     VALUES ('BB-9001','Ariel Gomez','a@example.com','4165550100','1 Main St','Ajax','delivery','confirmed',100,13,113) RETURNING id`);
  await job('Ariel Gomez');
  await query('UPDATE jobs SET order_id = $1', [o.id]);
  assert(/emails the customer/.test(await readBackG('finish_stop', { who: 'BB-9001', outcome: 'done' })));
  const r = await run('finish_stop', { who: 'BB-9001', outcome: 'done' });
  assert(r.ok && /BB-9001 is delivered/.test(r.said), JSON.stringify(r));
  equal((await query('SELECT status FROM orders')).rows[0].status, 'delivered');
}));

const employee = async (name) => (await query(
  `INSERT INTO employees (email, name, hourly_rate) VALUES ($1, $2, 20) RETURNING id`,
  [`${name.replace(/\W/g, '').toLowerCase()}@example.com`, name])).rows[0].id;
const yesterdayShift = async (id) => (await query(
  `INSERT INTO staff_shifts (employee_id, started_at, rate)
   VALUES ($1, (($2::date - 1) + time '09:00') AT TIME ZONE 'America/Toronto', 20) RETURNING id`,
  [id, torontoToday()])).rows[0].id;
const clockOf = async () => (await query(
  `SELECT to_char(ended_at AT TIME ZONE 'America/Toronto', 'HH24:MI') AS t FROM staff_shifts ORDER BY id LIMIT 1`)).rows[0].t;

test('"John left at 6" fixes his open shift, after a read-back from the record', () => inDb(async (run) => {
  await yesterdayShift(await employee('John Tomais'));
  const back = await readBackG('fix_shift', { who: 'John', clock_out: '18:00' });
  assert(/John Tomais's staff shift/.test(back) && /still clocked in/.test(back) && /9 hours/.test(back), back);
  assert(/would change/.test((await run('fix_shift', { who: 'John', clock_out: '18:00' }, { dry: true })).said));
  equal(await clockOf(), null);
  const r = await run('fix_shift', { who: 'John', clock_out: '18:00' });
  assert(r.ok, JSON.stringify(r));
  equal(await clockOf(), '18:00');
  assert(/already what is on record/.test((await run('fix_shift', { who: 'John', clock_out: '18:00' })).error));
}));

test('two Johns is a question, and so is a person with two shifts', () => inDb(async (run) => {
  const a = await employee('John Tomais');
  const b = await employee('John Smith');
  await yesterdayShift(a);
  assert(/Which one/.test((await run('fix_shift', { who: 'John', clock_out: '18:00' })).error));
  await query(
    `INSERT INTO staff_shifts (employee_id, started_at, ended_at)
     VALUES ($1, (($2::date - 1) + time '06:00') AT TIME ZONE 'America/Toronto', (($2::date - 1) + time '07:00') AT TIME ZONE 'America/Toronto')`,
    [a, torontoToday()]);
  const two = await run('fix_shift', { who: 'John Tomais', clock_out: '18:00' });
  assert(/ref staff-\d+/.test(two.error), JSON.stringify(two));
  assert(b);
}));

test('a driver shift is fixed through the driver clock', () => inDb(async (run) => {
  const { rows: [u] } = await query(`INSERT INTO users (email, password_hash, name, is_driver) VALUES ('n@example.com','x','Nicholas Carter', true) RETURNING id`);
  await query(`INSERT INTO driver_shifts (user_id, driving, started_at) VALUES ($1, false, (($2::date - 1) + time '08:00') AT TIME ZONE 'America/Toronto')`, [u.id, torontoToday()]);
  const r = await run('fix_shift', { who: 'Nicholas', clock_out: '17:30' });
  assert(r.ok, JSON.stringify(r));
  equal((await query(`SELECT to_char(ended_at AT TIME ZONE 'America/Toronto','HH24:MI') AS t FROM driver_shifts`)).rows[0].t, '17:30');
}));

test('gas lands on the named van; two vans is a question; a repeat is called out', () => inDb(async (run) => {
  await query(`INSERT INTO vehicles (name) VALUES ('20ft Box Truck'), ('Cargo Van'), ('Small Van')`);
  assert(/Which one/.test((await run('record_gas', { amount: 80, van: 'van' })).error));
  assert(/The vans are/.test((await run('record_gas', { amount: 80, van: 'pickup' })).error));
  assert(/would record \$80\.00 of gas on 20ft Box Truck/.test((await run('record_gas', { amount: 80, van: 'box truck' }, { dry: true })).said));
  equal(await count('SELECT 1 FROM dispatch_expenses'), 0);
  const r = await run('record_gas', { amount: 80, van: 'box truck' });
  assert(r.ok, JSON.stringify(r));
  const { rows: [e] } = await query('SELECT e.kind, e.amount, v.name FROM dispatch_expenses e JOIN vehicles v ON v.id = e.vehicle_id');
  equal([e.kind, Number(e.amount), e.name], ['gas', 80, '20ft Box Truck']);
  assert(/ALREADY/.test(await readBackG('record_gas', { amount: 80, van: 'box truck' })));
}));

const fridge = { vendor: 'abi', make: 'Hisense', model: 'RQ22A4CSD', serial: 'SN12345', category: 'Refrigerator', condition: 'New Open Box', retail: 1800, cost: 900 };
const tracker = (held = {}) => {
  const added = [];
  return {
    added,
    heldUnitsLike: async () => ({ sameSerial: [], sameModel: [], rsops: [], ...held }),
    addConsignmentUnit: async (u) => { added.push(u); return { sku: 'VD-TEST', booked: true }; }
  };
};

test('a drop-off asks for what is missing and keeps the vendor spelling we have', () => inDb(async (run) => {
  await query(`INSERT INTO consignment_units (sku, vendor) VALUES ('VD-1', 'Abi')`);
  const t = tracker();
  assert(/serial number/.test((await run('book_dropoff', { ...fridge, serial: '' }, t)).error));
  assert(/would book in/.test((await run('book_dropoff', fridge, { ...t, dry: true })).said));
  equal(t.added.length, 0);
  const r = await run('book_dropoff', fridge, t);
  assert(r.ok && /VD-TEST/.test(r.said), JSON.stringify(r));
  equal([t.added[0].vendor, t.added[0].serial], ['Abi', 'SN12345']);
}));

test('a drop-off we may already have is refused or asked about, never just added', () => inDb(async (run) => {
  const same = tracker({ sameSerial: [{ sku: 'S-1', status: 'Tested Working' }] });
  assert(/already on the tracker as S-1/.test((await run('book_dropoff', { ...fridge, different_machine: true }, same)).error));
  const model = tracker({ sameModel: [{ sku: 'S-2', serial: 'OTHER' }] });
  assert(/different machine/.test((await run('book_dropoff', fridge, model)).error));
  assert(await precheckG('book_dropoff', fridge, model));
  equal(same.added.length + model.added.length, 0);
  assert((await run('book_dropoff', { ...fridge, different_machine: true }, model)).ok);
  assert(/S-2/.test(model.added[0].notes));
}));

test('ordering a part records a linked purchase order and says nothing was sent', () => inDb(async (run) => {
  const { rows: [s] } = await query(`INSERT INTO suppliers (name, name_key) VALUES ('Reliable Parts','reliableparts') RETURNING id`);
  await query(`INSERT INTO parts (part_number, name) VALUES ('W100','Oven igniter'), ('W200','Dryer igniter')`);
  assert(/Which one/.test((await run('order_part', { part: 'igniter', qty: 4 })).error));
  assert(/Which supplier/.test((await run('order_part', { part: 'W100', qty: 4 })).error));
  await query(`UPDATE parts SET preferred_supplier_id = $1 WHERE part_number = 'W100'`, [s.id]);
  assert(/would record/.test((await run('order_part', { part: 'W100', qty: 4 }, { dry: true })).said));
  equal(await count('SELECT 1 FROM purchase_orders'), 0);
  const r = await run('order_part', { part: 'W100', qty: 4 });
  assert(r.ok && /Nothing has been sent/.test(r.said), JSON.stringify(r));
  const { rows: [l] } = await query(
    `SELECT l.qty, p.vendor, p.supplier_id, x.part_number FROM purchase_order_lines l
       JOIN purchase_orders p ON p.id = l.po_id JOIN parts x ON x.id = l.part_id`);
  equal([l.qty, l.vendor, l.supplier_id, l.part_number], [4, 'Reliable Parts', s.id, 'W100']);
  assert(/ALREADY on order/.test(await readBackG('order_part', { part: 'W100', qty: 4 })));
}));
