// The risk checks: quiet when nothing is wrong, each problem said once, previews read only.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { __useTestDatabase } from '../lib/db.js';
import { ensureAutoSchema } from '../lib/manager-auto.js';
import { JOBS_RISK, PLANS_RISK } from '../lib/manager-auto-risk.js';
import { TOOLS_M, NAMES_M, runToolM, readBackM } from '../lib/manager-tools-m.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { torontoToday } from '../lib/constants.js';

suite('manager risk checks');

// Monday 2026-11-23. Toronto is UTC-5.
const at = (hhmm, day = '2026-11-23') => new Date(`${day}T${hhmm}:00-05:00`);
const iso = (hhmm, day) => at(hhmm, day).toISOString();

async function db() {
  const t = await withTestDb();
  await ensureAutoSchema();
  await ensureJobSchema();
  const q = async (sql, p) => (await t.client.query(sql, p)).rows;
  const insert = async (table, row) => {
    const k = Object.keys(row);
    return (await q(`INSERT INTO ${table} (${k.join(',')}) VALUES (${k.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, k.map((x) => row[x])))[0];
  };
  // what the runner does after a message goes
  const send = async (key, ctx) => {
    const out = [];
    for (const i of await PLANS_RISK[key](ctx)) {
      const r = await q(`INSERT INTO manager_auto_sends (job, ref, status) VALUES ($1,$2,'sent') ON CONFLICT (job, ref) DO NOTHING RETURNING ref`, [key, i.ref]);
      if (r.length) out.push(i);
    }
    return out;
  };
  const driver = (await insert('users', { email: 'd@x.ca', name: 'Nick', password_hash: 'x', is_driver: true })).id;
  return { ...t, q, insert, send, driver };
}

test('every plan has a job, nothing is for customers, and an empty database is quiet and untouched', async () => {
  const { client, done } = await db();
  const writes = [];
  __useTestDatabase({ ...client, query: (sql, p) => { if (/^\s*(insert|update|delete|create|alter|drop)\b/i.test(sql)) writes.push(sql); return client.query(sql, p); } });
  try {
    equal(Object.keys(PLANS_RISK), Object.keys(JOBS_RISK));
    assert(Object.values(JOBS_RISK).every((j) => j.audience !== 'customer'));
    const env = { BACKUP_DRIVE_FOLDER_ID: 'x' };
    for (const day of ['2026-11-23', '2026-12-08']) {
      for (const k of Object.keys(PLANS_RISK)) equal((await PLANS_RISK[k]({ now: at('11:00', day), env })).length, 0, k);
    }
    // lib/settings makes sure its own table exists on any read; the runner does the same.
    equal(writes.filter((w) => !/CREATE TABLE IF NOT EXISTS settings/.test(w)), []);
  } finally { done(); }
});

test('late start: judged on their own habit, once, and not for someone driving', async () => {
  const { insert, send, driver, done } = await db();
  try {
    const sam = (await insert('employees', { email: 's@x.ca', name: 'Sam' })).id;
    const nick = (await insert('employees', { email: 'd@x.ca', name: 'Nick' })).id;
    const rare = (await insert('employees', { email: 'r@x.ca', name: 'Rare' })).id;
    for (const d of ['2026-11-02', '2026-11-09', '2026-11-16']) {
      for (const e of [sam, nick]) await insert('staff_shifts', { employee_id: e, started_at: iso('10:00', d), ended_at: iso('18:00', d) });
    }
    await insert('staff_shifts', { employee_id: rare, started_at: iso('10:00', '2026-11-16'), ended_at: iso('18:00', '2026-11-16') });
    await insert('driver_shifts', { user_id: driver, started_at: iso('09:00') });
    equal((await send('risk_staff_late', { now: at('10:45') })).length, 0);
    const [m] = await send('risk_staff_late', { now: at('11:05') });
    equal(m.body, 'Sam: not clocked in; usually starts about 10:00 am on this day');
    equal((await send('risk_staff_late', { now: at('12:00') })).length, 0);
  } finally { done(); }
});

test('overtime: warns at 38, again over 44, counts overlapping clocks once', async () => {
  const { insert, send, driver, done } = await db();
  try {
    const nick = (await insert('employees', { email: 'n@x.ca', name: 'Nick' })).id;
    for (const d of ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26']) {
      await insert('staff_shifts', { employee_id: nick, started_at: iso('08:00', d), ended_at: iso('18:00', d) });
      await insert('driver_shifts', { user_id: driver, started_at: iso('12:00', d), ended_at: iso('18:00', d) });
    }
    const [m] = await send('risk_overtime', { now: at('19:00', '2026-11-26') });
    equal(m.body, 'Nick: 40.0 hours since Monday, 4.0 left before overtime');
    equal((await send('risk_overtime', { now: at('19:30', '2026-11-26') })).length, 0);
    // a shift still running counts up to now
    await insert('staff_shifts', { employee_id: nick, started_at: iso('08:00', '2026-11-27') });
    const [o] = await send('risk_overtime', { now: at('13:00', '2026-11-27') });
    assert(o.body.includes('45.0 hours') && o.body.includes('1.0 over 44'), o.body);
    equal((await send('risk_overtime', { now: at('14:00', '2026-11-27') })).length, 0);
  } finally { done(); }
});

test('truck at night: real movement only, not a late run with a driver clocked in', async () => {
  const { insert, send, driver, done } = await db();
  try {
    const van = (await insert('vehicles', { name: 'Box truck' })).id;
    const other = (await insert('vehicles', { name: 'Van 2' })).id;
    const ping = (v, when, lat, speed) => insert('driver_pings', { vehicle_id: v, lat, lng: -79.08, speed_kmh: speed, at: when });
    await ping(van, iso('14:00', '2026-11-22'), 43.9, 60);               // daytime
    await ping(van, iso('23:00', '2026-11-22'), 43.84, 0);               // parked jitter
    await ping(van, iso('23:10', '2026-11-22'), 43.8401, 3);
    await insert('driver_shifts', { user_id: driver, vehicle_id: other, started_at: iso('18:00', '2026-11-22') });
    await ping(other, iso('23:00', '2026-11-22'), 43.84, 50);
    await ping(other, iso('23:10', '2026-11-22'), 43.9, 50);
    equal((await send('risk_truck_night', { now: at('06:00') })).length, 0);
    await ping(van, iso('00:20'), 43.85, 45);
    await ping(van, iso('00:30'), 43.9, 58);
    const [m] = await send('risk_truck_night', { now: at('00:40') });
    assert(m.body.includes('Box truck') && m.body.includes('2026-11-22') && m.body.includes('top 58') && !m.body.includes('Van 2'), m.body);
    equal((await send('risk_truck_night', { now: at('01:00') })).length, 0);
  } finally { done(); }
});

test('expiries: nothing until a date is told, then at 30 days, 7 days and expired, once each', async () => {
  const { q, insert, send, done } = await db();
  try {
    await insert('vehicles', { name: 'Box truck' });
    equal((await send('risk_expiry', { now: at('09:00') })).length, 0);
    assert((await runToolM('list_expiries')).note.includes('no expiry warning'));
    equal(TOOLS_M.length, 2); assert(NAMES_M.has('record_expiry'));
    assert(readBackM('record_expiry', { kind: 'plate', subject: 'box', expires_on: '2027-01-01' }).includes('plate sticker'));
    const today = torontoToday();
    const plus = (n) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
    assert((await runToolM('record_expiry', { kind: 'plate', subject: 'box', expires_on: '2027-02-31' })).error);
    assert((await runToolM('record_expiry', { kind: 'plate', subject: 'box', expires_on: plus(20) }, { dry: true })).said.startsWith('would record'));
    equal((await q('SELECT count(*)::int AS n FROM manager_expiries'))[0].n, 0);
    const said = [];
    await runToolM('record_expiry', { kind: 'plate', subject: 'box', expires_on: plus(20) }, {}, async (...a) => said.push(a));
    await runToolM('record_expiry', { kind: 'plate', subject: 'Box Truck', expires_on: plus(20) });
    equal((await q('SELECT subject FROM manager_expiries')).map((r) => r.subject), ['Box truck']);
    equal(said.length, 1);
    const now = new Date(`${today}T16:00:00Z`);
    const [m] = await send('risk_expiry', { now });
    assert(m.body.includes('Box truck: plate sticker expires in 20 days'), m.body);
    equal((await send('risk_expiry', { now })).length, 0);
    const later = (n) => ({ now: new Date(now.getTime() + n * 86400_000) });
    assert((await send('risk_expiry', later(14)))[0].body.includes('in 6 days'));
    assert((await send('risk_expiry', later(22)))[0].body.includes('EXPIRED 2 days ago'));
    equal((await send('risk_expiry', later(23))).length, 0);
  } finally { done(); }
});

test('big cart: over $1,000 of units still for sale, once', async () => {
  const { insert, send, done } = await db();
  try {
    const old = new Date(Date.now() - 6 * 3600_000).toISOString();
    await insert('products', { sku: 'BIG', title: 'Fridge', price: 1500, active: true });
    await insert('products', { sku: 'SMALL', title: 'Microwave', price: 200, active: true });
    await insert('cart_sessions', { token: 'tokenbig1', email: 'a@x.ca', skus: ['BIG'], created_at: old, updated_at: old });
    await insert('cart_sessions', { token: 'tokensml1', email: 'b@x.ca', skus: ['SMALL'], created_at: old, updated_at: old });
    const [m] = await send('risk_big_cart', { now: new Date() });
    assert(m.body.includes('a@x.ca') && m.body.includes('BIG') && !m.body.includes('b@x.ca'), m.body);
    equal((await send('risk_big_cart', { now: new Date() })).length, 0);
  } finally { done(); }
});

test('consignment: one line a vendor, only sold and unpaid over 14 days, once', async () => {
  const { insert, send, done } = await db();
  try {
    const unit = async (sku, sold, paid) => {
      await insert('products', { sku, title: sku, price: 900, sold_at: sold });
      await insert('consignment_units', { sku, vendor: 'Abi', cost: 500, paid_on: paid || null });
    };
    await unit('A1', iso('12:00', '2026-11-01'));
    await unit('A2', iso('12:00', '2026-11-02'));
    await unit('NEW', iso('12:00', '2026-11-20'));
    await unit('PAID', iso('12:00', '2026-11-01'), '2026-11-05');
    await unit('HERE', null);
    const [m] = await send('risk_consignment_owed', { now: at('10:00') });
    assert(m.body.startsWith('Abi: $1,000.00') && m.body.includes('22 days') && !/NEW|PAID|HERE/.test(m.body), m.body);
    equal((await send('risk_consignment_owed', { now: at('11:00') })).length, 0);
  } finally { done(); }
});

test('warranty ending: open calls near the end of their term only', async () => {
  const { insert, send, done } = await db();
  try {
    let n = 0;
    const call = async (delivered, status = 'open') => {
      n += 1;
      const o = await insert('orders', { order_number: `BB-${n}`, name: 'Sam', email: 's@x.ca', total: 1, status: 'delivered', delivered_at: delivered });
      await insert('service_tickets', { ticket_number: `SC-${n}`, order_id: o.id, customer_name: 'Sam', appliance: 'Washer', status, opened_at: iso('09:00', '2026-11-01') });
      return o;
    };
    await call(iso('12:00', '2025-12-01'));              // ends Dec 1: soon
    await call(iso('12:00', '2026-06-01'));              // months left
    await call(iso('12:00', '2025-12-01'), 'resolved');
    const six = await call(iso('12:00', '2026-06-05'));  // six months recorded: ends Dec 5
    const inv = await insert('invoices', { number: 'INV-1', email: 's@x.ca', status: 'paid', total: 1, order_id: six.id });
    await insert('invoice_items', { invoice_id: inv.id, description: 'Washer', amount: 1, warranty_months: 6 });
    const [m] = await send('risk_warranty_ending', { now: at('10:00') });
    const lines = m.body.split('\n');
    equal(lines.length, 2);
    assert(lines[0].startsWith('SC-1') && lines[0].includes('assumed 12') && lines[1].startsWith('SC-4') && !lines[1].includes('assumed'), m.body);
    equal((await send('risk_warranty_ending', { now: at('11:00') })).length, 0);
  } finally { done(); }
});

test('backup: only a lost day that has since recovered', async () => {
  const { q, insert, send, done } = await db();
  try {
    const env = { BACKUP_DRIVE_FOLDER_ID: 'x' };
    await insert('cron_daily', { name: 'backup-offsite', day: '2026-11-22', runs: 24, fails: 24 });
    await insert('cron_heartbeats', { name: 'backup-offsite', last_run_at: iso('08:00'), last_ok_at: iso('08:00', '2026-11-21') });
    equal((await send('risk_backup_missed', { now: at('09:00'), env })).length, 0, 'still failing is the health email');
    await q(`UPDATE cron_heartbeats SET last_ok_at = $1`, [iso('08:00')]);
    equal((await send('risk_backup_missed', { now: at('09:00'), env: {} })).length, 0);
    const [m] = await send('risk_backup_missed', { now: at('09:00'), env });
    assert(m.body.includes('2026-11-22') && m.body.includes('all 24 runs failed'), m.body);
    equal((await send('risk_backup_missed', { now: at('10:00'), env })).length, 0);
  } finally { done(); }
});

test('month end: last month only, from the 3rd, each item once; an unreadable source says so', async () => {
  const { q, insert, send, done } = await db();
  try {
    await insert('bank_activity', { ext_id: 'a', activity_date: '2026-11-10', amount: -250 });
    await insert('bank_activity', { ext_id: 'b', activity_date: '2026-12-01', amount: -999 });
    await insert('expenses', { incurred_on: '2026-11-12', category: 'Fuel', amount: 50 });
    equal((await send('risk_month_end', { now: at('10:00', '2026-12-02') })).length, 0);
    const [m] = await send('risk_month_end', { now: at('10:00', '2026-12-03') });
    assert(m.subject.includes('November 2026') && m.body.includes('$250.00') && m.body.includes('no HST answer') && !m.body.includes('999'), m.body);
    equal((await send('risk_month_end', { now: at('10:00', '2026-12-04') })).length, 0);
    await q('ALTER TABLE bank_activity RENAME TO bank_gone');
    const [u] = await send('risk_month_end', { now: at('10:00', '2026-12-05') });
    assert(u.body.includes('could not check bank payments') && u.body.includes('could not check money received'), u.body);
    equal((await send('risk_month_end', { now: at('10:00', '2026-12-06') })).length, 0);
  } finally { done(); }
});
