// Delivery follow-through: asked, answered, told when late, and never twice.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { setSwitch } from '../lib/flow-switches.js';
import { ensureJobSchema } from '../lib/jobs.js';
import {
  SWITCHES, ACTIONS, ensureFlowDeliverySchema, cronTick, flowDeliveryReply, board, stopLog,
  crewReason, clientNotHome, notHomeNext, windowRoom, bookingProblem, reportSections
} from '../lib/flow-delivery.js';

suite('lib/flow-delivery');

const DAY = '2026-12-15';
const at = (hm, day = DAY) => new Date(`${day}T${hm}:00-05:00`);
const leg = async () => 20;

async function setup() {
  const db = await withTestDb();
  await ensureJobSchema();
  await ensureFlowDeliverySchema();
  const q = (sql, p) => db.client.query(sql, p);
  const u = (await q(`INSERT INTO users (email, name, phone, password_hash, is_driver) VALUES ('d@x.ca','Dee','416-555-0111','x',true) RETURNING id`)).rows[0].id;
  const order = async (n) => (await q(
    `INSERT INTO orders (order_number, email, name, status, subtotal, hst, total) VALUES ($1,'p@x.ca','Pat','confirmed',100,13,113) RETURNING id`, [n])).rows[0].id;
  const job = async (n, fields = {}) => {
    const f = { phone: '905-555-0133', day: DAY, start: '09:00', end: '10:00', order: true, seq: 1, status: 'scheduled', ...fields };
    const oid = f.order ? await order(`BB-${n}`) : null;
    return (await q(
      `INSERT INTO jobs (job_number, type, status, customer_name, phone, address, city, driver_id, job_date, window_start, window_end, order_id, seq)
       VALUES ($1,'delivery',$2,$3,$4,$5,'Ajax',$6,$7,$8,$9,$10,$11) RETURNING id`,
      [`RS-${n}`, f.status, `Client ${n}`, f.phone, `${n} Main St`, u, f.day, f.start, f.end, oid, f.seq])).rows[0].id;
  };
  const sent = [];
  const mails = [];
  const io = { send: async (m) => { sent.push(m); return { ok: true }; }, mail: async (m) => { mails.push(m); return { ok: true }; }, leg };
  return { ...db, q, job, sent, mails, io, userId: u };
}
const on = async (...keys) => { for (const k of keys) await setSwitch(k, true, { now: at('07:00', '2026-12-01') }); };
const clients = (sent) => sent.filter((m) => m.to === '+19055550133' || m.to === '+19055550144');

test('customer texts are off by default; switches are a list', async () => {
  const t = await setup();
  try {
    assert(Array.isArray(SWITCHES) && SWITCHES.filter((s) => s.audience === 'customer').every((s) => !s.defaultOn), 'off');
    await t.job(1, { day: '2026-12-16' });
    await cronTick({ now: at('13:00'), ...t.io });
    equal(clients(t.sent).length, 0);
    for (const a of Object.values(ACTIONS)) assert(['staff', 'admin', 'driver'].includes(a.who) && typeof a.handler === 'function', 'action shape');
  } finally { await t.done(); }
});

test('day before: asked once, client companies left alone, 1 confirms, 2 asks for a change', async () => {
  const t = await setup();
  try {
    await on('delivery_confirm');
    const id = await t.job(1, { day: '2026-12-16' });
    const other = await t.job(2, { day: '2026-12-16', phone: '905-555-0144' });
    await t.job(3, { day: '2026-12-16', phone: '905-555-0155', order: false });
    await cronTick({ now: at('13:00'), ...t.io });
    await cronTick({ now: at('13:10'), ...t.io });
    equal(clients(t.sent).length, 2);
    assert(t.sent[0].body.includes('Reply 1 to confirm or 2 to change'), 'asks');

    equal(await flowDeliveryReply('+19055550999', '1', { now: at('14:00'), mail: t.io.mail }), null);
    equal(await flowDeliveryReply('+19055550133', 'STOP', { now: at('14:00') }), null);
    const yes = await flowDeliveryReply('+19055550133', '1 gate code 44', { now: at('14:00'), mail: t.io.mail });
    assert(yes.includes('confirmed'), yes);
    const no = await flowDeliveryReply('+19055550144', '2', { now: at('14:00'), mail: t.io.mail });
    assert(no.includes('office'), no);
    const note = (await t.q('SELECT notes FROM jobs WHERE id = $1', [id])).rows[0].notes;
    assert(note.startsWith('CLIENT SAYS: gate code 44'), note);

    const b = await board({ date: '2026-12-16' }, { now: at('19:05'), leg });
    equal(b.stops.find((s) => s.id === id).confirm, 'confirmed');
    equal(b.stops.find((s) => s.id === other).confirm, 'wants a change');
    t.mails.length = 0;
    await cronTick({ now: at('19:05'), ...t.io });
    await cronTick({ now: at('19:15'), ...t.io });
    const lists = t.mails.filter((m) => m.subject.includes('need a call'));
    equal(lists.length, 1);
    assert(lists[0].html.includes('RS-2') && lists[0].html.includes('RS-3') && !lists[0].html.includes('RS-1'), lists[0].html);
    const log = await stopLog({ jobId: id });
    equal(log.items.map((i) => i.who), ['We texted', 'Client wrote']);
  } finally { await t.done(); }
});

test("a bounced confirmation is flagged as a wrong number; a skipped one uses nothing up", async () => {
  const t = await setup();
  try {
    await on('delivery_confirm');
    const id = await t.job(1, { day: '2026-12-16' });
    await cronTick({ now: at('13:00'), ...t.io, send: async () => ({ ok: false, skipped: true }) });
    equal((await t.q('SELECT count(*)::int AS n FROM flow_delivery_msgs')).rows[0].n, 0);
    equal((await t.q('SELECT count(*)::int AS n FROM manager_auto_sends')).rows[0].n, 0);
    await cronTick({ now: at('13:10'), ...t.io, send: async () => ({ ok: false, error: 'invalid' }) });
    equal((await board({ date: '2026-12-16' }, { now: at('13:20'), leg })).stops.find((s) => s.id === id).confirm, 'bad number');
  } finally { await t.done(); }
});

test("you're next, late twice at most, and one office alert", async () => {
  const t = await setup();
  try {
    await on('delivery_next', 'delivery_late', 'delivery_where');
    const first = await t.job(1, { seq: 1, phone: '905-555-0144' });
    await t.job(2, { seq: 2 });
    await t.q(`UPDATE jobs SET status = 'done', time_in = $2, time_out = $3 WHERE id = $1`, [first, at('09:10'), at('09:40')]);
    await cronTick({ now: at('09:45'), ...t.io });
    equal(clients(t.sent).map((m) => m.body.includes("you're next")), [true]);
    // 10:30 and still not there: 10:30 + 20 min drive is well past the 10:00 window.
    await cronTick({ now: at('10:30'), ...t.io });
    equal(clients(t.sent).length, 2);
    assert(t.sent.some((m) => m.body.includes('running behind')), 'late');
    await cronTick({ now: at('10:40'), ...t.io });
    equal(clients(t.sent).length, 2);
    await cronTick({ now: at('11:20'), ...t.io });
    await cronTick({ now: at('12:20'), ...t.io });
    equal(clients(t.sent).length, 3);
    equal(t.mails.filter((m) => m.subject.includes('Promise at risk')).length, 1);
    const where = await flowDeliveryReply('+19055550133', 'where is my delivery?', { now: at('12:30'), mail: t.io.mail, leg });
    assert(where.includes('0 stops before yours'), where);
  } finally { await t.done(); }
});

test('crew buttons: only your own stop, the next client told once, not home counts down', async () => {
  const t = await setup();
  try {
    await on('delivery_reason', 'delivery_not_home');
    const a = await t.job(1, { seq: 1, phone: '905-555-0144', status: 'on_the_way' });
    await t.job(2, { seq: 2 });
    const me = { email: 'd@x.ca', name: 'Dee' };
    let refused = false;
    try { await crewReason({ jobId: a, reason: 'traffic' }, { email: 'else@x.ca' }, { now: at('09:00'), ...t.io }); } catch { refused = true; }
    assert(refused, 'not your stop');
    await crewReason({ jobId: a, reason: 'truck' }, me, { now: at('09:00'), ...t.io });
    await crewReason({ jobId: a, reason: 'truck' }, me, { now: at('09:01'), ...t.io });
    equal(clients(t.sent).length, 2);
    equal((await clientNotHome({ jobId: a }, me, { now: at('09:05'), ...t.io })).texted, true);
    equal((await notHomeNext({ jobId: a }, me, { now: at('09:06'), leg })).next, 'wait');
    equal((await notHomeNext({ jobId: a }, me, { now: at('09:16'), leg })).next, 'leave');
  } finally { await t.done(); }
});

test('missed stop offers times and takes the pick; thank-you, apology and score', async () => {
  const t = await setup();
  try {
    await on('delivery_rebook', 'delivery_thanks');
    await t.q(`CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb, updated_at timestamptz DEFAULT now())`);
    await t.q(`INSERT INTO settings (key, value) VALUES ('google_review_url', '"https://g.page/r/x"'::jsonb)`);
    const missed = await t.job(1, { seq: 1 });
    const late = await t.job(2, { seq: 2, phone: '905-555-0144' });
    await t.q(`UPDATE jobs SET status = 'failed', fail_reason = 'no_answer', time_out = $2 WHERE id = $1`, [missed, at('09:30')]);
    await t.q(`UPDATE jobs SET status = 'done', time_in = $2, time_out = $3 WHERE id = $1`, [late, at('10:45'), at('11:00')]);
    await cronTick({ now: at('12:05'), ...t.io });
    await cronTick({ now: at('12:15'), ...t.io });
    equal(clients(t.sent).length, 2);
    assert(t.sent.some((m) => m.body.includes('Reply A for')) && t.sent.some((m) => m.body.includes('g.page')), 'both');
    const picked = await flowDeliveryReply('+19055550133', 'B', { now: at('12:30'), mail: t.io.mail });
    assert(picked.includes('office will confirm'), picked);
    const b = await board({}, { now: at('12:40'), leg });
    equal(b.apologies.length, 1);
    assert(b.apologies[0].text.includes('45 minutes'), b.apologies[0].text);
    const [score, why] = await reportSections({ now: at('20:00'), days: 7 });
    assert(score.lines[0].includes('on time 0 of 1'), score.lines[0]);
    assert(why.lines[0].startsWith('No reason tapped'), why.lines[0]);
  } finally { await t.done(); }
});

test('room to promise: a full window closes, and no phone blocks booking', async () => {
  const t = await setup();
  try {
    for (let i = 1; i <= 5; i++) await t.job(i, { start: '08:00', end: '12:00', day: '2026-12-16' });
    const room = await windowRoom('2026-12-16', { now: at('09:00') });
    equal(room.windows.find((w) => w.key === 'am').room, 0);
    assert((await bookingProblem({ date: '2026-12-16', windowStart: '09:00', phone: '905-555-0133' })).includes('full'), 'full');
    assert((await bookingProblem({ date: '2026-12-16', phone: '' })).includes('phone'), 'phone');
  } finally { await t.done(); }
});

test('5pm: the crew gets tomorrow once', async () => {
  const t = await setup();
  try {
    await t.job(1, { day: '2026-12-16' });
    await cronTick({ now: at('17:05'), ...t.io });
    await cronTick({ now: at('17:15'), ...t.io });
    const crew = t.sent.filter((m) => m.to === '+14165550111');
    equal(crew.length, 1);
    assert(crew[0].body.startsWith('Tomorrow'), crew[0].body);
  } finally { await t.done(); }
});
