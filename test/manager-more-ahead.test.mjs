// Looking ahead: forecasts say what they are built on, thin data is said out loud, and
// nothing is written except the one number he agrees to.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { ensureShiftSchema } from '../lib/shifts.js';
import { ensureFinanceSchema } from '../lib/finance.js';
import { ensureBankActivitySchema } from '../lib/bank-activity.js';
import { TOOLS_AH, NAMES_AH, GATED_AH, JOBS_AH, PLANS_AH, runToolAH, readBackAH, holidaysOf } from '../lib/manager-more-ahead.js';

suite('manager — looking ahead');

const NOW = new Date('2026-12-08T22:00:00Z'); // a Tuesday evening in Toronto
const today = '2026-12-08';
const addDays = (iso, k) => new Date(Date.parse(`${iso}T12:00:00Z`) + k * 86400_000).toISOString().slice(0, 10);

const log = [];
const said = async (...a) => { log.push(a); };
const ask = (report, input = {}, ctx = {}) => runToolAH('ahead_insight', { report, ...input }, { now: NOW, ...ctx }, said);

async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    await ensureShiftSchema();
    await ensureFinanceSchema();
    await ensureBankActivitySchema();
    log.length = 0;
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    done();
  }
}

const one = async (sql, p) => (await query(sql, p)).rows[0];
let seq = 0;
const sale = (day, amount, email = null) => {
  seq += 1;
  return one(`INSERT INTO orders (order_number, email, name, status, subtotal, hst, total, created_at)
              VALUES ($1,$2,'Buyer','confirmed',$3,0,$3,$4) RETURNING id`, [`T-${seq}`, email || `b${seq}@x.test`, amount, `${day}T16:00:00Z`]);
};
const stop = (day, status = 'scheduled', extra = {}) => {
  seq += 1;
  return one(`INSERT INTO jobs (job_number, type, status, job_date, customer_name, phone, address, driver_id, client_id, charge_amount, created_at)
              VALUES ($1,'delivery',$2,$3,'Pat',$4,'1 Main St',$5,$6,$7,$8) RETURNING id`,
  [`J-${seq}`, status, day, extra.phone || null, extra.driver || null, extra.client || null, extra.charge ?? null, `${addDays(day || today, -3)}T12:00:00Z`]);
};

test('two tools, one gated, and every job has a plan and stays inside the business', async () => {
  equal([...NAMES_AH], ['ahead_insight', 'ahead_record']);
  equal([...GATED_AH], ['ahead_record']);
  equal(TOOLS_AH.length, 2);
  for (const [k, j] of Object.entries(JOBS_AH)) {
    assert(PLANS_AH[k], k);
    assert(['owner', 'office'].includes(j.audience), k);
  }
  equal(await readBackAH('ahead_insight', {}), 'ahead_insight');
});

test('Ontario holidays land on the right days', () => {
  const day = (y, name) => holidaysOf(y).find((h) => h.name === name).day;
  equal(day(2026, 'Thanksgiving'), '2026-10-12');
  equal(day(2026, 'Good Friday'), '2026-04-03');
  equal(day(2026, 'Victoria Day'), '2026-05-18');
  equal(day(2027, 'Family Day'), '2027-02-15');
  equal(day(2026, 'Black Friday'), '2026-11-27');
});

test('with no records, every forecast says so instead of guessing', () => db(async () => {
  const f = await ask('sales_forecast');
  assert(/Too little/.test(f.headline), f.headline);
  assert(!/\$/.test(f.headline));
  assert(/Too little/.test((await ask('trends')).headline));
  assert(/cannot say what a full day is/.test((await ask('capacity')).headline));
  const h = await ask('holidays');
  assert(/no last year yet/.test(h.headline), h.headline);
  assert(/nothing from a year ago/.test(h.basedOn));
  assert((await ask('score_decision')).error);
}));

test('a steady fortnight is forecast from weekdays, with the basis stated', () => db(async () => {
  for (let k = 1; k <= 56; k += 1) await sale(addDays(today, -k), 100);
  const f = await ask('sales_forecast');
  assert(/\$1,400/.test(f.headline), f.headline);
  assert(/last 56 days/.test(f.basedOn));
  assert(f.rows.some((r) => /would have said \$1,400.*you did \$1,400/.test(r)), JSON.stringify(f.rows));
}));

test('trends report only what moved a lot', () => db(async () => {
  // Weeks end Sunday 2026-12-06.
  for (let k = 0; k < 28; k += 1) await sale(addDays('2026-12-06', -k), 300);
  for (let k = 28; k < 56; k += 1) await sale(addDays('2026-12-06', -k), 100);
  const t = await ask('trends');
  assert(t.rows.some((r) => /Sales before HST.*up 200%/.test(r)), JSON.stringify(t));
  assert(!t.rows.some((r) => /Number of sales/.test(r)));
  equal(t.notRead, []);
  const items = await PLANS_AH.ah_trends({ now: NOW });
  equal(items.length, 1);
  await query(`CREATE TABLE IF NOT EXISTS manager_auto_sends (job text, ref text, sent_to text, body text, status text, reason text, at timestamptz DEFAULT now(), PRIMARY KEY (job, ref))`);
  await query('INSERT INTO manager_auto_sends (job, ref) VALUES ($1,$2)', ['ah_trends', items[0].ref]);
  equal(await PLANS_AH.ah_trends({ now: NOW }), []);
}));

test('capacity: worked out from finished stops, his figure wins, and a dry run writes nothing', () => db(async () => {
  for (let k = 1; k <= 12; k += 1) for (let i = 0; i < 3; i += 1) await stop(addDays(today, -k), 'done');
  for (let i = 0; i < 4; i += 1) await stop(addDays(today, 2));
  let c = await ask('capacity');
  assert(/1 day short/.test(c.headline), c.headline);
  assert(/4 booked of 3, full/.test(c.rows[0]), c.rows[0]);
  const dry = await runToolAH('ahead_record', { action: 'set_capacity', stops_per_day: 10 }, { now: NOW, dry: true }, said);
  assert(/would/.test(dry.said));
  equal(log.length, 0);
  assert(/of 3/.test((await ask('capacity')).rows[0]));
  assert((await runToolAH('ahead_record', { action: 'set_capacity', stops_per_day: 2.5 }, {}, said)).error);
  assert((await runToolAH('ahead_record', { action: 'set_capacity', stops_per_day: 10 }, { now: NOW }, said)).ok);
  equal(log.length, 1);
  c = await ask('capacity');
  assert(/has room/.test(c.headline), c.headline);
  assert(/Your figure of 10/.test(c.basedOn));
}));

test('one supplier carrying most of the bills is flagged; thin client data is said', () => db(async () => {
  for (let i = 0; i < 5; i += 1) {
    await query('INSERT INTO purchase_invoices (vendor, invoice_number, invoice_date, subtotal, total) VALUES ($1,$2,$3,$4,$4)',
      [i < 4 ? (i % 2 ? 'Second Shop' : 'SecondShop') : 'Other Co', `N${i}`, addDays(today, -5), 1000]);
  }
  const c = await ask('concentration');
  assert(/80% of what suppliers billed/.test(c.rows[0]), JSON.stringify(c));
  assert(c.rows.some((r) => /Delivery clients: too few/.test(r)));
}));

test('tomorrow: a number that failed before and a defect are predicted', () => db(async () => {
  await stop(addDays(today, -10), 'failed', { phone: '416-555-0101' });
  await stop(addDays(today, 1), 'scheduled', { phone: '(416) 555-0101' });
  await query(`INSERT INTO manager_absences (who, day) VALUES ('Sam', $1)`, [addDays(today, 1)]);
  await query(`INSERT INTO manager_truck_checks (vehicle, day, defects) VALUES ('Box truck', $1, '{brake light}')`, [today]);
  const t = await ask('tomorrow');
  const text = t.rows.join(' ');
  assert(/failed before/.test(text), JSON.stringify(t));
  assert(/Sam is recorded as off/.test(text));
  assert(/brake light/.test(text));
  const items = await PLANS_AH.ah_tomorrow({ now: NOW });
  equal(items.length, 1);
  assert(!/no time window/.test(items[0].body));
}));

test('the dividend plan names the gap and what it rests on', () => db(async () => {
  const r = await runToolAH('ahead_insight', { report: 'dividend_plan' }, {}, said);
  assert(!r.error, r.error);
  assert(/still to find/.test(r.headline), r.headline);
  assert(/Profit 3/.test(r.basedOn));
}));

test('a decision is laid out as factors, with what cannot be seen', () => db(async () => {
  const forecast = async () => ({ start: 20000, weeklyIn: 1000, weeklyOut: 1000, floor: 5000 });
  const r = await ask('score_decision', { decision: 'Buy a second truck', move: 'truck', amount: 40000 }, { forecast });
  assert(!r.error, r.error);
  assert(r.against.some((x) => /^Cash:.*minus \$20,000/.test(x)), JSON.stringify(r));
  assert(r.unknown.some((x) => /^Return:/.test(x)));
  assert(!('score' in r));
}));
