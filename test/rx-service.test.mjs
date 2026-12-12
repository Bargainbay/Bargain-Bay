// Visits, the repair desk and the new-money actions. What matters: nothing about
// an order without the order number and its phone, no price or booking promised,
// and each customer text goes once.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { visitRequest } from '../lib/receptionist-extra.js';
import { ACTIONS, cronTick, reportSections, repeatFaults, buildBrief, goneFor, faultOf } from '../lib/rx-service.js';
import { ensureJobSchema, openTicket } from '../lib/jobs.js';

const NOON = new Date('2026-12-11T17:00:00Z');          // 12:00 Toronto
const ME = '+14165550142';
const act = (name, input, opts = { now: NOON }) => ACTIONS[name].handler(input, opts);

async function outbound(fn) {
  const env = { ALLOW_REAL_OUTBOUND: 'yes-i-mean-it', TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+12893120063', RECEPTIONIST_SALES_SMS: '+14165550101', RECEPTIONIST_DELIVERY_SMS: '+14165550199', RESEND_API_KEY: 're_test' };
  const saved = {}; for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }
  const real = globalThis.fetch; const texts = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('twilio')) { const p = new URLSearchParams(init.body); texts.push({ to: p.get('To'), body: p.get('Body') }); return { ok: true, status: 201, json: async () => ({ sid: 'SM1' }) }; }
    return { ok: true, status: 200, text: async () => '{"id":"x"}', json: async () => ({ id: 'x' }) };
  };
  try { return await fn(texts); } finally {
    globalThis.fetch = real;
    for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

async function seed() {
  await query(`INSERT INTO products (sku, make, model, category, title, price, uid, active) VALUES
    ('SS-100-001','LG','LRFCS25D3S','Refrigerator','LG fridge',900,'SER-AAA',true),
    ('SS-100-002','LG','LRFCS25D3S','Refrigerator','LG fridge',900,'SER-BBB',true),
    ('SS-100-003','LG','LRFCS25D3S','Refrigerator','LG fridge',900,'SER-CCC',true),
    ('SS-100-004','Whirlpool','WFE505','Range','Range',500,'SER-DDD',true)`);
  const order = async (number, sku, phone) => {
    const { rows } = await query(`INSERT INTO orders (order_number, email, name, phone, status, delivery_method) VALUES ($1,'a@b.ca','Priya',$2,'delivered','delivery') RETURNING id`, [number, phone]);
    await query(`INSERT INTO order_items (order_id, sku, title, price, kind) VALUES ($1,$2,'LG fridge',900,'unit')`, [rows[0].id, sku]);
    return rows[0].id;
  };
  return { one: await order('BB-1001', 'SS-100-001', ME), two: await order('BB-1002', 'SS-100-002', '+14165550111') };
}
const titles = async () => (await query('SELECT title FROM customer_tasks ORDER BY id')).rows.map((r) => r.title);
const posts = async () => JSON.stringify((await query('SELECT * FROM team_messages ORDER BY id')).rows);

suite('receptionist - visits, repair desk, new money');

test('nothing about an order without its number and its phone', async () => {
  const { done } = await withTestDb();
  try {
    await seed();
    await outbound(async (texts) => {
      for (const [name, input] of [['unit_record', {}], ['service_followup', { topic: 'approve', agreed: true }], ['service_followup', { topic: 'second_visit' }], ['opportunity', { topic: 'addon', note: 'haul away' }]]) {
        const r = await act(name, { ...input, order_number: 'BB-1001', phone: '+14165550000' });
        equal(r.ok, false); equal(r.verified, false);
      }
      equal(texts.length, 0);
      const r = await act('unit_record', { order_number: '1001', caller_phone: ME });
      assert(r.ok && r.units[0].serial === 'SER-AAA' && /LRFCS25D3S/.test(r.say), 'record found');
      assert(!/SER-AAA/.test(r.say), 'serial not read out');
    });
  } finally { done(); }
});

test('a visitor gets directions once, is warned when the unit sells, and no-shows only on staff say-so', async () => {
  const { done } = await withTestDb();
  try {
    await seed();
    await outbound(async (texts) => {
      await visitRequest({ name: 'Sam', date: '2026-12-11', time: '13:00', interest: 'range SS-100-004', caller_phone: ME }, { now: NOON });
      texts.length = 0;
      await cronTick({ now: NOON }); await cronTick({ now: NOON });
      equal(texts.filter((t) => t.to === ME && /see you at 13:00/.test(t.body)).length, 1);
      equal(texts.filter((t) => /no longer available/.test(t.body)).length, 0);
      await query(`UPDATE products SET active = false WHERE sku = 'SS-100-004'`);
      await cronTick({ now: NOON }); await cronTick({ now: NOON });
      equal(texts.filter((t) => t.to === ME && /no longer available/.test(t.body)).length, 1);
      equal((await act('visit_update', { topic: 'unit', sku: 'SS-100-004', caller_phone: ME })).available, false);
      equal((await goneFor('SS-100-001', ME)).gone, false, 'their own purchase is not "sold to someone else"');
      texts.length = 0;
      await query(`UPDATE customer_tasks SET done_at = $1, outcome = 'no show' WHERE title LIKE 'Showroom%'`, [NOON.toISOString()]);
      await cronTick({ now: NOON }); await cronTick({ now: NOON });
      equal(texts.filter((t) => /sorry we missed you/.test(t.body)).length, 1);
    });
  } finally { done(); }
});

test('outside: the team hears once; feedback is kept for the report', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async (texts) => {
      assert((await act('visit_update', { topic: 'outside', name: 'Sam', caller_phone: ME })).ok, 'told');
      await act('visit_update', { topic: 'outside', name: 'Sam', caller_phone: ME });
      equal(texts.filter((t) => t.to === '+14165550101').length, 1);
      assert(/OUTSIDE/.test(await posts()), 'posted');
      await act('visit_update', { topic: 'feedback', reason: 'too wide for the space', caller_phone: ME });
      assert(/too wide/.test(JSON.stringify(await reportSections({ now: new Date() }))), 'in report');
    });
  } finally { done(); }
});

test('repair approval needs a clear yes and quotes only our figure; a second visit is not promised a day', async () => {
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    const o = await seed();
    await openTicket({ customerName: 'Priya', phone: ME, appliance: 'LG fridge', issue: 'not cooling', address: '1 A St', orderId: o.one });
    await outbound(async (texts) => {
      const ask = await act('service_followup', { topic: 'approve', order_number: 'BB-1001', caller_phone: ME, note: '$5 please' });
      assert(ask.ask_consent && !/\$/.test(ask.ask_consent), 'asks, no invented figure'); equal(texts.length, 0);
      const ok = await act('service_followup', { topic: 'approve', agreed: true, order_number: 'BB-1001', caller_phone: ME });
      assert(ok.ok, 'recorded');
      await act('service_followup', { topic: 'approve', agreed: true, order_number: 'BB-1001', caller_phone: ME });
      equal(texts.filter((t) => t.to === ME).length, 1);
      const v = await act('service_followup', { topic: 'second_visit', order_number: 'BB-1001', caller_phone: ME, note: 'Friday morning' });
      equal(v.booked, false);
      await act('service_followup', { topic: 'second_visit', order_number: 'BB-1001', caller_phone: ME, note: 'Friday morning' });
      const jobs = (await query(`SELECT job_date FROM jobs WHERE type='service_call'`)).rows;
      equal(jobs.length, 1); equal(jobs[0].job_date, null);
      const brief = (await buildBrief(1)).join('\n');
      assert(/not cooling/.test(brief) && /SER-AAA/.test(brief), 'brief has symptom and serial');
    });
  } finally { done(); }
});

test('after a fix the customer is asked once; a client job is left alone', async () => {
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    const at = new Date(NOON.getTime() - 3 * 86400000).toISOString();
    await query(`INSERT INTO clients (id, name) VALUES (7, 'CDA')`);
    for (const [client, phone] of [[null, ME], [7, '+14165550177']]) {
      await query(`INSERT INTO jobs (type, status, outcome, client_id, phone, address, completed_at) VALUES ('service_call','done','fixed',$1,$2,'x',$3)`, [client, phone, at]);
    }
    await outbound(async (texts) => {
      await cronTick({ now: NOON }); await cronTick({ now: NOON });
      equal(texts.map((t) => t.to), [ME]);
    });
  } finally { done(); }
});

test('the same fault twice on a model flags the stock still on the floor', async () => {
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    const o = await seed();
    equal(faultOf('the fridge is not cooling'), 'not cooling');
    await openTicket({ issue: 'not cooling', orderId: o.one });
    equal((await repeatFaults({ now: new Date() })).length, 0);
    await openTicket({ issue: 'fridge is not cold', orderId: o.two });
    const [f] = await repeatFaults({ now: new Date() });
    equal(f.count, 2); assert(f.onFloor.includes('SS-100-003'), 'floor stock named');
  } finally { done(); }
});

test('timing needs real history, parts need an exact number, leads are never priced or booked', async () => {
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    equal((await act('service_info', { topic: 'timing', interest: 'fridge' })).ok, false);
    await query(`INSERT INTO service_tickets (appliance, status, opened_at, closed_at) SELECT 'fridge','resolved', now() - interval '4 days', now() FROM generate_series(1,5)`);
    equal((await act('service_info', { topic: 'timing', interest: 'fridge' })).days, 4);
    await outbound(async (texts) => {
      const care = await act('service_info', { topic: 'care', interest: 'dryer', phone: '+14165550999', caller_phone: ME, agreed: true });
      assert(care.texted && texts[0].to === ME, 'to the calling line');
      const part = await act('parts_check', { interest: 'W10295370A', caller_phone: ME });
      equal(part.in_stock, false);
      texts.length = 0;
      const trade = await act('opportunity', { topic: 'trade_in', note: 'old Kenmore fridge', caller_phone: ME });
      assert(trade.ok && !/\$/.test(trade.say), 'no value quoted'); equal(texts.length, 1);
      const move = await act('opportunity', { topic: 'moving', name: 'Lee Wong', email: 'lee@x.ca', address: '1 A St', to_address: '2 B St', size: '1 bedroom', note: 'move a sofa', caller_phone: ME });
      assert(move.ok && /^BK-/.test(move.reference), 'in the booking queue');
      assert((await act('opportunity', { topic: 'landlord', note: '12 units', caller_phone: ME })).ok, 'lead');
      equal((await act('opportunity', { topic: 'affiliate', caller_phone: ME })).ok, false);
      assert((await act('opportunity', { topic: 'affiliate', agreed: true, caller_phone: ME })).ok, 'link sent');
      const dmg = await act('service_followup', { topic: 'damage', message: 'food spoiled', name: 'Sam', caller_phone: ME });
      assert(dmg.approval_needed, 'a person decides');
    });
    const add = await act('addons_for', { interest: 'dishwasher' });
    assert(add.ok && add.addons.some((a) => /Dishwasher installation/.test(a)), 'addons');
    assert((await titles()).some((t) => /Trade-in offer/.test(t)), 'task made');
  } finally { done(); }
});
