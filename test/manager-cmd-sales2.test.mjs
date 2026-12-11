// "Change Peter's invoice", "add haul-away", "swap the fridge", a payment plan,
// a new address, a pickup time, the receipt, off the website, salvage, a package.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createJob, ensureJobSchema } from '../lib/jobs.js';
import { createAndSendInvoice, recordInvoicePayment } from '../lib/invoices.js';
import { runToolI, readBackI, precheckI, __setTrackerForTests, TOOLS_I, TIERS_I } from '../lib/manager-tools-i.js';
import { runToolF } from '../lib/manager-tools-f.js';

suite('manager — spoken sales commands, second set');

const ctx = { callId: 1, dept: 'sales', caller: 'Owner' };
const said = async () => {};
const run = (name, input, extra = {}) => runToolI(name, input, { ...ctx, ...extra }, said);

async function db(fn) {
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    // lib/invoices remembers "schema ready" across test databases, so add its newer columns here.
    await query(`
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS hide_hst_number boolean NOT NULL DEFAULT false;
      ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS final_sale boolean NOT NULL DEFAULT false;
      ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS retail_price numeric(10,2);
      ALTER TABLE order_items ALTER COLUMN sku DROP NOT NULL`);
    await fn();
  } finally {
    __setTrackerForTests(null);
    done();
  }
}

const unit = (sku, make, model, category, price) => query(
  `INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost)
   VALUES ($1,$2,$3,$4,$5,'Scratch & Dent',$6,$7,100)`,
  [sku, make, model, category, `${make} ${model} ${category}`, price, price * 2]);
const sell = (name, email, sku, amount = 1000, extra = {}) => createAndSendInvoice({
  name, email, phone: '4165550100', addHst: true, deliveryMethod: 'pickup', sendEmail: false,
  items: [{ description: `Fridge (${sku})`, sku, amount, kind: 'unit', warrantyMonths: 12 }], ...extra
});
const inv = async (number) => (await query('SELECT * FROM invoices WHERE number = $1', [number])).rows[0];
const items = async (number) => (await query(
  `SELECT it.description, it.sku, it.amount::float AS amount, it.kind FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id WHERE i.number = $1 ORDER BY it.id`, [number])).rows;
const held = async (sku) => (await query('SELECT 1 FROM reservations WHERE sku = $1 AND expires_at > now()', [sku])).rows.length;
const later = async (days) => (await query(
  `SELECT to_char((now() AT TIME ZONE 'America/Toronto')::date + $1::int, 'YYYY-MM-DD') AS d`, [days])).rows[0].d;

test('every gated tool is a real tool, and descriptions are short', () => {
  const names = new Set(TOOLS_I.map((t) => t.name));
  for (const n of Object.keys(TIERS_I)) assert(names.has(n), n);
  for (const t of TOOLS_I) assert(t.description.length < 220, t.name);
});

test('change the price: asks item or total, reads back, saves through the editor path', () => db(async () => {
  await unit('LG-1', 'LG', 'LRFCS2503S', 'Refrigerator', 1000);
  const made = await sell('Peter Jones', 'peter@example.com', 'LG-1', 1000, { memo: 'side door' });
  const ask = await precheckI('change_invoice_price', { who: 'Peter', price: 850 });
  assert(/Is \$850/.test(ask.error), ask.error);
  const input = { who: 'Peter', price: 850, means: 'item' };
  assert(/1,000.*850/.test(await readBackI('change_invoice_price', input)));
  const dry = await run('change_invoice_price', input, { dry: true });
  assert(/^would /.test(dry.said), JSON.stringify(dry));
  equal(Number((await inv(made.number)).total), 1130);
  const r = await run('change_invoice_price', input);
  assert(r.ok, JSON.stringify(r));
  equal(Number((await inv(made.number)).total), 960.5);
  equal((await inv(made.number)).memo, 'side door');
  const all = await run('change_invoice_price', { invoice: made.number, price: 904, means: 'total' });
  assert(all.ok, JSON.stringify(all));
  equal(Number((await inv(made.number)).total), 904);
  equal((await items(made.number))[0].amount, 800);
}));

test('two invoices for the name is a question, nothing changes', () => db(async () => {
  await unit('A-1', 'LG', 'M1', 'Refrigerator', 500);
  await unit('A-2', 'LG', 'M2', 'Refrigerator', 500);
  await sell('Peter Jones', 'peter@example.com', 'A-1', 500);
  await sell('Peter Singh', 'ps@example.com', 'A-2', 500);
  const r = await run('change_invoice_price', { who: 'Peter', price: 400, means: 'item' });
  assert(/More than one invoice/.test(r.error), JSON.stringify(r));
}));

test('add haul away, refuse a second without being told', () => db(async () => {
  await unit('LG-1', 'LG', 'LRFCS2503S', 'Refrigerator', 1000);
  const made = await sell('Peter Jones', 'peter@example.com', 'LG-1');
  assert(/What price/.test((await precheckI('add_invoice_service', { who: 'Peter', service: 'haul away' })).error));
  const r = await run('add_invoice_service', { who: 'Peter', service: 'haul-away', price: 40 });
  assert(r.ok, JSON.stringify(r));
  const lines = await items(made.number);
  equal([lines[1].description, lines[1].kind, lines[1].amount], ['Haul away', 'service', 40]);
  equal(Number((await inv(made.number)).total), 1175.2);
  assert(/already has/.test((await run('add_invoice_service', { who: 'Peter', service: 'Haul away', price: 40 })).error));
}));

test('swap the unit: new one held for the sale, old one free again', () => db(async () => {
  await unit('LG-1', 'LG', 'LRFCS2503S', 'Refrigerator', 1000);
  await unit('SS-2', 'Samsung', 'RF28R7351SR', 'Refrigerator', 1200);
  const made = await sell('Peter Jones', 'peter@example.com', 'LG-1');
  equal(await held('LG-1'), 1);
  const r = await run('swap_invoice_unit', { who: 'Peter', new_unit: 'Samsung fridge' });
  assert(r.ok, JSON.stringify(r));
  equal((await items(made.number))[0].sku, 'SS-2');
  equal((await items(made.number))[0].amount, 1000);
  equal([await held('LG-1'), await held('SS-2')], [0, 1]);
}));

test('a payment plan is dated follow-ups only, once', () => db(async () => {
  await unit('LG-1', 'LG', 'LRFCS2503S', 'Refrigerator', 1000);
  const made = await sell('Peter Jones', 'peter@example.com', 'LG-1', 500); // 565
  const input = { who: 'Peter', amount: 200, every: 'week', weekday: 'friday' };
  assert(/nothing is charged/.test(await readBackI('set_payment_plan', input)));
  const r = await run('set_payment_plan', input);
  assert(r.ok, JSON.stringify(r));
  const { rows } = await query(`SELECT title, to_char(due_on,'Dy') AS dow, owner_email FROM customer_tasks ORDER BY due_on`);
  equal(rows.length, 3);
  assert(rows.every((x) => x.dow === 'Fri' && x.owner_email === 'manager@bargainbay.ca'));
  assert(/165/.test(rows[2].title), rows[2].title);
  equal(Number((await inv(made.number)).total), 565);
  equal(Number((await query('SELECT count(*) AS n FROM invoice_payments')).rows[0].n), 0);
  assert(/already has a plan/.test((await run('set_payment_plan', input)).error));
}));

test('new address reaches the record, the order, the invoice and the open stop', () => db(async () => {
  await unit('LG-1', 'LG', 'LRFCS2503S', 'Refrigerator', 1000);
  await query(`INSERT INTO customers (email, name, phone, address, city, postal, notes) VALUES ('peter@example.com','Peter Jones','4165550100','1 Main St','Ajax','L1S 1A1','dog')`);
  const made = await sell('Peter Jones', 'peter@example.com', 'LG-1', 1000, {
    deliveryMethod: 'delivery', address: '1 Main St', city: 'Ajax', postal: 'L1S 1A1',
    items: [{ description: 'Fridge', sku: 'LG-1', amount: 1000, kind: 'unit' }, { description: 'Delivery', amount: 79, kind: 'service' }]
  });
  const orderId = (await inv(made.number)).order_id;
  await createJob({ type: 'delivery', source: 'bargain_bay', orderId, customerName: 'Peter Jones', phone: '4165550100', address: '1 Main St', city: 'Ajax', postal: 'L1S 1A1' });
  assert(/whole address/.test((await precheckI('change_customer_contact', { who: 'Peter', address: '9 Oak Ave' })).error));
  const r = await run('change_customer_contact', { who: 'Peter', address: '9 Oak Ave', city: 'Whitby', postal: 'l1n 2b2' });
  assert(r.ok && !/NOT changed/.test(r.said), JSON.stringify(r));
  for (const t of ['customers', 'orders', 'invoices', 'jobs']) {
    equal((await query(`SELECT address FROM ${t}`)).rows[0].address, '9 Oak Ave', t);
  }
  equal((await query('SELECT notes FROM customers')).rows[0].notes, 'dog');
}));

test('book a pickup time, one order per slot', () => db(async () => {
  await unit('LG-1', 'LG', 'M1', 'Refrigerator', 1000);
  await unit('LG-2', 'LG', 'M2', 'Refrigerator', 1000);
  await sell('Peter Jones', 'peter@example.com', 'LG-1');
  await sell('Maria Lopez', 'maria@example.com', 'LG-2');
  const date = await later(2);
  const r = await run('book_pickup_time', { who: 'Peter', date, time: '14:00' });
  assert(r.ok, JSON.stringify(r));
  equal((await query(`SELECT pickup_slot FROM orders WHERE name = 'Peter Jones'`)).rows[0].pickup_slot, `${date}T14:00`);
  assert(/cannot be booked/.test((await run('book_pickup_time', { who: 'Maria', date, time: '14:00' })).error));
  assert(/cannot be booked/.test((await run('book_pickup_time', { who: 'Maria', date, time: '09:00' })).error));
}));

test('a receipt is only for money paid, and says so when the email does not go', () => db(async () => {
  await unit('LG-1', 'LG', 'M1', 'Refrigerator', 1000);
  const made = await sell('Peter Jones', 'peter@example.com', 'LG-1');
  assert(/is open/.test((await precheckI('send_receipt', { who: 'Peter' })).error));
  await recordInvoicePayment((await inv(made.number)).id, { amount: 100, method: 'cash', silent: true });
  assert(/\$100.*1,030.*still owing/.test(await readBackI('send_receipt', { who: 'Peter' })));
  const r = await run('send_receipt', { who: 'Peter' }); // no email key in tests
  assert(/did NOT go/.test(r.error), JSON.stringify(r));
}));

test('take a unit off the website, and release_hold puts it back', () => db(async () => {
  await unit('LG-1', 'LG', 'LRFCS2503S', 'Refrigerator', 1000);
  assert((await run('unlist_unit', { unit: 'LG fridge' }, { dry: true })).ok);
  equal(await held('LG-1'), 0);
  const r = await run('unlist_unit', { unit: 'LG fridge', why: 'dented' });
  assert(r.ok, JSON.stringify(r));
  equal(await held('LG-1'), 1);
  const back = await runToolF('release_hold', { unit: 'LG-1' }, ctx, said);
  assert(back.ok, JSON.stringify(back));
  equal(await held('LG-1'), 0);
}));

test('scrap a unit: tracker status, off the site; never one that is sold', () => db(async () => {
  await unit('LG-1', 'LG', 'M1', 'Refrigerator', 1000);
  await unit('LG-2', 'LG', 'M2', 'Range', 1000);
  await sell('Peter Jones', 'peter@example.com', 'LG-1');
  const writes = [];
  __setTrackerForTests({
    configured: () => true,
    readRows: async () => [
      { sku: 'LG-1', make: 'LG', model: 'M1', category: 'Refrigerator', description: 'LG fridge', serial: '', status: 'Tested Working' },
      { sku: 'LG-2', make: 'LG', model: 'M2', category: 'Range', description: 'LG range', serial: '', status: 'Not Working' }
    ],
    setStatus: async (sku, o) => { writes.push([sku, o.status]); return { sku, changed: true }; },
    delist: async () => {}, syncSalvage: async () => {}
  });
  assert(/on invoice/.test((await precheckI('scrap_unit', { unit: 'LG-1' })).error));
  const r = await run('scrap_unit', { unit: 'LG stove' });
  assert(r.ok, JSON.stringify(r));
  equal(writes, [['LG-2', 'Salvage For Parts Only']]);
  equal((await query(`SELECT active FROM products WHERE sku = 'LG-2'`)).rows[0].active, false);
}));

test('a washer and dryer package: no saving and under floor are refused', () => db(async () => {
  await unit('W-1', 'LG', 'WM4000', 'Washer', 600);
  await query(`UPDATE products SET compare_at = 700 WHERE sku = 'W-1'`); // at its 80% minimum or above
  await unit('D-1', 'LG', 'DLE3400', 'Dryer', 500);
  const input = { units: ['washer', 'dryer'], price: 900 };
  assert(/no saving/.test((await precheckI('make_package', { ...input, price: 1200 })).error));
  assert(/under the floor/.test((await precheckI('make_package', { ...input, price: 150 })).error));
  const r = await run('make_package', input);
  assert(r.ok, JSON.stringify(r));
  const again = await run('make_package', { ...input, price: 850 });
  assert(again.ok, JSON.stringify(again));
  equal((await query('SELECT price::float AS p FROM bundles')).rows.map((x) => x.p), [850]);
  equal(Number((await query('SELECT count(*) AS n FROM bundle_items')).rows[0].n), 2);
}));
