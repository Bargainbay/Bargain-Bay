// The call queue: assignment, the 10-minute clock, passing, the owner text, retries, taps and speed.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { setSetting } from '../lib/settings.js';
import { setSwitch } from '../lib/flow-switches.js';
import { runClock, cronTick, saveConfig, repStats, nextTry, __setFlowLeadDeps, ACTIONS, clockoutBlockers, onNewLead } from '../lib/flow-leads.js';

const JOHN = 'john@example.com';
const ALVIN = 'alvin@example.com';
// 17:00Z on 10 Dec 2026 is noon in Toronto.
const NOON = new Date('2026-12-10T17:00:00Z');
const at = (min) => new Date(NOON.getTime() + min * 60_000);
const john = { email: JOHN, name: 'John', admin: false };
const alvin = { email: ALVIN, name: 'Alvin', admin: false };

async function setup({ clocked = [JOHN, ALVIN] } = {}) {
  const db = await withTestDb();
  const sent = { staff: [], owner: [], sms: [], team: [] };
  let now = NOON;
  __setFlowLeadDeps({
    now: () => now,
    staffText: async (rep, body) => { sent.staff.push([rep, body]); return { ok: true }; },
    ownerText: async (body) => { sent.owner.push(body); return { ok: true }; },
    sms: async (to, body) => { sent.sms.push([to, body]); return { ok: true }; },
    team: async (p) => { sent.team.push(p); return { ok: true }; }
  });
  for (const [email, name] of [[JOHN, 'John'], [ALVIN, 'Alvin']]) {
    const { rows } = await db.client.query(`INSERT INTO employees (email, name) VALUES ($1,$2) RETURNING id`, [email, name]);
    if (clocked.includes(email)) await db.client.query(`INSERT INTO staff_shifts (employee_id, started_at) VALUES ($1,$2)`, [rows[0].id, at(-120).toISOString()]);
  }
  await saveConfig({ reps: [JOHN, ALVIN] });
  const lead = async (name, phone, { minutesAgo = 1, source = 'website', value = null } = {}) =>
    (await db.client.query(
      `INSERT INTO leads (side, contact_name, phone, phone_key, source, est_value, created_at)
       VALUES ('bb',$1,$2,$3,$4,$5,$6) RETURNING id`, [name, phone, `+1${phone}`, source, value, at(-minutesAgo).toISOString()])).rows[0].id;
  const item = async (ref) => (await db.client.query(`SELECT * FROM flow_lead_items WHERE kind = 'lead' AND ref = $1`, [ref])).rows[0];
  return {
    db, sent, lead, item,
    at: (min) => { now = at(min); return now; },
    set: (d) => { now = d; return now; },
    done: () => { __setFlowLeadDeps(null); db.done(); }
  };
}
const act = (name, body, actor) => ACTIONS[name].handler(body, actor);

suite('flow-leads: the callback clock');

test('a new lead goes to a clocked-in rep, passes after 10 minutes, and both missing texts the owner once', async () => {
  const t = await setup();
  try {
    const id = await t.lead('Priya', '4165550101');
    await runClock({ now: t.at(0) });
    let i = await t.item(id);
    equal(i.assigned_to, JOHN, 'first rep');
    assert(t.sent.staff.length === 1 && t.sent.staff[0][0] === JOHN, 'rep is texted');
    await runClock({ now: t.at(9) });
    equal((await t.item(id)).assigned_to, JOHN, 'not before 10 minutes');
    await runClock({ now: t.at(11) });
    i = await t.item(id);
    equal(i.assigned_to, ALVIN, 'passed on');
    equal((await t.db.client.query('SELECT owner_email FROM leads WHERE id = $1', [id])).rows[0].owner_email, ALVIN);
    equal(t.sent.owner.length, 0, 'owner not yet');
    await runClock({ now: t.at(22) });
    equal(t.sent.owner.length, 1, 'both missed');
    await runClock({ now: t.at(40) });
    await runClock({ now: t.at(60) });
    equal(t.sent.owner.length, 1, 'only once');
    equal((await t.item(id)).assigned_to, ALVIN, 'stays with the second rep');
  } finally { t.done(); }
});

test('nobody clocked in: it waits, then the owner hears; a break moves it without counting a miss', async () => {
  const t = await setup({ clocked: [] });
  try {
    const id = await t.lead('Sam', '4165550102');
    await runClock({ now: t.at(0) });
    equal((await t.item(id)).assigned_to, null);
    await runClock({ now: t.at(25) });
    equal(t.sent.owner.length, 1);
  } finally { t.done(); }
  const u = await setup();
  try {
    const id = await u.lead('Sam', '4165550102');
    await runClock({ now: u.at(0) });
    await act('leadsStatus', { status: 'with_customer' }, john);
    const i = await u.item(id);
    equal(i.assigned_to, ALVIN);
    equal(i.misses, 0);
  } finally { u.done(); }
});

test('the clock does not run overnight', async () => {
  const t = await setup();
  try {
    const id = await t.lead('Night', '4165550103', { minutesAgo: 1 });
    await runClock({ now: t.at(0) });
    // Next morning, 10:05 Toronto.
    await runClock({ now: t.set(new Date('2026-12-11T15:05:00Z')) });
    equal((await t.item(id))?.misses, 0, 'no miss for the night');
  } finally { t.done(); }
});

suite('flow-leads: the rep screen');

test('one card at a time, the tap is timed, and the next card waits for a result', async () => {
  const t = await setup({ clocked: [JOHN] });
  try {
    await t.lead('Small', '4165550104', { value: 100 });
    const big = await t.lead('Big', '4165550105', { value: 2000 });
    let s = await act('leadsScreen', {}, john);
    equal(s.card.name, 'Big', 'money first');
    equal(s.waiting, 2);
    assert(s.card.openers.length === 2, 'two opening sentences');
    t.at(4);
    equal((await act('leadsCall', { id: s.card.id }, john)).ok, true);
    const other = (await t.db.client.query(`SELECT id FROM flow_lead_items WHERE name = 'Small'`)).rows[0].id;
    equal((await act('leadsCall', { id: other }, john)).ok, false, 'one call at a time');
    s = await act('leadsScreen', {}, john);
    equal(s.card.name, 'Big', 'same card until it has a result');
    equal((await act('leadsResult', { id: s.card.id, result: 'reached' }, alvin)).ok, false, 'not his lead');
    equal((await act('leadsResult', { id: s.card.id, result: 'reached' }, john)).ok, true);
    s = await act('leadsScreen', {}, john);
    equal(s.card.name, 'Small');
    equal(s.myAverage, 4, 'measured from the tap');
    equal((await t.db.client.query('SELECT stage FROM leads WHERE id = $1', [big])).rows[0].stage, 'conversation');
  } finally { t.done(); }
});

test('no answer retries in 2 hours, then next morning, then closes; client texts go once and only when on', async () => {
  const t = await setup({ clocked: [JOHN] });
  try {
    const id = await t.lead('Lee', '4165550106');
    await setSwitch('flow_leads_no_answer', true, { now: t.at(-5) });
    await setSwitch('flow_leads_closing', true, { now: t.at(-5) });
    await runClock({ now: t.at(0) });
    const itemId = (await t.item(id)).id;
    let r = await act('leadsResult', { id: itemId, result: 'no_answer' }, john);
    equal(r.retryAt, at(120).toISOString(), 'two hours');
    equal(t.sent.sms.length, 1);
    await runClock({ now: t.at(60) });
    equal((await t.item(id)).state, 'retry');
    await runClock({ now: t.at(121) });
    equal((await t.item(id)).state, 'waiting', 'back on the card by itself');
    r = await act('leadsResult', { id: itemId, result: 'no_answer' }, john);
    equal(r.retryAt, '2026-12-11T15:00:00.000Z', 'next morning at 10');
    await t.db.client.query(`UPDATE staff_shifts SET started_at = '2026-12-11T14:55:00Z'`);
    await runClock({ now: t.set(new Date('2026-12-11T15:00:00Z')) });
    r = await act('leadsResult', { id: itemId, result: 'no_answer' }, john);
    equal(r.closed, true);
    const lead = (await t.db.client.query('SELECT stage, lost_reason FROM leads WHERE id = $1', [id])).rows[0];
    equal([lead.stage, lead.lost_reason], ['lost', 'no_response']);
    equal(t.sent.sms.length, 3, 'two try-again texts and one closing text');
  } finally { t.done(); }
});

test('customer texts are off by default', async () => {
  const t = await setup();
  try {
    await t.lead('Quiet', '4165550107');
    await cronTick({ now: t.at(0) });
    const i = (await t.db.client.query('SELECT id FROM flow_lead_items')).rows[0].id;
    await act('leadsResult', { id: i, result: 'no_answer' }, john);
    equal(t.sent.sms.length, 0);
  } finally { t.done(); }
});

test('the first text says who will call and by when, once, never for leads from before the switch', async () => {
  const t = await setup();
  try {
    await setSwitch('flow_leads_ack', true, { now: new Date(NOON.getTime() - 10 * 60_000) });
    await t.lead('Old', '4165550108', { minutesAgo: 60 });
    await t.lead('New', '4165550109', { minutesAgo: 1 });
    await onNewLead();
    await onNewLead();
    equal(t.sent.sms.length, 1);
    assert(/will call you by 12:10p\.?m/.test(t.sent.sms[0][1]), t.sent.sms[0][1]);
    await setSetting('manager_auto', { lead_reply: { on: true } });
    await t.lead('Other', '4165550110', { minutesAgo: 0 });
    await onNewLead();
    equal(t.sent.sms.length, 1, 'never doubles the older first-reply text');
  } finally { t.done(); }
});

test('phone receptionist call-backs join the queue and finishing one closes the task', async () => {
  const t = await setup({ clocked: [ALVIN] });
  try {
    const c = (await t.db.client.query(`INSERT INTO customers (name, phone, phone_key) VALUES ('Mo','4165550111','+14165550111') RETURNING id`)).rows[0].id;
    await t.db.client.query(
      `INSERT INTO customer_tasks (customer_id, title, note, created_by, created_at) VALUES ($1,'HOT Call back (phone lead): french door fridge','Phone: 416','phone receptionist',$2)`,
      [c, at(-2).toISOString()]);
    const s = await act('leadsScreen', {}, alvin);
    equal([s.card.name, s.card.hot], ['Mo', true]);
    equal((await act('leadsResult', { id: s.card.id, result: 'booked' }, alvin)).ok, true);
    assert((await t.db.client.query('SELECT done_at FROM customer_tasks')).rows[0].done_at, 'task done');
    const h = await act('leadsLookup', { phone: '416-555-0111' }, alvin);
    assert(h.history.notes.length > 0, 'history on a call back');
  } finally { t.done(); }
});

test('a call logged in the Sales Hub stops the clock; clocking out with people waiting needs a reason', async () => {
  const t = await setup({ clocked: [JOHN] });
  try {
    const id = await t.lead('Hub', '4165550112');
    await t.lead('Wait', '4165550113');
    await runClock({ now: t.at(0) });
    await t.db.client.query(`INSERT INTO lead_activities (lead_id, kind, outcome, by_email) VALUES ($1,'call','conversation',$2)`, [id, JOHN]);
    await runClock({ now: t.at(3) });
    equal((await t.item(id)).state, 'done');
    equal((await repStats({ now: t.at(3) })).find((s) => s.rep === JOHN).called, 1);
    equal(await clockoutBlockers(JOHN), ['Wait']);
    equal((await act('leadsClockOutReason', { reason: 'store closed early' }, john)).ok, true);
    equal(await clockoutBlockers(JOHN), []);
  } finally { t.done(); }
});

test('admin settings are admin only; a four-hour-old lead reaches the team chat once', async () => {
  const t = await setup({ clocked: [] });
  try {
    equal((await act('leadsConfig', { reps: 'x@y.co' }, john)).ok, false);
    await t.lead('Stale', '4165550114', { minutesAgo: 300 });
    await cronTick({ now: t.at(0) });
    await cronTick({ now: t.at(10) });
    equal(t.sent.team.filter((p) => /4 hours/.test(p.title)).length, 1);
    equal((await nextTry(1, new Date('2026-12-11T00:30:00Z'))).toISOString(), '2026-12-11T15:00:00.000Z', 'evening miss waits for morning');
  } finally { t.done(); }
});
