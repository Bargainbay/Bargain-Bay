// "Invoice Peter", "send Maria a quote", "hold that stove", "book Ariel and tell
// them", "open a service call" — the spoken sales commands.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createJob, ensureJobSchema } from '../lib/jobs.js';
import { runToolF, readBackF, precheckF, nameMatches } from '../lib/manager-tools-f.js';
import { torontoToday } from '../lib/constants.js';

suite('manager — spoken sales commands');

const ctx = { callId: 1, dept: 'sales', caller: 'Owner' };
const log = [];
const said = async (...a) => { log.push(a); };
const run = (name, input, extra = {}) => runToolF(name, input, { ...ctx, ...extra }, said);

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
    done();
  }
}

const later = async (days) => (await query(
  `SELECT to_char((now() AT TIME ZONE 'America/Toronto')::date + $1::int, 'YYYY-MM-DD') AS d`, [days])).rows[0].d;
const unit = (sku, make, model, category, price) => query(
  `INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost)
   VALUES ($1,$2,$3,$4,$5,'Scratch & Dent',$6,$7,100)`,
  [sku, make, model, category, `${make} ${model} ${category}`, price, price * 2]);
const person = (name, email, phone = '4165550100') => query(
  `INSERT INTO customers (email, name, phone, address, city, postal) VALUES ($1,$2,$3,'1 Main St','Ajax','L1S 1A1')`, [email, name, phone]);
const order = async (number, name, email, { status = 'delivered', method = 'delivery', items = [] } = {}) => {
  const { rows: [o] } = await query(
    `INSERT INTO orders (order_number, name, email, phone, address, city, postal, delivery_method, status, subtotal, hst, total)
     VALUES ($1,$2,$3,'4165550100','1 Main St','Ajax','L1S 1A1',$4,$5,100,13,113) RETURNING id`, [number, name, email, method, status]);
  for (const t of items) await query(`INSERT INTO order_items (order_id, sku, title, price) VALUES ($1, 'X-1', $2, 100)`, [o.id, t]);
  return o.id;
};
const count = async (t) => Number((await query(`SELECT count(*) AS n FROM ${t}`)).rows[0].n);

const sale = { who: 'Peter', units: [{ search: 'LG fridge', price: 900 }], delivery: true, lead_source: 'walk_in' };

test('a name is matched on whole words', () => {
  assert(nameMatches('Peter Jones', 'peter'));
  assert(nameMatches('Lara Croft', "Lara's"));
  assert(!nameMatches('Dan Peterson', 'Peter'));
});

test('invoice Peter: reads back, then raises with delivery, the stock unit and the lead', () => db(async () => {
  await unit('LG-1', 'LG', 'LRFCS2503S', 'Refrigerator', 1000);
  await person('Peter Jones', 'peter@example.com');
  const back = await readBackF('raise_invoice', sale);
  assert(/Peter Jones/.test(back) && /LG-1/.test(back) && /\$900/.test(back) && /Walk-in/.test(back), back);
  equal(await count('orders'), 0);
  const dry = await run('raise_invoice', sale, { dry: true });
  assert(dry.ok && /^would /.test(dry.said), JSON.stringify(dry));
  equal(await count('orders'), 0);

  const r = await run('raise_invoice', sale);
  assert(r.ok, JSON.stringify(r));
  const { rows: items } = await query('SELECT sku, description, amount, kind FROM invoice_items ORDER BY id');
  equal(items[0].sku, 'LG-1');
  equal(Number(items[0].amount), 900);
  equal(items[1].kind, 'service');
  const { rows: [i] } = await query('SELECT email, lead_source, delivery_method FROM invoices');
  equal([i.email, i.lead_source, i.delivery_method], ['peter@example.com', 'walk_in', 'delivery']);
  equal((await query(`SELECT 1 FROM reservations WHERE sku = 'LG-1' AND expires_at > now()`)).rows.length, 1);
}));

test('invoice asks: two Peters, two fridges, no lead source, wrong brand', () => db(async () => {
  await unit('LG-1', 'LG', 'LRFCS2503S', 'Refrigerator', 1000);
  await person('Peter Jones', 'peter@example.com');
  let r = await precheckF('raise_invoice', { ...sale, lead_source: undefined });
  assert(/Where did Peter Jones come from/.test(r.error), r.error);
  r = await precheckF('raise_invoice', { ...sale, units: [{ search: 'Samsung fridge', price: 900 }] });
  assert(r && /samsung/i.test(r.error), JSON.stringify(r));
  await unit('LG-2', 'LG', 'LFXS26973S', 'Refrigerator', 1100);
  r = await run('raise_invoice', sale);
  assert(/2 units match/.test(r.error), JSON.stringify(r));
  await person('Peter Singh', 'ps@example.com', '4165550111');
  r = await run('raise_invoice', sale);
  assert(/More than one customer/.test(r.error), JSON.stringify(r));
  equal(await count('orders'), 0);
}));

test('a vendor drop-off under cost is refused unless he says so', () => db(async () => {
  await unit('VD-1', 'LG', 'LRFCS2503S', 'Refrigerator', 1500);
  await person('Peter Jones', 'peter@example.com');
  const { ensureConsignmentSchema } = await import('../lib/consignment.js');
  await ensureConsignmentSchema?.();
  await query(`INSERT INTO consignment_units (sku, vendor, cost) VALUES ('VD-1','Abi',1200)`);
  const r = await precheckF('raise_invoice', sale);
  assert(r && /1,200/.test(r.error), JSON.stringify(r));
  equal(await precheckF('raise_invoice', { ...sale, below_floor_ok: true }), null);
}));

test('quote Maria a washer and dryer', () => db(async () => {
  await unit('W-1', 'LG', 'WM3400CW', 'Washer', 600);
  await query(`UPDATE products SET compare_at = 700 WHERE sku = 'W-1'`); // at its 80% minimum or above
  await unit('D-1', 'LG', 'DLE3400W', 'Dryer', 500);
  await person('Maria Lopez', 'maria@example.com');
  const input = { who: 'Maria', items: [{ search: 'washer' }, { search: 'dryer' }] };
  const back = await readBackF('send_quote', input);
  assert(/W-1/.test(back) && /D-1/.test(back) && /1,099\.98/.test(back), back);
  const r = await run('send_quote', input);
  assert(r.ok, JSON.stringify(r));
  equal((await query('SELECT sku FROM quote_items ORDER BY id')).rows.map((x) => x.sku), ['W-1', 'D-1']);
}));

test('hold the stove for Ahmed, nobody else gets it, then release', () => db(async () => {
  await unit('S-1', 'Whirlpool', 'YWFE745H0FS', 'Range', 700);
  const until = await later(4);
  const r = await run('hold_unit', { unit: 'stove', for_whom: 'Ahmed', until });
  assert(r.ok, JSON.stringify(r));
  const { rows: [h] } = await query(
    `SELECT order_id, hold_note, to_char(expires_at AT TIME ZONE 'America/Toronto','YYYY-MM-DD') AS d FROM reservations`);
  equal(h.order_id, null);
  assert(h.d === until || h.d === await later(5), h.d);
  const again = await run('hold_unit', { unit: 'stove', for_whom: 'Bob', until });
  assert(/on hold/.test(again.error), JSON.stringify(again));
  await person('Bob Ray', 'bob@example.com');
  const bob = await precheckF('raise_invoice', { who: 'Bob', units: [{ sku: 'S-1', price: 700 }], lead_source: 'walk_in' });
  assert(bob && /on hold/.test(bob.error), JSON.stringify(bob));
  const rel = await run('release_hold', { for_whom: 'Ahmed' });
  assert(rel.ok, JSON.stringify(rel));
  equal(await count('reservations'), 0);
}));

test('invoicing the person it is held for moves the hold onto the sale', () => db(async () => {
  await unit('S-1', 'Whirlpool', 'YWFE745H0FS', 'Range', 700);
  await person('Ahmed Ali', 'ahmed@example.com');
  await run('hold_unit', { unit: 'stove', for_whom: 'Ahmed', until: await later(2) });
  const r = await run('raise_invoice', { who: 'Ahmed', units: [{ search: 'stove', price: 650 }], lead_source: 'phone' });
  assert(r.ok, JSON.stringify(r));
  const { rows: [res] } = await query('SELECT order_id FROM reservations');
  assert(res.order_id, 'the reservation now belongs to the order');
}));

async function withTwilio(fn) {
  const keys = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM', 'STAGING_SMS_TO'];
  const was = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const realFetch = globalThis.fetch;
  const sent = [];
  Object.assign(process.env, { TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_FROM: '+15550000000', STAGING_SMS_TO: '+15551111111' });
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('twilio')) { sent.push(String(opts.body)); return { ok: true, status: 201, json: async () => ({ sid: 'SM1' }) }; }
    return realFetch(url, opts);
  };
  try { await fn(sent); } finally {
    globalThis.fetch = realFetch;
    for (const k of keys) { if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; }
  }
}

test('book Ariel 12 to 4 and tell them: day, window, driver kept, one text', () => db(() => withTwilio(async (sent) => {
  const { rows: [d] } = await query(`INSERT INTO users (email, password_hash, name, is_driver) VALUES ('n@example.com','x','Nicholas',true) RETURNING id`);
  const id = await order('BB-9001', 'Ariel Gomez', 'a@example.com', { status: 'confirmed' });
  await createJob({ type: 'delivery', orderId: id, customerName: 'Ariel Gomez', phone: '416-555-0100', address: '1 Main St', driverId: d.id });
  const day = await later(3);
  const input = { who: 'Ariel', date: day, from: '12:00', to: '16:00', tell_customer: true };
  const back = await readBackF('book_delivery', input);
  assert(/12 pm and 4 pm/.test(back) && /Nicholas/.test(back) && /text/.test(back), back);
  equal(sent.length, 0);
  const r = await run('book_delivery', input);
  assert(r.ok && /texted/.test(r.said), JSON.stringify(r));
  const { rows: [j] } = await query(`SELECT driver_id, window_start, window_end, to_char(job_date,'YYYY-MM-DD') AS d FROM jobs`);
  equal([j.driver_id, String(j.window_start).slice(0, 5), String(j.window_end).slice(0, 5), j.d], [d.id, '12:00', '16:00', day]);
  equal(sent.length, 1);
  await run('book_delivery', input);
  equal(sent.length, 1, 'never the same text twice');
})));

test('somebody who texted STOP is booked and not texted', () => db(() => withTwilio(async (sent) => {
  await createJob({ type: 'delivery', customerName: 'Ariel Gomez', phone: '416-555-0100', address: '1 Main St' });
  const { withdrawConsent } = await import('../lib/consent.js');
  await withdrawConsent({ channel: 'sms', phone: '4165550100', source: 'sms_stop' });
  const r = await run('book_delivery', { who: 'Ariel', date: torontoToday(), from: '12', to: '16', tell_customer: true });
  assert(r.ok && /opted out/.test(r.said), JSON.stringify(r));
  equal(sent.length, 0);
})));

test("Lara's dryer isn't heating: ticket and visit, linked to the sale", () => db(async () => {
  const id = await order('BB-9100', 'Lara Smith', 'lara@example.com', { items: ['LG DLE3400W Electric Dryer'] });
  await order('BB-9101', 'Clara Smith', 'clara@example.com', { items: ['LG Dryer'] });
  const input = { who: 'Lara', problem: "dryer isn't heating" };
  const dry = await run('open_service_call', input, { dry: true });
  assert(dry.ok && /BB-9100/.test(dry.said), JSON.stringify(dry));
  equal(await count('service_tickets'), 0);
  const r = await run('open_service_call', input);
  assert(r.ok && /BB-9100/.test(r.said), JSON.stringify(r));
  const { rows: [t] } = await query('SELECT order_id, appliance, issue FROM service_tickets');
  equal(t.order_id, id);
  assert(/Dryer/.test(t.appliance));
  equal(await count('jobs'), 1);
  const again = await run('open_service_call', input);
  assert(/already an open call/.test(again.error), JSON.stringify(again));
  const re = await run('open_service_call', { ...input, revisit: true });
  assert(re.ok, JSON.stringify(re));
  equal([await count('service_tickets'), await count('jobs')], [1, 2]);
}));

test('a service call for a stranger needs an address', () => db(async () => {
  const r = await run('open_service_call', { who: 'Zed', problem: 'fridge warm' });
  assert(/address/.test(r.error), JSON.stringify(r));
  const ok = await run('open_service_call', { who: 'Zed', problem: 'fridge warm', address: '5 Elm St' });
  assert(ok.ok && /not linked/.test(ok.said), JSON.stringify(ok));
}));
