// Twelve spoken commands (lib/manager-tools-j.js). Each is checked for the question
// it asks back, that a practice call changes nothing, and the write.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createJob, ensureJobSchema, upsertClient } from '../lib/jobs.js';
import { TOOLS_J, TIERS_J, runToolJ, readBackJ, precheckJ } from '../lib/manager-tools-j.js';
import { torontoToday } from '../lib/constants.js';

suite('manager — codes, leads, client work, runs, targets, costs, blocking');

async function inDb(fn) {
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    // lib/invoices adds this once per process; an earlier test file may have used that up.
    await query('ALTER TABLE invoices ADD COLUMN IF NOT EXISTS hide_hst_number boolean NOT NULL DEFAULT false');
    const log = [];
    const said = async (...a) => { log.push(a); };
    const run = (name, input, ctx = {}) => runToolJ(name, input, { callId: 1, dept: 'gm', ...ctx }, said);
    await fn(run, log);
  } finally {
    done();
  }
}

// Real sends, pointed at a stub. Production, or the staff-text gate refuses.
async function sending(fn) {
  const keys = ['VERCEL_ENV', 'RESEND_API_KEY', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM'];
  const was = keys.map((k) => process.env[k]);
  const realFetch = globalThis.fetch;
  const out = [];
  Object.assign(process.env, { VERCEL_ENV: 'production', RESEND_API_KEY: 'k', TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_FROM: '+15550000000' });
  globalThis.fetch = async (url, opts) => {
    out.push({ url: String(url), body: String(opts?.body || '') });
    return new Response(JSON.stringify({ id: 'x', sid: 'SM1' }), { status: 200 });
  };
  try { await fn(out); } finally {
    globalThis.fetch = realFetch;
    keys.forEach((k, i) => { if (was[i] === undefined) delete process.env[k]; else process.env[k] = was[i]; });
  }
}

const rows = async (sql, p) => (await query(sql, p)).rows;
const driver = async (name, phone) => (await rows(
  `INSERT INTO users (email, name, phone, password_hash, is_driver) VALUES ($1,$2,$3,'x',true) RETURNING id`,
  [`${name.toLowerCase().replace(/\W/g, '')}@drivers.bargainbay.ca`, name, phone]))[0].id;
const client = async (name, email = 'ops@client.example') => (await upsertClient({ name, contactEmail: email })).id;
const order = async (number, name, email, phone, status = 'pending_payment') => (await rows(
  `INSERT INTO orders (order_number, name, email, phone, delivery_method, status, subtotal, hst, total)
   VALUES ($1,$2,$3,$4,'pickup',$5,100,13,113) RETURNING id`, [number, name, email, phone, status]))[0].id;

test('twelve tools; everything about money, clients and blocking needs a yes', () => {
  equal(TOOLS_J.length, 12);
  for (const n of ['create_discount_code', 'add_client_stop', 'bill_client', 'send_proof_of_delivery', 'set_sales_target', 'add_recurring_cost', 'block_customer']) equal(TIERS_J[n], 'gated', n);
});

test('a discount code: one of percent or dollars, practice writes nothing, then one use', () => inDb(async (run) => {
  assert((await precheckJ('create_discount_code', { for_whom: 'Peter Shaw' })).error);
  assert((await precheckJ('create_discount_code', { for_whom: 'Peter Shaw', percent: 80 })).error);
  assert(/PETER5/.test((await run('create_discount_code', { for_whom: 'Peter Shaw', percent: 5 }, { dry: true })).said));
  equal((await rows('SELECT 1 FROM coupons')).length, 0);
  assert((await run('create_discount_code', { for_whom: 'Peter Shaw', percent: 5 })).ok);
  equal((await rows('SELECT code, max_uses, affiliate FROM coupons'))[0], { code: 'PETER5', max_uses: 1, affiliate: null });
  assert(/already has a live code/.test(await readBackJ('create_discount_code', { for_whom: 'Peter Shaw', percent: 5 })));
}));

test('a lost lead: two matches is a question', () => inDb(async (run) => {
  for (const n of ['Maple Rentals', 'Maple Homes']) await query(`INSERT INTO leads (company, company_key) VALUES ($1, $1)`, [n]);
  assert(/Which one/.test((await run('mark_lead_lost', { who: 'Maple', reason: 'price' })).error));
  assert(/Why was it lost/.test((await run('mark_lead_lost', { who: 'Maple Homes' })).error));
  assert((await run('mark_lead_lost', { who: 'Maple Homes', reason: 'price' })).ok);
  equal(await rows(`SELECT company, stage, lost_reason FROM leads WHERE stage = 'lost'`), [{ company: 'Maple Homes', stage: 'lost', lost_reason: 'price' }]);
}));

test('a client stop, then the bill for it', () => inDb(async (run) => {
  const cid = await client('Canadian Discount Appliances');
  const stop = { client: 'CDA', date: torontoToday(), customer_name: 'Ann Lee', address: '5 King St', city: 'Ajax', charge: 100 };
  assert((await run('add_client_stop', stop, { dry: true })).ok);
  equal((await rows('SELECT 1 FROM jobs')).length, 0);
  assert((await run('add_client_stop', stop)).ok);
  assert(/second one/.test((await run('add_client_stop', stop)).error));
  const bill = { client: 'CDA', from: torontoToday(), to: torontoToday() };
  assert(/Nothing finished/.test((await run('bill_client', bill)).error));
  await query(`UPDATE jobs SET status = 'done' WHERE client_id = $1`, [cid]);
  const back = await readBackJ('bill_client', bill);
  assert(/\$113/.test(back) && /NOT email/.test(back), back);
  assert((await run('bill_client', bill, { dry: true })).ok);
  equal((await rows('SELECT 1 FROM invoices')).length, 0);
  const r = await run('bill_client', bill);
  assert(r.ok, JSON.stringify(r));
  assert((await rows('SELECT invoice_id FROM jobs'))[0].invoice_id);
  assert((await run('bill_client', bill)).error);
}));

test('proof of delivery goes to the client contact once, and only with proof', () => inDb(async (run) => {
  const cid = await client('Transource');
  const j = await createJob({ type: 'delivery', clientId: cid, customerName: 'Bo Tran', address: '9 Bay St' });
  assert(/not marked done/.test((await run('send_proof_of_delivery', { stop: j.jobNumber })).error));
  await query(`UPDATE jobs SET status = 'done' WHERE id = $1`, [j.id]);
  assert(/no proof/.test((await run('send_proof_of_delivery', { stop: 'Bo Tran' })).error));
  await query(`UPDATE jobs SET signed_by = 'Bo', signature_path = 'pod/x.png' WHERE id = $1`, [j.id]);
  await sending(async (out) => {
    assert((await run('send_proof_of_delivery', { stop: 'Bo Tran' }, { dry: true })).ok);
    equal(out.length, 0);
    const r = await run('send_proof_of_delivery', { stop: 'Bo Tran' });
    assert(r.ok, JSON.stringify(r));
    equal(out.length, 1);
    assert(out[0].body.includes('ops@client.example'));
    assert(/already sent/.test((await run('send_proof_of_delivery', { stop: 'Bo Tran' })).error));
    equal(out.length, 1);
  });
}));

test('a second person on a run, and the run sheet by text', () => inDb(async (run) => {
  const ruban = await driver('Ruban', '4165550101');
  const ardy = await driver('Ardy', '4165550102');
  await driver('Sam', '4165550103');
  for (const n of ['One', 'Two']) await createJob({ type: 'delivery', customerName: n, address: '1 Main St', jobDate: torontoToday(), driverId: ruban, notes: 'customer owes driver $50' });
  assert((await run('set_second_driver', { driver: 'Ruban', second: 'Ardy' }, { dry: true })).ok);
  equal((await rows('SELECT 1 FROM jobs WHERE driver2_id IS NOT NULL')).length, 0);
  assert((await run('set_second_driver', { driver: 'Ruban', second: 'Ardy' })).ok);
  equal((await rows('SELECT 1 FROM jobs WHERE driver2_id = $1 AND driver_id = $2', [ardy, ruban])).length, 2);
  assert(/Replace/.test((await run('set_second_driver', { driver: 'Ruban', second: 'Sam' })).error));
  await sending(async (out) => {
    const dry = await run('text_run_sheet', { driver: 'Ardy' }, { dry: true });
    assert(/CASH AT THE DOOR \$50/.test(dry.preview.join()), JSON.stringify(dry));
    equal(out.length, 0);
    const r = await run('text_run_sheet', { driver: 'Ardy' });
    assert(r.ok, JSON.stringify(r));
    equal(out.length, 1);
  });
  assert((await run('set_second_driver', { driver: 'Ruban', remove: true })).ok);
  equal((await rows('SELECT 1 FROM jobs WHERE driver2_id IS NOT NULL')).length, 0);
}));

test('a target keeps what he did not mention', () => inDb(async (run) => {
  await order('BB-1', 'A', 'a@example.com', '4165550000', 'confirmed');
  await query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS sales_rep text`);
  await query(`UPDATE orders SET sales_rep = 'Roushi Sharma'`);
  assert((await run('set_sales_target', { rep: 'Nobody', revenue: 5 })).error);
  assert((await run('set_sales_target', { rep: 'Roushi', revenue: 20000, sales: 15 })).ok);
  assert(/keeping revenue \$20,000/.test(await readBackJ('set_sales_target', { rep: 'Roushi', sales: 20 })));
  assert((await run('set_sales_target', { rep: 'Roushi', sales: 20 })).ok);
  const q = (await rows('SELECT revenue, sales FROM sales_quotas'))[0];
  equal([Number(q.revenue), q.sales], [20000, 20]);
}));

test('a recurring cost: not twice, never wages', () => inDb(async (run) => {
  const cost = { name: 'Insurance', amount: 400, frequency: 'monthly' };
  assert((await run('add_recurring_cost', cost, { dry: true })).ok);
  equal((await rows('SELECT 1 FROM recurring_costs')).length, 0);
  assert((await run('add_recurring_cost', cost)).ok);
  assert(/already a cost/.test((await run('add_recurring_cost', cost)).error));
  assert(/twice/.test((await run('add_recurring_cost', { name: 'Driver wages', amount: 1, frequency: 'weekly' })).error));
  equal((await rows('SELECT category FROM recurring_costs'))[0].category, 'Insurance');
}));

test('blocking: two people is a question; unpaid web orders are cancelled only if asked', () => inDb(async (run) => {
  await order('BB-1', 'John Fake', 'john1@example.com', '(416) 555-0001');
  await order('BB-2', 'John Real', 'john2@example.com', '4165550002', 'confirmed');
  assert(/More than one/.test((await run('block_customer', { who: 'John' })).error));
  assert((await run('block_customer', { who: 'John Fake', cancel_orders: true }, { dry: true })).ok);
  equal((await rows('SELECT 1 FROM blocklist')).length, 0);
  assert(/paid order/.test(await readBackJ('block_customer', { who: 'John Real' })));
  const r = await run('block_customer', { who: 'John Fake', cancel_orders: true });
  assert(r.ok, JSON.stringify(r));
  equal((await rows('SELECT kind, value FROM blocklist ORDER BY kind, value')).map((b) => `${b.kind}:${b.value}`),
    ['email:john1@example.com', 'phone:14165550001', 'phone:4165550001']);
  equal((await rows('SELECT status FROM orders ORDER BY order_number')).map((o) => o.status), ['cancelled', 'confirmed']);
}));
