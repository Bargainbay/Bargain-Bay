// The decisions taken in his place.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { runToolVM } from '../lib/manager-mandate.js';
import { runToolVA, runDiscounts, PLANS_VA } from '../lib/manager-vac-decide.js';
import { DISCOUNT_REASON } from '../lib/flat-discount.js';
import { PLANS_VD } from '../lib/manager-vac-day.js';
import { PLANS_VY } from '../lib/manager-vac-money.js';
import { PLANS_VC } from '../lib/manager-vac-customers.js';
import { autoState } from '../lib/manager-auto.js';

suite('manager — standing in: discounts, refunds, overtime');

const now = new Date('2026-12-20T15:00:00Z');
const ctx = { caller: 'Owner', now };
async function db(fn) { const { client, done } = await withTestDb(); try { await fn(client); } finally { done(); } }
const on = (extra) => runToolVM('vacation_set', { action: 'start', from: '2026-12-20', to: '2026-12-27', ...extra }, ctx);
const unit = (sku, price, cost) => query(`INSERT INTO products (sku, make, model, title, category, condition, price, cost, active) VALUES ($1,'LG','M','LG fridge','Refrigerator','New Open Box',$2,$3,true)`, [sku, price, cost]);
async function ask(sku, amount, reason = `${DISCOUNT_REASON}: x`) {
  const { rows } = await query(
    `INSERT INTO invoice_approval_requests (requested_by, requested_name, payload, payload_hash, reason, customer, total) VALUES ('rep@x.ca','Rep',$1::jsonb,$2,$3,'Pat',$4) RETURNING id`,
    [JSON.stringify({ name: 'Pat', items: [{ kind: 'unit', sku, description: 'LG fridge', amount }], addHst: true }), `${sku}${amount}${reason}`.slice(0, 32), reason, amount]);
  return Number(rows[0].id);
}

test('off vacation: nothing is answered, no message is built', () => db(async () => {
  await unit('A1', 1000, 400); await ask('A1', 850);
  const approve = async () => { throw new Error('must not run'); };
  equal((await runDiscounts({ now, approve })).off, true);
  equal((await PLANS_VA.vac_daily({ now })).length, 0);
  assert((await runToolVA('stand_in_decide', { action: 'overtime', person: 'Sam', hours: 2 }, ctx)).error);
}));

test('a discount inside the limit is approved once; over it, under cost or under the vendor is held', () => db(async () => {
  await on({ discount: 200, daily_total: 500 });
  await unit('A1', 1000, 400); await unit('B2', 1000, 400); await unit('C3', 1000, 900);
  const good = await ask('A1', 850); await ask('B2', 700); await ask('C3', 850); await ask('A1', 860, 'Under the floor');
  const ran = [];
  const approve = async (id) => { ran.push(id); };
  const dry = await runDiscounts({ now, dry: true, approve });
  equal([ran.length, dry.rows.map((r) => r.status)], [0, ['would_do', 'would_hold', 'would_hold', 'would_hold']]);
  const real = await runDiscounts({ now, approve });
  equal([ran, real.rows.map((r) => r.status)], [[good], ['done', 'held', 'held', 'held']]);
  equal((await runDiscounts({ now, approve })).rows.length, 0);
}));

test('overtime inside the limit, shift change only if it may move work, practice writes nothing', () => db(async () => {
  await on({ overtime_hours: 3 });
  const go = (input, extra = {}) => runToolVA('stand_in_decide', input, { ...ctx, ...extra });
  assert((await go({ action: 'overtime', person: 'Sam', hours: 2 }, { dry: true })).said.includes('would approve'));
  equal((await query('SELECT count(*)::int AS n FROM manager_alone')).rows[0].n, 0);
  assert((await go({ action: 'overtime', person: 'Sam', hours: 2 })).said.startsWith('Approved'));
  assert((await go({ action: 'overtime', person: 'Lee', hours: 8 })).said.startsWith('Held'));
  assert((await go({ action: 'shift', person: 'Sam', change: 'starts at noon' })).said.startsWith('Held'));
  const [msg] = await PLANS_VA.vac_daily({ now });
  assert(msg.body.includes('I decided 1'), msg.body);
}));

test('repair, part out or scrap says why', () => db(async () => {
  await unit('A1', 1000, 400);
  const call = async (repair_cost, parts_value) => (await runToolVA('stand_in', { report: 'unit_call', sku: 'a1', repair_cost, parts_value }, ctx)).headline;
  equal(await call(100), 'I would repair.');
  equal(await call(500, 150), 'I would part out.');
  equal(await call(700), 'I would scrap.');
}));

test('with vacation mode off, no vacation job says or does anything', () => db(async () => {
  await unit('A1', 1000, 400); await ask('A1', 850);
  for (const [key, plan] of Object.entries({ ...PLANS_VA, ...PLANS_VD, ...PLANS_VY, ...PLANS_VC })) {
    equal((await plan({ now })).length, 0, key);
  }
  equal((await query(`SELECT status FROM invoice_approval_requests`)).rows.map((r) => r.status), ['pending']);
}));

test('invoice reminders are switched on only while he allows them', () => db(async () => {
  equal((await autoState()).vy_chase.on, false);
  await on({ chase_invoices: true });
  equal((await autoState()).vy_chase.on, true);
  await runToolVM('vacation_set', { action: 'end' }, ctx);
  equal((await autoState()).vy_chase.on, false);
}));
