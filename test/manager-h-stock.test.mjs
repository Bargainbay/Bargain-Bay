// The stockroom commands: every report once on seeded data, each action's yes and
// rehearsal, and jobs that stay off until somebody turns them on.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { ensureLocationSchema, moveUnits } from '../lib/locations.js';
import { TOOLS, NAMES, GATED, JOBS, PLANS, IDEAS, run, readBack, precheck } from '../lib/manager-h-stock.js';
import { runToolBUY } from '../lib/manager-brain-buying.js';

suite('manager — stockroom');

async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  const { done } = await withTestDb();
  try { await ensureJobSchema(); await ensureLocationSchema(); await fn(); }
  finally { globalThis.fetch = realFetch; done(); }
}

const NOW = new Date();
const today = new Date(NOW.getTime()).toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const daysAgo = (n) => new Date(Date.parse(`${today}T12:00:00Z`) - n * 86400_000).toISOString().slice(0, 10);

const row = (sku, o = {}) => ({ sku, make: 'LG', model: 'WM3000HBA', description: 'washer', category: 'Washer', status: 'Tested Working',
  dateReceived: daysAgo(1), retail: '1000', condition: 'Refurbished', cost: '200', totalCost: '200', invoice: 'A-1', dateSold: '', ...o });
const SHEET = [
  row('NEW-1'),
  row('OLD-1', { dateReceived: daysAgo(95), cost: '', totalCost: '', retail: '', condition: '' }),
  row('GONE-1', { status: 'Sold', dateSold: daysAgo(10) })
];
const unit = (id, o = {}) => ({ id, make: 'LG', model: 'WM3000HBA', category: 'Washer', title: 'LG washer', price: 500, listed: 500, compareAt: 0, cost: 100, floor: 0, ...o });
const LIVE = [
  unit('OLD-1'),
  unit('CHEAP-1', { price: 300 }),
  unit('CHEAP-2', { price: 350 }),
  unit('DRY-1', { model: 'DLEX3000B', category: 'Dryer', title: 'LG dryer' })
];
const ctx = (extra = {}) => ({ callId: 1, caller: 'Owner', now: NOW, readTracker: async () => SHEET, liveUnits: async () => LIVE, ...extra });
const look = (report, input = {}, extra = {}) => run('stockroom_look', { report, ...input }, ctx(extra));

async function seedSale() {
  const d = (await query(`INSERT INTO users (email, name, password_hash, is_driver, phone) VALUES ('drive@x.test','Dee Driver','x',true,'416-555-0100') RETURNING id`)).rows[0];
  const o = (await query(`INSERT INTO orders (order_number, email, name, subtotal, hst, total, status) VALUES ('BB-9','a@example.com','A Buyer',100,13,113,'confirmed') RETURNING id`)).rows[0];
  const i = (await query(`INSERT INTO invoices (number, email, name, order_id, subtotal, hst, total, status) VALUES ('INV-9','a@example.com','A Buyer',$1,100,13,113,'open') RETURNING id`, [o.id])).rows[0];
  await query(`INSERT INTO invoice_items (invoice_id, description, amount) VALUES ($1,'LG washer WM3000HBA',100)`, [i.id]);
  await query(`INSERT INTO jobs (job_number, type, customer_name, address, driver_id, job_date, order_id, status) VALUES ('RS-9','delivery','A Buyer','1 Test St',$1,$2,$3,'done')`, [d.id, today, o.id]);
}

async function seedRep() {
  await query(`INSERT INTO users (email, name, password_hash) VALUES ('ann@x.test','Ann Lee','x')`);
  await query(`INSERT INTO staff_access (email, role) VALUES ('ann@x.test','sales')`);
  const e = (await query(`INSERT INTO employees (email, name) VALUES ('ann@x.test','Ann Lee') RETURNING id`)).rows[0];
  await query('INSERT INTO staff_shifts (employee_id, started_at) VALUES ($1, now() - interval \'1 hour\')', [e.id]);
}

test('two tools, one gated, every job off, all twenty ideas answered', () => {
  equal(TOOLS.map((t) => t.name), ['stockroom_look', 'stockroom_do']);
  equal([...NAMES], ['stockroom_look', 'stockroom_do']);
  equal([...GATED], ['stockroom_do']);
  assert(Object.entries(JOBS).every(([k, j]) => j.defaultOn === false && k.startsWith('h-stock_') && PLANS[k]));
  equal(Object.keys(PLANS).length, Object.keys(JOBS).length);
  equal(Object.keys(IDEAS).map(Number), Array.from({ length: 20 }, (_, i) => 21 + i));
});

test('a sale with no SKU is listed, texted by the job, and asked for only after a yes', () => db(async () => {
  await seedSale();
  const r = await look('unlinked_sales');
  assert(/1 sale/.test(r.say) && /Dee Driver/.test(r.rows[0]), JSON.stringify(r));
  const items = await PLANS['h-stock_sticker_ask']({ now: NOW });
  assert(items.length === 1 && items[0].channel === 'sms' && /photo of the sticker/.test(items[0].body), JSON.stringify(items));
  const input = { action: 'ask_sticker' };
  assert(/Dee Driver/.test(await readBack('stockroom_do', input)));
  const sent = [];
  const sendText = async (m) => { sent.push(m); return { ok: true }; };
  assert(/^I would text/.test((await run('stockroom_do', input, ctx({ dry: true, sendText }))).said));
  equal(sent.length, 0);
  assert((await run('stockroom_do', input, ctx({ sendText }))).ok);
  equal(sent.length, 1);
  assert(/Only the owner/.test((await precheck('stockroom_do', input, { caller: 'Ann' })).error));
}));

test('blanks and price drops are for the owner and never show cost', () => db(async () => {
  const b = await look('blanks');
  assert(/1 unsold unit/.test(b.say) && /OLD-1.*no cost, retail, condition/.test(b.rows[0]), JSON.stringify(b));
  const p = await look('price_drops');
  assert(/over 90 days/.test(p.say) && /\$500.*\$400/.test(p.rows[0]), JSON.stringify(p));
  for (const report of ['blanks', 'price_drops']) assert(/Only the owner/.test((await look(report, {}, { caller: 'Ann' })).error));
  assert((await PLANS['h-stock_blanks']({ now: NOW, readTracker: async () => SHEET })).length === 1);
  assert((await PLANS['h-stock_price_drops']({ now: NOW, readTracker: async () => SHEET, liveUnits: async () => LIVE })).length === 1);
  assert(/could not read the tracker/.test((await look('blanks', {}, { readTracker: async () => { throw new Error('down'); } })).error));
}));

test('new intake, waiting parts, and a sold unit left on a shelf', () => db(async () => {
  const intake = await look('intake_gaps');
  assert(intake.rows.length === 1 && /NEW-1.*a shelf spot and a photo/.test(intake.rows[0]), JSON.stringify(intake));
  assert((await PLANS['h-stock_intake_ask']({ now: NOW, readTracker: async () => SHEET })).length === 1);

  const floor = async () => ({ ok: true, units: [
    { id: 'U1', status: 'parts', model: 'M1', since: daysAgo(4) }, { id: 'U2', status: 'qa', model: 'M2' }] });
  const w = await look('waiting_parts', {}, { floor });
  assert(/not told which parts/.test(w.say) && /U1/.test(w.rows[0]), JSON.stringify(w));
  const named = await look('waiting_parts', {}, { floor: async () => ({ ok: true, units: [
    { id: 'U1', status: 'parts', partsNeeded: [{ name: 'pump' }] }, { id: 'U3', status: 'parts', partsNeeded: [{}, {}] }] }) });
  assert(/1 unit waiting on just one part/.test(named.say) && /pump/.test(named.rows[0]), JSON.stringify(named));

  await query(`INSERT INTO warehouse_locations (code, kind, area) VALUES ('TEST-1','zone','holding') ON CONFLICT (code) DO NOTHING`);
  const spot = { code: 'TEST-1' };
  await moveUnits({ skus: ['GONE-1'], code: spot.code });
  const s = await look('sold_on_shelf');
  assert(/1 sold unit/.test(s.say) && s.rows[0].includes(spot.code), JSON.stringify(s));
  assert((await PLANS['h-stock_sold_shelf']({ now: NOW, readTracker: async () => SHEET })).length === 1);
}));

test('cheaper options and the matching dryer', () => db(async () => {
  await query(`INSERT INTO products (sku, make, model, category, title, price, active) VALUES ('SOLD-1','LG','WM3000HBA','Washer','LG washer',400,false)`);
  const c = await look('cheaper_options', { unit: 'SOLD-1' });
  assert(c.rows.length === 2 && /CHEAP-2/.test(c.rows[0]) && /CHEAP-1/.test(c.rows[1]) && /hold one/.test(c.draft), JSON.stringify(c));
  const m = await look('match_pair', { unit: 'SOLD-1' });
  assert(/DRY-1/.test(m.rows[0] || ''), JSON.stringify(m));
}));

test('quotes at one and four days, and sales missing the extras', () => db(async () => {
  for (const [n, age] of [['Q-1001', 1], ['Q-1002', 4], ['Q-1003', 9]]) {
    await query(`INSERT INTO quotes (number, email, name, total, status, created_at) VALUES ($1,$2,'Sam Test',500,'open', now() - ($3 || ' days')::interval)`,
      [n, `${n}@example.com`, String(age)]);
  }
  const q = await look('quotes_due');
  assert(/2 open quotes/.test(q.say), JSON.stringify(q));
  const items = await PLANS['h-stock_quote_1_4']({ now: NOW });
  equal(items.map((i) => i.ref).sort(), ['q:Q-1001:1', 'q:Q-1002:4']);

  await seedSale();
  const e = await look('missed_extras');
  assert(/1 sale/.test(e.say) && /no delivery, install, haul-away/.test(e.rows[0]), JSON.stringify(e));
  assert((await PLANS['h-stock_extras']({ now: NOW })).length === 1);
}));

test('the answer sheet and each rep pace at noon', () => db(async () => {
  assert(/empty/.test((await look('answer_sheet')).say));
  await query(`INSERT INTO manager_sales_answers (topic, answer) VALUES ('price','Plus HST.')`);
  equal((await look('answer_sheet')).rows, ['price: Plus HST.']);
  await seedRep();
  const scorecard = async () => ({ quota: { ready: true, day: 11, daysInMonth: 30, monthStart: '2026-01-01', rows: [
    { key: 'ann lee', name: 'Ann Lee', quota: { revenue: 30000 }, actual: { revenue: 4000 } },
    { key: 'zed', name: 'Zed', quota: { revenue: 100 }, actual: { revenue: 0 } }] } });
  const r = await look('noon_pace', {}, { scorecard });
  assert(/Ann Lee: \$4,000.*behind pace/.test(r.rows[0]), JSON.stringify(r));
  const items = await PLANS['h-stock_noon_pace']({ now: NOW, scorecard });
  equal(items.map((i) => i.to), ['ann@x.test']);
}));

test('a wished-for model that arrives reaches the person who saved it', () => db(async () => {
  await seedRep();
  const sheet = [row('W-1', { model: 'WM4000HWA', description: 'LG washer', dateReceived: today })];
  const buying = { callId: 1, caller: 'ann@x.test', readTracker: async () => sheet };
  const saved = await runToolBUY('buying_record', { action: 'wish_add', who: 'Test Person', wants: 'LG washer' }, buying);
  assert(saved.ok, JSON.stringify(saved));
  await query(`UPDATE manager_wishlist SET created_by = 'ann@x.test'`);
  const items = await PLANS['h-stock_wish_arrived']({ now: NOW, readTracker: async () => sheet });
  assert(items.length === 1 && items[0].to === 'ann@x.test' && /W-1/.test(items[0].body), JSON.stringify(items));
}));

test('new leads go to whoever is clocked in, only after a yes, never Multani to staff', () => db(async () => {
  await seedRep();
  await query(`INSERT INTO leads (contact_name) VALUES ('Lead One')`);
  await query(`INSERT INTO leads (company) VALUES ('Multani Homes')`);
  const before = await PLANS['h-stock_new_leads']({ now: NOW });
  assert(before.length === 1 && /Ann Lee/.test(before[0].body) && !/Multani/.test(JSON.stringify(before)), JSON.stringify(before));
  const input = { action: 'hand_clocked_in' };
  const owned = async () => (await query('SELECT count(*)::int AS n FROM leads WHERE owner_email IS NOT NULL')).rows[0].n;
  assert((await run('stockroom_do', input, ctx({ dry: true }))).ok);
  equal(await owned(), 0);
  assert((await run('stockroom_do', input, ctx())).ok);
  equal(await owned(), 1);
  const after = await PLANS['h-stock_new_leads']({ now: NOW });
  assert(after.length === 1 && /Lead One/.test(after[0].body), JSON.stringify(after));
}));

test('a lost quote and a lost lead take one reason', () => db(async () => {
  await query(`INSERT INTO quotes (number, email, name, total, status) VALUES ('Q-1001','a@example.com','A',500,'open')`);
  await query(`INSERT INTO leads (contact_name) VALUES ('Lead One')`);
  const quote = { action: 'record_lost', ref: 'Q-1001', reason: 'price' };
  assert(/Too expensive/.test(await readBack('stockroom_do', quote)));
  assert((await run('stockroom_do', quote, ctx({ dry: true }))).ok);
  equal((await query('SELECT lost_reason FROM quotes')).rows[0].lost_reason, null);
  assert((await run('stockroom_do', quote, ctx())).ok);
  equal((await query('SELECT lost_reason FROM quotes')).rows[0].lost_reason, 'price');
  assert(/Why\?/.test((await run('stockroom_do', { ...quote, reason: 'junk' }, ctx())).error));
  const lead = { action: 'record_lost', ref: 'Lead One', reason: 'no_stock' };
  assert((await run('stockroom_do', lead, ctx({ dry: true }))).ok);
  equal((await query('SELECT stage FROM leads')).rows[0].stage, 'new');
  assert((await run('stockroom_do', lead, ctx())).ok);
  equal((await query('SELECT stage, lost_reason FROM leads')).rows[0], { stage: 'lost', lost_reason: 'no_stock' });
}));
