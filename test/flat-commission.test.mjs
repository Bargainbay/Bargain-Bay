// The flat sales plan: per sale on own leads, daily tiers to the closer, monthly bonus.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { perSaleCommission, monthlyBonus, itemOverLimit } from '../lib/flat-commission-rules.js';
import { quotePreTaxLines } from '../lib/quotes.js';
import { flatCommission } from '../lib/flat-commission.js';
import { enrolRep, removeRep, flatKeyFor } from '../lib/flat-plan.js';
import { discountProblem } from '../lib/flat-discount.js';
import { repProfit } from '../lib/analytics.js';
import { setReps } from '../lib/reps.js';
import { setSetting } from '../lib/settings.js';

suite('flat plan rules');
test('the per-sale table, at every edge, capped at $250', () => {
  for (const [amount, pays] of [[0, 0], [-5, 0], [1, 25], [999.99, 25], [1000, 50], [1999.99, 50], [2000, 100], [2999.99, 100],
    [3000, 150], [4000, 200], [4999.99, 200], [5000, 250], [5500, 250], [40000, 250]]) equal(perSaleCommission(amount), pays, `$${amount}`);
});
test('the monthly bonus starts at exactly $100,000', () => { equal(monthlyBonus(99999.99), 0); equal(monthlyBonus(100000), 1000); });
test('EVERY ITEM is held to 10% under its website price; trade-ins and delivery are not discounts', () => {
  const u = (amount, list = 1000, sku = 'A') => ({ kind: 'unit', amount, list, sku });
  equal(itemOverLimit([u(900)]), null);
  assert(itemOverLimit([u(899)]), 'just over');
  assert(itemOverLimit([u(1000), u(800, 1000, 'B')]), 'a full-price item buys no room for another');
  assert(itemOverLimit([u(1200), u(880, 1000, 'B')]), 'charging one over list does not either');
  assert(itemOverLimit([u(1000), { kind: 'discount', amount: -150 }]), 'a discount line counts');
  equal(itemOverLimit([u(1000), { kind: 'trade_in', amount: -300 }, { kind: 'service', amount: 79 }]), null);
  equal(itemOverLimit([u(500, 0)]), null);
});
test('a quote is judged on what each line really charges after the bundle or cash deal', () => {
  const items = [{ description: 'Fridge', sku: 'A', amount: 1000 }];
  equal(quotePreTaxLines(items, { bundlePct: 15 })[0].amount, 850);
  equal(quotePreTaxLines(items, { cashDeal: 904 })[0].amount, 800);
});

async function fresh() {
  const db = await withTestDb();
  await db.client.query(`CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb, updated_at timestamptz DEFAULT now())`);
  await db.client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS sales_rep text');
  await db.client.query('ALTER TABLE quotes ADD COLUMN IF NOT EXISTS sales_rep text');
  await db.client.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS lead_by text');
  await setSetting('rep_commission_tiers', [{ over: 5000, pct: 1, inclusive: true }, { over: 10000, pct: 2, inclusive: true }, { over: 20000, pct: 3, inclusive: true }]);
  return db;
}
let n = 0;
async function sale(client, { rep, lead = null, amount, email = null, invoice = 'paid', status = 'confirmed' }) {
  n += 1;
  const mail = email || `c${n}@x.ca`;
  const hst = Math.round(amount * 13) / 100;
  const { rows } = await client.query(
    `INSERT INTO orders (order_number, email, name, status, total, hst, subtotal, sales_rep, lead_by, created_at)
     VALUES ($1,$2,'Cust',$3,$4,$5,$6,$7,$8, now()) RETURNING id`,
    [`BB-F${n}`, mail, status, amount + hst, hst, amount, rep, lead]);
  if (invoice) await client.query(
    `INSERT INTO invoices (number, email, name, status, subtotal, hst, total, order_id, paid_at)
     VALUES ($1,$2,'Cust',$3,$4,$5,$6,$7,$8)`,
    [`INV-F${n}`, mail, invoice, amount, hst, amount + hst, rows[0].id, invoice === 'paid' ? new Date() : null]);
}
const ADMIN = { name: 'Owner', email: 'o@x.ca' };
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });

suite('flat plan figures');
test('PER SALE GOES TO THE LEAD OWNER, THE DAY TOTAL TO THE CLOSER', async () => {
  const { client, done } = await fresh();
  try {
    await setReps(['Asha', 'Ben']);
    await enrolRep({ name: 'Asha', startDate: '2026-01-01' }, ADMIN.email);
    await enrolRep({ name: 'Ben', startDate: '2026-01-01' }, ADMIN.email);
    await sale(client, { rep: 'Asha', lead: 'Asha', amount: 5500 });   // Asha: 250 + her day
    await sale(client, { rep: 'Ben', lead: 'Asha', amount: 1200 });    // Asha: 50; Ben's day
    await sale(client, { rep: 'Ben', lead: 'Sai', amount: 3900 });     // company lead: Ben's day only
    const p = await flatCommission(ADMIN, { all: true });
    const a = p.team.find((r) => r.key === 'asha'), b = p.team.find((r) => r.key === 'ben');
    equal(a.perSale, 300); equal(a.daily, 55); equal(a.total, 355);
    equal(b.perSale, 0); equal(b.daily, 51); equal(b.total, 51);
  } finally { done(); }
});
test('NOTHING PAYS UNTIL PAID IN FULL; REFUNDED AND CANCELLED SALES DO NOT COUNT', async () => {
  const { client, done } = await fresh();
  try {
    await setReps(['Asha']);
    await enrolRep({ name: 'Asha', startDate: '2026-01-01' }, ADMIN.email);
    await sale(client, { rep: 'Asha', lead: 'Asha', amount: 6000, invoice: 'partial', status: 'pending_payment' });
    await sale(client, { rep: 'Asha', lead: 'Asha', amount: 7000, invoice: 'refunded' });
    await sale(client, { rep: 'Asha', lead: 'Asha', amount: 8000, invoice: 'void', status: 'cancelled' });
    const r = (await flatCommission({ name: 'Asha' })).me;
    equal(r.total, 0); equal(r.waiting.length, 1); equal(r.waitingCommission, 250); equal(r.today.total, 0);
  } finally { done(); }
});
test('the same customer on the same day is one sale, and waits until all of it is paid', async () => {
  const { client, done } = await fresh();
  try {
    await setReps(['Asha']);
    await enrolRep({ name: 'Asha', startDate: '2026-01-01' }, ADMIN.email);
    await sale(client, { rep: 'Asha', lead: 'Asha', amount: 600, email: 'one@x.ca' });
    await sale(client, { rep: 'Asha', lead: 'Asha', amount: 600, email: 'ONE@x.ca' });
    let r = (await flatCommission({ name: 'Asha' })).me;
    equal(r.perSale, 50); equal(r.sales.length, 1);
    await sale(client, { rep: 'Asha', lead: 'Asha', amount: 600, email: 'one@x.ca', invoice: 'open', status: 'pending_payment' });
    r = (await flatCommission({ name: 'Asha' })).me;
    equal(r.perSale, 0); equal(r.waiting.length, 1);
  } finally { done(); }
});
test('the monthly bonus, the start date, and who may see what', async () => {
  const { client, done } = await fresh();
  try {
    await setReps(['Asha', 'Roushi']);
    await enrolRep({ name: 'Asha', startDate: today() }, ADMIN.email);
    await sale(client, { rep: 'Asha', lead: 'Asha', amount: 100000 });
    await client.query(`UPDATE orders SET created_at = now() - interval '3 days'`);
    let r = (await flatCommission({ name: 'Asha' })).me;
    equal(r.total, 0, 'a sale made before the start date pays nothing');
    await sale(client, { rep: 'Asha', lead: 'Asha', amount: 100000 });
    r = (await flatCommission({ name: 'Asha' })).me;
    equal(r.bonus, 1000); equal(r.daily, 3000); equal(r.perSale, 250);
    const other = await flatCommission({ name: 'Roushi' }, {});
    equal(other.me, null); equal(other.team, null);
    await removeRep('Asha', ADMIN.email);
    equal((await flatCommission({ name: 'Asha' })).me, null);
  } finally { done(); }
});
test('a rep on the flat plan gets no profit card; everyone else keeps theirs', async () => {
  const { client, done } = await fresh();
  try {
    await setReps(['Asha', 'Roushi']);
    await sale(client, { rep: 'Asha', amount: 1000 });
    await sale(client, { rep: 'Roushi', amount: 1000 });
    assert((await repProfit({ name: 'Asha' })).me, 'before enrolment the old card shows');
    await enrolRep({ name: 'Asha', startDate: '2026-01-01' }, ADMIN.email);
    equal((await repProfit({ name: 'Asha' })).me, null);
    assert((await repProfit({ name: 'Roushi' })).me, 'Roushi unchanged');
    const team = (await repProfit(ADMIN, { all: true })).team.map((r) => r.name);
    assert(!team.includes('Asha') && team.includes('Roushi'), team.join());
    equal(await flatKeyFor({ name: ' ASHA ' }), 'asha');
  } finally { done(); }
});

suite('flat plan discount limit');
test('over 10% off an item is refused for any rep, on the plan or not, and an unchanged edit passes', async () => {
  const { client, done } = await fresh();
  try {
    await client.query(`INSERT INTO products (sku, make, model, category, title, condition, price, active) VALUES ('U1','LG','X','Range','LG range','Refurbished',1000,true)`);
    await enrolRep({ name: 'Asha', startDate: '2026-01-01' }, ADMIN.email);
    const rep = { name: 'Asha', email: 'asha@x.ca' };
    const line = (amount) => [{ description: 'LG range', sku: 'U1', amount, kind: 'unit' }];
    equal(await discountProblem(line(900), rep), '');
    assert((await discountProblem(line(850), rep)).startsWith('Discount over 10%'));
    assert(await discountProblem(line(850), { name: 'Roushi', email: 'r@x.ca' }), 'a rep on no plan is held to it too');
    equal(await discountProblem(line(850), null), '');
    equal(await discountProblem(line(850), rep, { previous: line(850) }), '');
    assert(await discountProblem(line(800), rep, { previous: line(850) }), 'taking more off is checked again');
  } finally { done(); }
});

suite('flat plan, per sale only');
test('A PER-SALE-ONLY REP GETS THE PER-SALE AMOUNT AND NO DAILY FROM THIS PLAN, AND SEES EVERY SALE LIVE', async () => {
  const { client, done } = await fresh();
  try {
    await setReps(['John Tomais', 'Ben']);
    await enrolRep({ name: 'John Tomais', startDate: '2026-01-01', email: 'john@x.ca', perSaleOnly: true }, ADMIN.email);
    await client.query(`INSERT INTO customers (email, name, owner_email) VALUES ('acct@x.ca','Account','john@x.ca')`);
    await sale(client, { rep: 'John Tomais', lead: 'John Tomais', amount: 6000 });         // 250
    await sale(client, { rep: 'Ben', amount: 1500, email: 'acct@x.ca' });                   // his account, nobody named: 50
    await sale(client, { rep: 'Ben', lead: 'Sai', amount: 2500, email: 'acct@x.ca' });      // somebody else named: not his
    await sale(client, { rep: 'John Tomais', amount: 800 });                                // company lead
    const r = (await flatCommission({ name: 'Somebody Else', email: 'john@x.ca' })).me;
    equal(r.perSale, 300); equal(r.daily, 0); equal(r.bonus, 0); equal(r.total, 300);
    equal(r.feed.length, 3);
    equal(r.feed.filter((s) => s.mine).length, 2);
    await client.query(`INSERT INTO products (sku, make, model, category, title, condition, price, active) VALUES ('U3','LG','X','Range','LG range','Refurbished',1000,true)`);
    assert(await discountProblem([{ description: 'x', sku: 'U3', amount: 850, kind: 'unit' }], { name: 'John Tomais', email: 'john@x.ca' }), 'per-sale-only reps are held to the limit too');
  } finally { done(); }
});

test('the discount limit applies before a plan starts, and never to the owner', async () => {
  const { client, done } = await fresh();
  try {
    await client.query(`INSERT INTO products (sku, make, model, category, title, condition, price, active) VALUES ('U2','LG','X','Range','LG range','Refurbished',1000,true)`);
    await enrolRep({ name: 'Asha', startDate: '2999-01-01' }, ADMIN.email);
    const line = [{ description: 'LG range', sku: 'U2', amount: 500, kind: 'unit' }];
    assert(await discountProblem(line, { name: 'Asha', email: 'asha@x.ca' }));
    const before = process.env.ADMIN_EMAILS;
    process.env.ADMIN_EMAILS = ADMIN.email;
    try { equal(await discountProblem(line, ADMIN), ''); }
    finally { if (before === undefined) delete process.env.ADMIN_EMAILS; else process.env.ADMIN_EMAILS = before; }
  } finally { done(); }
});

test('a per-sale-only rep gets the monthly bonus too', async () => {
  const { client, done } = await fresh();
  try {
    await setReps(['John Tomais']);
    await enrolRep({ name: 'John Tomais', startDate: '2026-01-01', email: 'john@x.ca', perSaleOnly: true }, ADMIN.email);
    await sale(client, { rep: 'John Tomais', lead: 'John Tomais', amount: 100000 });
    const r = (await flatCommission({ name: 'John Tomais' })).me;
    equal(r.bonus, 1000); equal(r.daily, 0); equal(r.total, 1250);
  } finally { done(); }
});
