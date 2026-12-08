// Who to call, why quotes die, how low to go, who may want the next one, who
// should be a reseller, and competitor prices somebody told us.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { recordCart } from '../lib/abandoned-carts.js';
import { recordConsignmentUnit } from '../lib/consignment.js';
import { grantConsent, withdrawConsent } from '../lib/consent.js';
import { TOOLS_SELL, NAMES_SELL, GATED_SELL, REPORTS, runToolSELL, readBackSELL } from '../lib/manager-brain-sales.js';

suite('manager — sales brain');

const log = [];
const said = async (...a) => { log.push(a); };
const ask = (report, extra = {}) => runToolSELL('sales_insight', { report, ...extra }, { callId: 1, dept: 'sales' }, said);

// No real network: every request is counted, and none of them may be a message.
const calls = [];
async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push(String(url)); return new Response('{"items":[]}', { status: 200 }); };
  const { done } = await withTestDb();
  try {
    calls.length = 0; log.length = 0;
    await fn();
    assert(!calls.some((u) => /resend|twilio|telegram/i.test(u)), `contacted somebody: ${calls.join(' ')}`);
  } finally {
    globalThis.fetch = realFetch;
    done();
  }
}

const unit = (sku, make, model, category, price, cost, retail = price * 2) => query(
  `INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost)
   VALUES ($1,$2,$3,$4,$5,'New Scratch & Dent',$6,$7,$8)`,
  [sku, make, model, category, `${make} ${model} ${category}`, price, retail, cost]);

let orderNo = 0;
async function sale(name, email, lines, { daysAgo = 60, phone = null, leadSource = null } = {}) {
  orderNo += 1;
  const { rows } = await query(
    `INSERT INTO orders (order_number, email, name, phone, status, subtotal, total, lead_source, created_at)
     VALUES ($1,$2,$3,$4,'delivered',$5,$5,$6, now() - ($7 || ' days')::interval) RETURNING id`,
    [`T-${Date.now()}-${orderNo}`, email, name, phone, lines.length * 500, leadSource, String(daysAgo)]);
  for (const title of lines) {
    await query(`INSERT INTO order_items (order_id, title, price, kind) VALUES ($1,$2,500,'unit')`, [rows[0].id, title]);
  }
}
const quote = async (number, name, email, { status = 'open', age = 1, reason = null, note = null, sku = null, total = 900 } = {}) => {
  const { rows } = await query(
    `INSERT INTO quotes (number, email, name, status, total, lost_reason, lost_note, created_at, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7, now() - ($8 || ' days')::interval, current_date + 10) RETURNING id`,
    [number, email, name, status, total, reason, note, String(age)]);
  if (sku) await query('INSERT INTO quote_items (quote_id, description, sku, amount) VALUES ($1,$2,$3,$4)', [rows[0].id, 'x', sku, total]);
};
const count = async (table) => Number((await query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);

test('two tools, only the write is gated', () => {
  equal([...NAMES_SELL], ['sales_insight', 'sales_record']);
  equal([...GATED_SELL], ['sales_record']);
  for (const t of TOOLS_SELL) assert(t.description.length < 220, t.name);
  equal(TOOLS_SELL[0].input_schema.properties.report.enum, REPORTS);
});

test('an unknown report is a question, and every report answers on an empty shop', () => db(async () => {
  assert(/Which report/.test((await ask('nonsense')).error));
  for (const r of REPORTS.filter((x) => x !== 'floor_price')) {
    const out = await ask(r);
    assert(out.headline && Array.isArray(out.rows) && out.rows.length === 0, `${r}: ${JSON.stringify(out)}`);
  }
}));

test('an accepted quote outranks an old one, a cart and a cold lead; one row per person', () => db(async () => {
  await unit('BB-1', 'LG', 'LRFCS2503S', 'Refrigerator', 999.99, 400);
  await quote('Q-1', 'Ann Lee', 'ann@example.com', { status: 'accepted', sku: 'BB-1' });
  await quote('Q-2', 'Old Bob', 'bob@example.com', { age: 20, sku: 'GONE-1' });
  await recordCart({ token: 'token-ann-123', skus: ['BB-1'], email: 'ann@example.com', phone: '4165550100' });
  await recordCart({ token: 'token-cat-123', skus: ['BB-1'], email: 'cat@example.com', name: 'Cat' });
  await query(`UPDATE cart_sessions SET updated_at = now() - interval '5 hours'`);
  await query(`INSERT INTO leads (side, contact_name, phone, stage, temperature) VALUES ('bb','Cold Dan','4165550111','new','cold')`);
  await query(`INSERT INTO leads (side, contact_name, phone, stage, temperature) VALUES ('rs','Haulage Hal','4165550112','proposal','hot')`);
  const before = await count('customer_tasks');
  const r = await ask('lead_ranking');
  const who = r.rows.map((x) => x.who);
  equal(who[0], 'Ann Lee');
  assert(who.includes('Cat') && who.includes('Cold Dan') && !who.includes('Haulage Hal'), who.join());
  equal(who.filter((w) => w === 'Ann Lee').length, 1);
  assert(r.rows[0].also?.length && /BB-1 can go to/.test(r.rows[0].ifTheyPush), JSON.stringify(r.rows[0]));
  assert(/sold or held/.test(r.rows.find((x) => x.who === 'Old Bob').why));
  assert(/rule of thumb/.test(r.note));
  equal(r.sample, { quotes: 2, leads: 1, carts: 2 });
  equal(await count('customer_tasks'), before);
}));

test('it says it cannot listen, and gives one improvement from what it is told', async () => {
  const none = await ask('call_coaching');
  assert(/cannot listen/.test(none.headline) && none.sample.calls === 0);
  const r = await ask('call_coaching', { summary: 'She was looking for a 30 inch fridge. I told her the price and she said it was expensive. I did not agree a time to call back' });
  assert(/next step/.test(r.headline), r.headline);
  assert(/cannot listen/.test(r.note));
  const good = await ask('call_coaching', {
    summary: 'Asked what size she was looking for. She said too expensive, I explained the warranty. Got her number. Delivery Friday. Asked do you want me to hold it with a deposit'
  });
  assert(/Nothing obvious/.test(good.headline), good.headline);
});

test('why quotes die, with the share nobody recorded', () => db(async () => {
  await quote('Q-1', 'A', 'a@example.com', { status: 'expired', reason: 'price', note: 'Found it cheaper' });
  await quote('Q-2', 'B', 'b@example.com', { status: 'void', reason: 'price' });
  await quote('Q-3', 'C', 'c@example.com', { status: 'expired' });
  await quote('Q-4', 'D', 'd@example.com', { status: 'expired' });
  await quote('Q-5', 'E', 'e@example.com', { status: 'converted' });
  const r = await ask('lost_sales');
  assert(/4 quotes lost/.test(r.headline) && /Too expensive/.test(r.headline) && /50 percent/.test(r.headline), r.headline);
  equal(r.sample.unrecordedQuotePercent, 50);
  assert(r.rows.some((x) => x.quotes === 'Not recorded' && x.count === 2));
  assert(r.rows.some((x) => x.note === 'Found it cheaper'));
  assert(/too few/.test(r.note));
}));

test('floor: own stock, consigned stock, no cost, and nothing matching', () => db(async () => {
  await unit('BB-1', 'LG', 'LRFCS2503S', 'Refrigerator', 999.99, 400);
  await unit('VD-1', 'Samsung', 'NX60T8111SS', 'Range', 999.99, 500, 1200);
  await unit('BB-2', 'Bosch', 'SHEM63W55N', 'Dishwasher', 399.99, null, 900);
  await recordConsignmentUnit({ sku: 'VD-1', vendor: 'Abi', cost: 500 });
  const own = await ask('floor_price', { unit: 'BB-1' });
  const n = Number(own.rows[0].lowest.replace(/[$,]/g, ''));
  assert(n >= 600 && n < 601, own.rows[0].lowest);           // cost 400 + $200 clear
  const abi = await ask('floor_price', { unit: 'VD-1' });
  const a = Number(abi.rows[0].lowest.replace(/[$,]/g, ''));
  assert(a >= 600 && a < 601 && /Abi/.test(abi.rows[0].basis), JSON.stringify(abi.rows[0])); // 500 + 20%
  const blind = await ask('floor_price', { unit: 'BB-2' });
  assert(blind.rows[0].lowest === null && /no cost on record/.test(blind.headline), blind.headline);
  assert(/nothing for sale/.test((await ask('floor_price', { unit: 'Miele oven' })).error));
  assert(/Which unit/.test((await ask('floor_price')).error));
}));

test('win-back names the missing half and states consent', () => db(async () => {
  await unit('BB-D', 'LG', 'DLE3400W', 'Dryer', 449.99, 100);
  await sale('Wendy Wash', 'wendy@example.com', ['LG front load washer'], { daysAgo: 90, phone: '4165550101' });
  await sale('Olive Out', 'olive@example.com', ['Whirlpool washer'], { daysAgo: 90 });
  await sale('Dee Dish', 'dee@example.com', ['Bosch dishwasher'], { daysAgo: 90 });
  await sale('New Nina', 'nina@example.com', ['LG washer'], { daysAgo: 2 });
  await sale('Pair Pat', 'pat@example.com', ['LG washer', 'LG dryer'], { daysAgo: 90 });
  await withdrawConsent({ channel: 'email', email: 'olive@example.com', source: 'admin' });
  await grantConsent({ channel: 'sms', phone: '4165550101', source: 'admin' });
  const r = await ask('win_back');
  const by = Object.fromEntries(r.rows.map((x) => [x.who, x]));
  equal(by['Wendy Wash'].mayNeed, 'dryer');
  assert(/\$449/.test(by['Wendy Wash'].inStock));
  assert(/^yes, bought/.test(by['Wendy Wash'].emailConsent) && /^yes/.test(by['Wendy Wash'].textConsent));
  equal(by['Olive Out'].emailConsent, 'no, opted out');
  equal(by['Dee Dish'].mayNeed, 'fridge');
  assert(!by['New Nina'] && !by['Pair Pat']);
  assert(/Nobody has been contacted/.test(r.note));
}));

test('resellers: repeat and trade buyers, not one-off households or members', () => db(async () => {
  for (let i = 0; i < 3; i++) await sale('Larry Landlord', 'larry@example.com', ['fridge'], { daysAgo: 10 + i * 30 });
  await sale('Tara Trade', 'tara@example.com', ['range'], { leadSource: 'trade' });
  await sale('Home Owner', 'home@example.com', ['fridge', 'range', 'dishwasher']);
  for (let i = 0; i < 3; i++) await sale('Member Mo', 'mo@example.com', ['fridge']);
  await query(`INSERT INTO users (email, name, password_hash, member_status) VALUES ('mo@example.com','Mo','x','approved')`);
  const r = await ask('resellers');
  equal(r.rows.map((x) => x.who).sort(), ['Larry Landlord', 'Tara Trade']);
  equal(r.sample.alreadyResellers, 1);
  equal(r.rows.find((x) => x.who === 'Larry Landlord').units, 3);
}));

test('competitor prices: read back, written only when run, compared before tax', () => db(async () => {
  await unit('BB-1', 'LG', 'LRFCS2503S', 'Refrigerator', 999.99, 400);
  const input = { competitor: 'Appliance Barn', item: 'LG LRFCS2503S', price: 1017, tax_included: true };
  const back = await readBackSELL('sales_record', input);
  assert(/^write down that Appliance Barn/.test(back), back);
  assert(/would write down/.test((await runToolSELL('sales_record', input, { dry: true }, said)).said));
  equal((await ask('competitor_price')).sample.records, 0);
  equal(log.length, 0);
  const done = await runToolSELL('sales_record', input, { callId: 7, dept: 'sales' }, said);
  assert(done.ok, JSON.stringify(done));
  equal(log.length, 1);
  const r = await ask('competitor_price', { unit: 'BB-1' });
  equal(r.rows[0].theirsBeforeTax, '$900.00');
  assert(/higher/.test(r.rows[0].result), JSON.stringify(r.rows[0]));
  assert(/only know competitor prices somebody has told me/.test(r.note));
  assert(/nothing yet, because/.test(await readBackSELL('sales_record', { competitor: 'X Co', item: 'fridge', price: 0 })));
  assert((await runToolSELL('sales_record', { ...input, seen_on: '2999-01-01' }, {}, said)).error);
  equal(await count('manager_competitor_prices'), 1);
}));
