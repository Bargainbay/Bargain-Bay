// The floor checks: quiet when nothing is wrong, and each problem said once.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { ensureAutoSchema } from '../lib/manager-auto.js';
import { JOBS_FLOOR, PLANS_FLOOR } from '../lib/manager-auto-floor.js';

suite('manager floor checks');

// Monday 2026-11-23. Toronto is UTC-5.
const at = (hhmm, day = '2026-11-23') => new Date(`${day}T${hhmm}:00-05:00`);
const fetcher = (body, ok = true) => async () => ({ ok, status: ok ? 200 : 500, json: async () => body, text: async () => String(body) });

async function db() {
  const t = await withTestDb();
  await ensureAutoSchema();
  const q = async (sql, p) => (await t.client.query(sql, p)).rows;
  const insert = async (table, row) => {
    const k = Object.keys(row);
    return (await q(`INSERT INTO ${table} (${k.join(',')}) VALUES (${k.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, k.map((x) => row[x])))[0];
  };
  // what the runner does after a message goes
  const send = async (key, ctx) => {
    const items = await PLANS_FLOOR[key](ctx);
    const out = [];
    for (const i of items) {
      const r = await q(`INSERT INTO manager_auto_sends (job, ref, status) VALUES ($1,$2,'sent') ON CONFLICT (job, ref) DO NOTHING RETURNING ref`, [key, i.ref]);
      if (r.length) out.push(i);
    }
    return out;
  };
  const driver = (await insert('users', { email: 'd@x.ca', name: 'Nick', password_hash: 'x', is_driver: true })).id;
  return { ...t, q, insert, send, driver };
}
let n = 100;
const job = (insert, o) => { n += 1; return insert('jobs', { job_number: `RS-${n}`, type: 'delivery', status: 'scheduled', job_date: '2026-11-23', customer_name: 'Ariel', ...o }); };

test('every plan has a job, nothing is for customers, and an empty database is quiet', async () => {
  const { send, done } = await db();
  try {
    equal(Object.keys(PLANS_FLOOR), Object.keys(JOBS_FLOOR));
    assert(Object.values(JOBS_FLOOR).every((j) => j.audience !== 'customer'));
    const ctx = { now: at('10:00'), floor: async () => ({ ok: true, units: [] }), trackerRows: async () => [], fetcher: fetcher({ items: [] }), needPhotos: async () => ({ units: [] }) };
    for (const k of Object.keys(PLANS_FLOOR)) equal((await send(k, ctx)).length, 0, k);
  } finally { done(); }
});

test('driver with stops and no shift: not before 8:30, once, and not if clocked in', async () => {
  const { insert, send, driver, done } = await db();
  try {
    const other = (await insert('users', { email: 'e@x.ca', name: 'Ardy', password_hash: 'x', is_driver: true })).id;
    await job(insert, { driver_id: driver, driver2_id: other });
    await insert('driver_shifts', { user_id: other, started_at: at('07:00').toISOString() });
    equal((await send('driver_not_started', { now: at('08:15') })).length, 0);
    const [m] = await send('driver_not_started', { now: at('08:35') });
    assert(m.speak.includes('Nick') && !m.speak.includes('Ardy'), m.speak);
    equal(m.channel, 'owner');
    equal((await send('driver_not_started', { now: at('09:00') })).length, 0);
  } finally { done(); }
});

test('fuel: flags a van well over its own usual, and says nothing with a reading missing', async () => {
  const { q, insert, send, driver, done } = await db();
  try {
    const van = (await insert('vehicles', { name: 'Box truck' })).id;
    let km = 1000;
    const week = async (day, dist, spend) => {
      await insert('driver_shifts', { user_id: driver, vehicle_id: van, started_at: at('08:00', day).toISOString(), ended_at: at('17:00', day).toISOString(), start_km: km, end_km: km + dist });
      km += dist;
      await insert('dispatch_expenses', { expense_date: day, kind: 'gas', amount: spend, vehicle_id: van });
    };
    for (const d of ['2026-10-20', '2026-10-27', '2026-11-03']) await week(d, 300, 90);
    await week('2026-11-10', 200, 150);
    await week('2026-11-17', 200, 150);
    const items = await PLANS_FLOOR.fuel_check({ now: at('10:00') });
    equal(items.length, 1);
    assert(items[0].body.includes('Box truck') && items[0].body.includes('$180.00'), items[0].body);
    await q(`UPDATE driver_shifts SET end_km = NULL WHERE started_at = $1`, [at('08:00', '2026-11-17').toISOString()]);
    equal((await send('fuel_check', { now: at('10:00') })).length, 0);
  } finally { done(); }
});

test('stuck units: over five days only, each once; RS Ops down says so once', async () => {
  const { send, done } = await db();
  try {
    const u = (id, status, since) => ({ id, status, since, model: 'M1' });
    const floor = async () => ({ ok: true, units: [u('A', 'repair', '2026-11-10T12:00:00Z'), u('B', 'cleaning', '2026-11-20T12:00:00Z'), u('C', 'qa', '2026-11-01T12:00:00Z')] });
    const [m] = await send('floor_stuck', { now: at('10:00'), floor });
    equal(m.body, 'A (M1): in repair 13 days');
    equal((await send('floor_stuck', { now: at('10:10'), floor })).length, 0);
    const [later] = await send('floor_stuck', { now: at('10:00', '2026-11-27'), floor });
    equal(later.body, 'B (M1): in cleaning 7 days');
    const down = { now: at('10:00'), floor: async () => ({ ok: false, error: 'RS Ops answered 500' }) };
    equal((await send('floor_stuck', down)).length, 1);
    equal((await send('floor_stuck', down)).length, 0);
  } finally { done(); }
});

test('part arrived: only a unit seen waiting and now in repair; the tech is texted once', async () => {
  const { q, insert, send, done } = await db();
  try {
    await insert('employees', { email: 't@x.ca', name: 'Dinesh', phone: '4165550111' });
    await q(`INSERT INTO settings (key, value) VALUES ('tech_manager', '{"people":[{"email":"t@x.ca","names":["Dinesh"]}]}'::jsonb)
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    const floorOf = (a, b) => async () => ({ ok: true, units: [{ id: 'A', status: a }, { id: 'B', status: b }] });
    equal((await send('part_arrived', { now: at('09:00'), floor: floorOf('parts', 'repair') })).length, 0);
    const [m] = await send('part_arrived', { now: at('09:10'), floor: floorOf('repair', 'repair') });
    equal(m.channel, 'sms'); equal(m.to, '+14165550111');
    assert(m.body.includes('parts are in for A.') && !/\bB\b/.test(m.body), m.body);
    equal((await send('part_arrived', { now: at('09:20'), floor: floorOf('repair', 'repair') })).length, 0);
    // A long gap in watching: nobody can say when it came in, so nothing is claimed.
    equal((await send('part_arrived', { now: at('09:00', '2026-11-24'), floor: floorOf('repair', 'parts') })).length, 0);
    equal((await send('part_arrived', { now: at('09:00', '2026-11-27'), floor: floorOf('repair', 'repair') })).length, 0);
  } finally { done(); }
});

test('listing gaps: finished units with no price and units with no photo, once; no photo claim when RS Ops is down', async () => {
  const { send, done } = await db();
  try {
    const ctx = {
      now: at('11:00'),
      trackerRows: async () => [
        { sku: 'P1', status: 'Tested Working', price: '' },
        { sku: 'P2', status: 'Tested Working - Needs Cleaning', price: '' },
        { sku: 'P3', status: 'Tested Working', price: '$400.00' }],
      needPhotos: async () => ({ units: [{ sku: 'F1', make: 'LG', model: 'X', spot: 'V2' }] }),
      fetcher: fetcher({}, false)
    };
    const [m] = await send('listing_gaps', ctx);
    assert(m.body.includes('P1') && !m.body.includes('P2') && !m.body.includes('P3') && !m.body.includes('F1'), m.body);
    const [p] = await send('listing_gaps', { ...ctx, fetcher: fetcher({ items: [] }) });
    assert(p.body.includes('F1') && !p.body.includes('P1'), p.body);
    equal((await send('listing_gaps', { ...ctx, fetcher: fetcher({ items: [] }) })).length, 0);
  } finally { done(); }
});

test('partner ads, repeat calls and waiting imports are each said once', async () => {
  const { insert, send, done } = await db();
  try {
    const now = at('11:00');
    const post = (sku, gone, down) => insert('affiliate_posts', { partner_email: 'p@x.ca', member_email: 'm@x.ca', sku, gone_at: gone, taken_down_at: down || null });
    await post('OLD', at('10:00', '2026-11-19').toISOString());
    await post('NEW', at('10:00').toISOString());
    await post('DOWN', at('10:00', '2026-11-19').toISOString(), now.toISOString());
    const [a] = await send('partner_ads_up', { now });
    assert(a.body.includes('OLD') && !a.body.includes('NEW') && !a.body.includes('DOWN'), a.body);

    const ticket = (o) => insert('service_tickets', { customer_name: 'Sam', appliance: 'Washer', opened_at: at('09:00').toISOString(), ...o });
    await ticket({ phone: '(416) 555-0001', opened_at: at('09:00', '2026-10-01').toISOString() });
    await ticket({ phone: '4165550001' });
    await ticket({ phone: '4165550002' });
    const [r] = await send('repeat_service', { now });
    assert(r.body.split('\n').length === 1 && r.body.includes('Oct 01'), r.body);

    const batch = (o) => insert('import_batches', { created_by: 'freightcom-watch', rows: JSON.stringify([['a'], ['b'], ['c']]), created_at: at('06:00').toISOString(), ...o });
    await batch({ batch_number: 'IMP-1' });
    await batch({ batch_number: 'IMP-2', status: 'approved', decided_at: at('07:00').toISOString(), job_ids: [1], overrides: JSON.stringify({ 0: { drop: true } }) });
    await batch({ batch_number: 'IMP-3', status: 'cancelled' });
    await batch({ batch_number: 'IMP-4', created_by: 'someone@x.ca' });
    const [i] = await send('imports_waiting', { now });
    assert(i.body.includes('IMP-1') && i.body.includes('IMP-2: approved, but 1 row never') && !/IMP-[34]/.test(i.body), i.body);
    for (const k of ['partner_ads_up', 'repeat_service', 'imports_waiting']) equal((await send(k, { now })).length, 0, k);
  } finally { done(); }
});

test('payment link: quiet when the invoice opens, once when it does not', async () => {
  const { insert, send, done } = await db();
  const keep = process.env.AUTH_SECRET;
  try {
    process.env.AUTH_SECRET = keep || 'test-secret-test-secret-test-secret';
    await insert('invoices', { number: 'INV-9001', email: 'a@x.ca', status: 'open', total: 10 });
    equal((await send('payment_link_check', { now: at('09:00'), fetcher: fetcher('Invoice INV-9001') })).length, 0);
    const bad = { now: at('09:00'), fetcher: fetcher('Find your invoice INV-9001') };
    const [m] = await send('payment_link_check', bad);
    assert(m.body.includes('prove who they are') && !m.body.includes('?t='), m.body);
    equal((await send('payment_link_check', bad)).length, 0);
  } finally {
    if (keep === undefined) delete process.env.AUTH_SECRET; else process.env.AUTH_SECRET = keep;
    done();
  }
});

test('friday note: only what went wrong, only recorded money, once a week', async () => {
  const { insert, send, done } = await db();
  try {
    const now = at('16:00', '2026-11-27');
    await job(insert, { job_date: '2026-11-24', status: 'done' });
    equal((await send('friday_wrong', { now })).length, 0);
    await job(insert, { job_date: '2026-11-24', status: 'failed', fail_reason: 'no_answer', pay_amount: 40 });
    await job(insert, { job_date: '2026-11-13', status: 'failed', fail_reason: 'no_answer', pay_amount: 999 });
    const inv = await insert('invoices', { number: 'INV-9002', email: 'a@x.ca', status: 'paid', total: 500 });
    await insert('invoice_refunds', { invoice_id: inv.id, amount: 100, kind: 'amount', created_at: at('10:00', '2026-11-25').toISOString() });
    const [m] = await send('friday_wrong', { now });
    assert(m.subject.includes('$140.00') && m.body.includes('INV-9002') && !m.body.includes('could not check'), `${m.subject} | ${m.body}`);
    equal((await send('friday_wrong', { now })).length, 0);
  } finally { done(); }
});
