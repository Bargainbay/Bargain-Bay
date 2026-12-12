// Office slice: one case per problem, client messages only when switched on and only once,
// the dispatcher's day, the 2pm text on a miss only, and the switches.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { ensureJobSchema, createJob, assignJob } from '../lib/jobs.js';
import { setSwitch } from '../lib/flow-switches.js';
import { torontoToday } from '../lib/constants.js';
import { addDays, torontoHour } from '../lib/manager-auto-rules.js';
import { SW, io, saveConfig } from '../lib/flow-office-common.js';
import { openFlowCase, importCases, caseTick, listCases, decide, closeCase, resolveCase, bookVisit, updateCase } from '../lib/flow-office-cases.js';
import { stopsOn, dayView, lockTick, changesFor, moveStops, closeout, closeDay, dispatchTick } from '../lib/flow-office-dispatch.js';
import { numbersTick, numbers, toldClient } from '../lib/flow-office-numbers.js';
import { ACTIONS, cronTick, reportSections } from '../lib/flow-office.js';
import { allSwitches, stopAllCustomer } from '../lib/flow-office-switches.js';

suite('lib/flow-office');

const today = torontoToday();
const at = (h, day = today) => [4, 5].map((o) => new Date(Date.parse(`${day}T00:00:00Z`) + (h + o) * 3600000)).find((d) => torontoHour(d) === h);
const boss = { email: 'boss@x.ca', name: 'Boss', admin: true };
const rep = { email: 'rep@x.ca', name: 'Rep', admin: false };

async function setup() {
  const db = await withTestDb();
  await ensureJobSchema();
  const sent = [];
  io.sms = async (m) => { sent.push(m); return { ok: true }; };
  io.email = async (m) => { sent.push(m); return { ok: true }; };
  io.staff = async (m) => { sent.push({ to: m.to.phoneKey, body: m.body }); return { ok: true }; };
  io.owner = '+14165550999';
  await db.client.query(`INSERT INTO users (email, name, phone, password_hash, is_driver) VALUES ('d@x.ca','Dee','416-555-0111','x',true)`);
  const { rows: [d] } = await db.client.query(`SELECT id FROM users WHERE email='d@x.ca'`);
  return { ...db, sent, driver: d.id, done: async () => { io.sms = io.email = io.staff = io.owner = null; await db.done(); } };
}

test('one case per problem; customer texts only when switched on, once, never for older cases', async () => {
  const t = await setup();
  try {
    const now = at(11);
    const a = await openFlowCase({ kind: 'warranty', detail: 'This is ridiculous, the fridge is broken again, I am furious', phone: '905-555-0133', name: 'Pat Client', ownerEmail: 'rep@x.ca' }, { now: at(10) });
    const b = await openFlowCase({ kind: 'warranty', detail: 'Fridge still warm', phone: '9055550133' }, { now });
    equal(b.id, a.id);
    assert((await listCases({ now }))[0].angry, 'angry');
    await caseTick({ now });
    equal(t.sent.filter((m) => m.to === '+19055550133').length, 0, 'customer switches are off');
    await setSwitch(SW.angryAck.key, true, { now: at(10, addDays(today, -1)) });
    await setSwitch(SW.ownerTold.key, true, { now: at(23) });   // switched on after the case
    await caseTick({ now });
    await caseTick({ now });
    const client = t.sent.filter((m) => m.to === '+19055550133');
    equal(client.length, 1);
    assert(client[0].body.includes("we're sorry"), client[0].body);
    const told = await toldClient('905 555 0133');
    equal(told.messages[0].body, client[0].body);
  } finally { await t.done(); }
});

test('overdue is chased; decisions are owner only and relayed once; closing needs the client’s yes', async () => {
  const t = await setup();
  try {
    const now = at(11);
    await setSwitch(SW.decision.key, true, { now: at(9, addDays(today, -1)) });
    const { id } = await openFlowCase({ kind: 'refund', detail: 'Wants money back', phone: '905-555-0144', decisionAsk: 'Refund the delivery fee?', ownerEmail: 'rep@x.ca', nextDate: addDays(today, -1) }, { now });
    await caseTick({ now });
    assert(t.sent.some((m) => /overdue/i.test(m.subject || '')), 'office told of overdue');
    let refused = false;
    try { await decide({ id, answer: 'yes' }, rep, { now }); } catch { refused = true; }
    assert(refused, 'rep cannot decide');
    equal((await decide({ id, answer: 'yes' }, boss, { now })).client, 'sent');
    await caseTick({ now });
    equal(t.sent.filter((m) => m.to === '+19055550144').length, 1);
    await resolveCase({ id }, rep, { now });
    refused = false;
    try { await closeCase({ id }, rep, { now }); } catch { refused = true; }
    assert(refused, 'no close without a yes');
    equal((await closeCase({ id, answer: 'yes' }, rep, { now })).status, 'closed');
    equal((await listCases({ now })).length, 0);
  } finally { await t.done(); }
});

test('ratings and service tickets open cases once; a visit needs basic checks', async () => {
  const t = await setup();
  try {
    const now = at(11);
    const { rows: [o] } = await t.client.query(`INSERT INTO orders (order_number, email, name, phone, address, total, status) VALUES ('BB-5001','p@x.ca','Pat','905-555-0155','5 King St, Oshawa',500,'delivered') RETURNING id`);
    const { ensureRatingsSchema } = await import('../lib/ratings.js');
    await ensureRatingsSchema();
    await t.client.query(`INSERT INTO order_ratings (order_id, order_number, rating, comment) VALUES ($1,'BB-5001',1,'dented')`, [o.id]);
    equal(await importCases({ now: new Date() }), 1);
    equal(await importCases({ now: new Date() }), 0);
    const { id } = await openFlowCase({ kind: 'service', detail: 'Washer leaking', phone: '905-555-0166', nextDate: today }, { now });
    await t.client.query(`UPDATE flow_cases SET address = '9 Elm St, Ajax' WHERE id = $1`, [id]);
    let refused = false;
    try { await bookVisit({ id, date: addDays(today, 2) }, rep, { now }); } catch { refused = true; }
    assert(refused, 'checks first');
    assert((await bookVisit({ id, date: addDays(today, 2), skipReason: 'urgent' }, rep, { now })).jobNumber, 'booked');
    await updateCase({ id, ownerEmail: 'rep@x.ca', nextDate: addDays(today, 3) }, rep, { now });
  } finally { await t.done(); }
});

test('not ready, the 6pm lock, a move that texts the client, and close-out', async () => {
  const t = await setup();
  try {
    const tomorrow = addDays(today, 1);
    const good = await createJob({ customerName: 'Ann Lee', phone: '905-555-0177', address: '1 Main St', city: 'Ajax', jobDate: tomorrow, windowStart: '09:00', windowEnd: '12:00', items: ['Fridge'], createdBy: boss });
    const bad = await createJob({ customerName: 'No Phone', address: '2 Main St', city: 'Oshawa', jobDate: tomorrow, createdBy: boss });
    await assignJob(good.id, { driverId: t.driver }, boss);
    await saveConfig({ farDays: { oshawa: 'Xxx' } });
    let view = await dayView(tomorrow, { now: at(12) });
    equal(view.notReady.length, 1);
    equal(view.notReady[0].id, bad.id);
    assert(view.notReady[0].missing.includes('no phone') && view.notReady[0].missing.includes('no driver'), view.notReady[0].missing.join());

    await lockTick({ now: at(18) });
    equal((await changesFor(tomorrow)).length, 0);
    await t.client.query(`UPDATE jobs SET window_start = '13:00', window_end = '16:00' WHERE id = $1`, [good.id]);
    await lockTick({ now: at(19) });
    await lockTick({ now: at(19) });
    equal((await changesFor(tomorrow)).length, 1);

    await setSwitch(SW.rebook.key, true, { now: at(9, addDays(today, -1)) });
    const r = await moveStops({ jobId: good.id, fromDay: tomorrow, toDay: addDays(today, 3) }, rep, { now: at(12) });
    equal(r.results[0].client, 'sent');
    equal((await stopsOn(addDays(today, 3))).length, 1);

    const late = await createJob({ customerName: 'Open One', phone: '905-555-0188', address: '3 Main St', jobDate: today, windowStart: '09:00', windowEnd: '10:00', createdBy: boss });
    await assignJob(late.id, { driverId: t.driver }, boss);
    const c = await closeout({ now: at(19) });
    equal(c.five.length, 5);
    assert(!c.items.find((i) => i.key === 'open').ok, 'open stop listed');
    let refused = false;
    try { await closeDay({}, rep, { now: at(19) }); } catch { refused = true; }
    assert(refused, 'cannot close with misses');
    await closeDay({ reason: 'customer not home' }, rep, { now: at(19) });

    const before = t.sent.length;
    await setSwitch(SW.runSheet.key, true);
    await dispatchTick({ now: at(8) });
    await dispatchTick({ now: at(8) });
    equal(t.sent.slice(before).filter((m) => m.to === '+14165550111').length, 1);
  } finally { await t.done(); }
});

test('2pm text only on a miss; numbers, standards and warnings; actions and cron run clean', async () => {
  const t = await setup();
  try {
    equal((await numbersTick({ now: at(14) })).twoPm, 'no');
    equal(t.sent.length, 0);
    await t.client.query(`INSERT INTO leads (contact_name, phone, owner_email, created_at) VALUES ('Lee','905-555-0199','rep@x.ca', $1)`, [at(9).toISOString()]);
    equal((await numbersTick({ now: at(14) })).twoPm, 'sent');
    equal((await numbersTick({ now: at(14) })).twoPm, 'already');
    equal(t.sent.filter((m) => m.to === '+14165550999').length, 1);

    // Two weeks running of uncontacted leads is a warning for the owner.
    let monday = today;
    while (new Date(`${monday}T12:00:00Z`).getUTCDay() !== 1) monday = addDays(monday, 1);
    for (const back of [4, 11]) await t.client.query(`INSERT INTO leads (contact_name, phone, owner_email, created_at) VALUES ('Old','905-555-01${back}','slow@x.ca', $1)`, [at(10, addDays(monday, -back)).toISOString()]);
    const w = await numbersTick({ now: at(9, monday) });
    assert(w.warnings >= 1, 'warned');
    const n = await numbers({ now: at(12, monday) });
    assert(n.warnings.length >= 1 && n.standards.length === 4, 'numbers');
    await ACTIONS.office_warning.handler({ id: n.warnings[0].id, decision: 'dismiss' }, boss);
    await ACTIONS.office_trial.handler({ name: 'Call in 15', metric: 'leads_missed' }, boss);
    await ACTIONS.office_config.handler({ farDays: 'Oshawa: tue', duty: { Mon: 'rep@x.ca' } }, boss);
    await ACTIONS.office_day.handler({}, rep);
    assert((await ACTIONS.office_standards.handler({}, rep)).standards.length === 2, 'crew standards');
    let refused = false;
    try { await ACTIONS.office_numbers.handler({}, rep); } catch { refused = true; }
    assert(refused, 'numbers are owner only');
    const tick = await cronTick({ now: at(14) });
    assert(Object.values(tick).every((v) => !v?.error), JSON.stringify(tick));
    assert(Array.isArray(await reportSections({ now: at(14), days: 7 })), 'report');
  } finally { await t.done(); }
});

test('every switch is listed and the kill switch stops customer messages', async () => {
  const t = await setup();
  try {
    await setSwitch(SW.twoDay.key, true);
    const { switches } = await allSwitches();
    assert(switches.some((s) => s.key === SW.twoDay.key && s.on), 'listed and on');
    assert(switches.some((s) => s.key.startsWith('manager:')), 'manager jobs listed');
    let refused = false;
    try { await stopAllCustomer(rep); } catch { refused = true; }
    assert(refused, 'owner only');
    assert((await stopAllCustomer(boss)).stopped >= 1, 'stopped');
    assert(!(await allSwitches()).switches.some((s) => s.audience === 'customer' && s.on), 'all off');
  } finally { await t.done(); }
});
