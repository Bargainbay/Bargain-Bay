// The Manager's automatic jobs: off by default, never twice, quiet when nothing is wrong.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { ensureJobSchema } from '../lib/jobs.js';
import { runAutoJob, runManagerAuto, setAutoJob, autoState } from '../lib/manager-auto.js';
import { phoneLineProblems } from '../lib/manager-auto-plans.js';
import { reminderStage, inHours, soundsAngry, JOBS, JOB_KEYS } from '../lib/manager-auto-rules.js';
import { runToolH, readBackH } from '../lib/manager-tools-h.js';

suite('manager automatic jobs');

// Monday 2026-11-23. Toronto is UTC-5.
const at = (hhmm, day = '2026-11-23') => new Date(`${day}T${hhmm}:00-05:00`);
const TODAY = '2026-11-23';
const TOMORROW = '2026-11-24';

function outbox(result = { ok: true }) {
  const sent = [];
  return { sent, io: {
    sms: async (m) => { sent.push({ via: 'sms', ...m }); return result; },
    mail: async (m) => { sent.push({ via: 'email', ...m }); return result; },
    call: async (m) => { sent.push({ via: 'call', ...m }); return result; },
    target: async () => '+14165550100'
  } };
}
const run = (key, now, o, extra = {}) => runAutoJob(key, { now, io: o.io, force: true, ...extra });

async function db() {
  const t = await withTestDb();
  await ensureJobSchema();
  const d = (await t.client.query(`INSERT INTO users (email, name, password_hash, is_driver) VALUES ('d@x.ca','Nick','x',true) RETURNING id`)).rows[0];
  return { ...t, driver: d.id };
}
let n = 7000;
async function order(client, over = {}) {
  n += 1;
  return (await client.query(
    `INSERT INTO orders (order_number, name, email, total, status, delivery_method, address) VALUES ($1,'Ariel Smith','a@x.ca',500,$2,'delivery','1 Main St') RETURNING id`,
    [`BB-${n}`, over.status || 'confirmed'])).rows[0].id;
}
async function job(client, o = {}) {
  n += 1;
  const f = { job_number: `RS-${n}`, type: 'delivery', status: 'scheduled', job_date: TOMORROW, customer_name: 'Ariel Smith', phone: '4165551234', address: '1 Main St', city: 'Whitby', window_start: '12:00', window_end: '14:00', ...o };
  const keys = Object.keys(f);
  return (await client.query(`INSERT INTO jobs (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`, keys.map((k) => f[k]))).rows[0].id;
}
async function invoice(client, { due, paid = 0, status = 'open', email = 'buyer@x.ca', orderId = null }) {
  n += 1;
  const r = (await client.query(`INSERT INTO invoices (number, email, name, status, total, due_date, order_id) VALUES ($1,$2,'Buyer One',$3,1000,$4,$5) RETURNING id`,
    [`INV-${n}`, email, status, due, orderId])).rows[0];
  if (paid) await client.query(`INSERT INTO invoice_payments (invoice_id, amount, method, paid_at) VALUES ($1,$2,'Cash',now())`, [r.id, paid]);
  return { id: r.id, number: `INV-${n}` };
}

test('every customer job is off by default and sends nothing', async () => {
  const { client, driver, done } = await db();
  try {
    await job(client, { order_id: await order(client), driver_id: driver });
    const state = await autoState();
    // part_arrived and listing_gaps are also his to switch on (backlog / duplicate alerts).
    for (const k of JOB_KEYS) equal(state[k].on, JOBS[k].audience !== 'customer' && !['part_arrived', 'listing_gaps', 'risk_big_cart', 'service_missed_call', 'service_listing_blank', 'service_unsold_60', 'promise_nudge', 'overload_check', 'arrival_posts', 'auction_reminder', 'friday_state', 'ah_tomorrow', 'ah_holiday', 'ah_concentration', 'ah_dividend', 'ah_trends', 'fl_fail_risk', 'fl_parts_plan', 'cs_lost_questions', 'line_test', 'evening_changes', 'you_promises', 'you_decisions', 'you_stop_review', 'as_quiet_resellers', 'as_comebacks', 'as_repair_losses', 'rk_access', 'rk_backup_restore', 'clock_reminder', 'morning_top_three', 'payroll_hours_check', 'wb_photo_asks', 'wb_weekly_post', 'driver_call_list'].includes(k) && !/^(gg|gs|gc|gf|gh|hw|hp|hc|hr|ht|fv|h-(flow|stock|road|people|boss))_/.test(k), k);
    const o = outbox();
    for (const k of JOB_KEYS.filter((x) => JOBS[x].audience === 'customer')) equal((await run(k, at('13:00'), o)).skipped, 'switched off', k);
    equal(o.sent.length, 0);
  } finally { done(); }
});

test('window text: dry run lists it, it goes once, never at night, opt-outs and client stops are left alone', async () => {
  const { client, driver, done } = await db();
  try {
    await job(client, { order_id: await order(client), driver_id: driver });
    await job(client, { order_id: null, driver_id: driver, phone: '4165559999' });
    await job(client, { order_id: await order(client), driver_id: driver, phone: '4165557777' });
    await client.query(`INSERT INTO consent_events (identity, channel, event) VALUES ('+14165557777','sms','withdrawn')`);
    const o = outbox();
    const dry = await run('window_text', at('13:00'), o, { dry: true });
    equal(dry.total, 1); equal(o.sent.length, 0);
    assert(dry.wouldSend[0].body.includes('between 12 pm and 2 pm'), dry.wouldSend[0].body);
    await setAutoJob('window_text', true);
    equal((await run('window_text', at('22:00'), o)).skipped, 'outside its hours');
    equal((await run('window_text', at('13:00'), o)).sent, 1);
    equal((await run('window_text', at('13:10'), o)).sent, 0);
    equal(o.sent.length, 1); equal(o.sent[0].to, '+14165551234');
  } finally { done(); }
});

test('a failed customer text is not retried; a skipped one uses nothing up', async () => {
  const { client, driver, done } = await db();
  try {
    await job(client, { order_id: await order(client), driver_id: driver });
    await setAutoJob('window_text', true);
    equal((await run('window_text', at('13:00'), outbox({ ok: false, skipped: true }))).skippedSends, 1);
    equal((await run('window_text', at('13:10'), outbox({ ok: false, error: 'timeout' }))).failed, 1);
    const o = outbox();
    equal((await run('window_text', at('13:20'), o)).sent, 0);
  } finally { done(); }
});

test('outside production nothing is sent', async () => {
  const { done } = await db();
  try {
    await setAutoJob('window_text', true);
    const o = outbox();
    equal((await runAutoJob('window_text', { now: at('13:00'), io: o.io })).skipped, 'not production');
  } finally { done(); }
});

test('running late: needs a sign the driver is elsewhere', async () => {
  const { client, driver, done } = await db();
  try {
    await setAutoJob('late_text', true);
    await job(client, { order_id: await order(client), driver_id: driver, job_date: TODAY });
    const o = outbox();
    equal((await run('late_text', at('14:30'), o)).sent, 0, 'a driver who has not tapped is not proof');
    await job(client, { order_id: await order(client), driver_id: driver, job_date: TODAY, status: 'arrived', phone: '4165550000' });
    equal((await run('late_text', at('13:00'), o)).sent, 0, 'window not over');
    equal((await run('late_text', at('14:30'), o)).sent, 1);
    equal((await run('late_text', at('14:40'), o)).sent, 0);
  } finally { done(); }
});

test('reminder stages', () => {
  equal([2, 3, 6, 7, 13, 14, 17, 18].map(reminderStage), [null, 3, 3, 7, 7, 14, 14, null]);
});

test('payment reminders: the balance, once per stage, nothing from before switch-on, nothing owed on delivery', async () => {
  const { client, driver, done } = await db();
  try {
    await setAutoJob('payment_reminder', true, { now: at('09:00') });
    const a = await invoice(client, { due: '2026-11-20', paid: 400, status: 'partial' });
    await invoice(client, { due: '2026-11-01' });                       // older than 14 days at switch-on
    const waiting = await order(client);
    await invoice(client, { due: '2026-11-20', paid: 100, status: 'partial', orderId: waiting });  // balance due at the door
    const booked = await order(client);
    await job(client, { order_id: booked, driver_id: driver });
    await invoice(client, { due: '2026-11-20', orderId: booked });
    const o = outbox();
    equal((await run('payment_reminder', at('11:00'), o)).sent, 1);
    assert(o.sent[0].subject.includes(a.number) && o.sent[0].subject.includes('$600.00'), o.sent[0].subject);
    equal((await run('payment_reminder', at('11:10'), o)).sent, 0);
    equal((await run('payment_reminder', at('11:00', '2026-11-27'), o)).sent, 1, 'the 7 day one');
    // Even a month later, the pre-switch-on invoice has never gone.
    equal(o.sent.filter((m) => !m.subject.includes(a.number)).length, 0);
  } finally { done(); }
});

test('lead reply: only their own enquiry since switch-on; hands to the rep; still counts as not called', async () => {
  const { client, done } = await db();
  try {
    const lead = async (phone, source, created) => (await client.query(
      `INSERT INTO leads (side, contact_name, phone, source, created_at) VALUES ('bb','Sam',$1,$2,$3) RETURNING id`, [phone, source, created.toISOString()])).rows[0].id;
    await lead('4165550001', 'website', at('09:00'));
    await setAutoJob('lead_reply', true, { now: at('10:00') });
    const fresh = await lead('4165550002', 'website', at('10:05'));
    await lead('4165550003', 'imported', at('10:05'));
    await client.query(`INSERT INTO settings (key, value) VALUES ('lead_chaser', '{"rep":"rep@x.ca"}'::jsonb)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    const o = outbox();
    equal((await run('lead_reply', at('10:10'), o)).sent, 1);
    equal(o.sent[0].to, '+14165550002');
    const row = (await client.query('SELECT owner_email, first_touch_at FROM leads WHERE id = $1', [fresh])).rows[0];
    equal(row.owner_email, 'rep@x.ca'); equal(row.first_touch_at, null);
  } finally { done(); }
});

test('owner alert: once each; at night only the severe one, and that one rings', async () => {
  const { client, driver, done } = await db();
  try {
    const done_ = at('21:30').toISOString();
    await job(client, { job_date: TODAY, driver_id: driver, status: 'failed', fail_reason: 'no_answer', completed_at: done_ });
    await job(client, { job_date: TODAY, driver_id: driver, status: 'done', completed_at: done_, pod_form: JSON.stringify({ propertyDamageFree: 'no', explanation: 'floor scratched' }) });
    await job(client, { job_date: TODAY, status: 'failed', fail_reason: 'refused', completed_at: at('09:00', '2026-11-20').toISOString() });
    const o = outbox();
    equal((await run('owner_alert', at('22:00'), o)).sent, 1);
    equal(o.sent.map((m) => m.via).sort(), ['call', 'sms']);
    equal((await run('owner_alert', at('08:10', '2026-11-24'), o)).sent, 1, 'the ordinary failure, in the morning');
    equal((await run('owner_alert', at('08:20', '2026-11-24'), o)).sent, 0);
    equal(o.sent.length, 3, 'old history is never replayed');
  } finally { done(); }
});

test('an alert that cannot be texted is emailed', async () => {
  const { client, done } = await db();
  try {
    await job(client, { job_date: TODAY, status: 'failed', fail_reason: 'refused', completed_at: at('10:00').toISOString() });
    const o = outbox();
    o.io.target = async () => null;
    equal((await run('owner_alert', at('10:05'), o)).sent, 1);
    equal(o.sent[0].via, 'email');
  } finally { done(); }
});

test('office checks are quiet when nothing is wrong and say it once when something is', async () => {
  const { client, driver, done } = await db();
  try {
    const o = outbox();
    for (const [k, t] of [['evening_plan', '18:00'], ['collect_check', '09:00'], ['nightly_loose_ends', '22:30']]) equal((await run(k, at(t), o)).sent, 0, k);
    await job(client, { driver_id: driver });                                                   // fine
    await job(client, { driver_id: null, window_start: null, window_end: null, address: '' });  // three problems
    await job(client, { job_date: TODAY, driver_id: null, collect_cash: 50 });
    equal((await run('evening_plan', at('18:00'), o)).sent, 1);
    assert(/no driver \(suggest Nick/.test(o.sent[0].html) && /no time window/.test(o.sent[0].html) && /no address/.test(o.sent[0].html), o.sent[0].html);
    equal((await run('collect_check', at('09:00'), o)).sent, 1);
    assert(o.sent[1].html.includes('$50.00'), o.sent[1].html);
    equal((await run('nightly_loose_ends', at('22:30'), o)).sent, 1);
    equal((await run('nightly_loose_ends', at('22:40'), o)).sent, 0);
  } finally { done(); }
});

test('markdown proposal: Mondays, once, and no price moves', async () => {
  const { client, done } = await db();
  try {
    const aging = async () => ({ units: 1, moneyTied: 300, worst: [{ sku: 'A1', title: 'Fridge', ageDays: 100, now: 900, suggest: 720, cost: 300 }] });
    const o = outbox();
    equal((await run('markdown_proposal', at('10:00', '2026-11-24'), o, { deps: { aging } })).skipped, 'outside its hours');
    equal((await run('markdown_proposal', at('10:00'), o, { deps: { aging } })).sent, 1);
    equal((await run('markdown_proposal', at('10:10'), o, { deps: { aging } })).sent, 0);
    equal((await client.query('SELECT count(*)::int AS n FROM clearance').catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n, 0);
  } finally { done(); }
});

test('phone line: names what is missing, and is silent when all is well', async () => {
  const { done } = await db();
  const keep = { ...process.env };
  try {
    delete process.env.MANAGER_CALL_TO; delete process.env.TWILIO_FROM;
    const bad = await phoneLineProblems({ env: {} });
    assert(bad.some((p) => p.includes('MANAGER_CALLERS')) && bad.some((p) => p.includes('no valid number')), bad.join(' | '));
    Object.assign(process.env, { MANAGER_CALLERS: 'Owner:4165550100', MANAGER_CALL_TO: '4165550100', TWILIO_ACCOUNT_SID: 's', TWILIO_AUTH_TOKEN: 't', TWILIO_FROM: '+14165550999', ANTHROPIC_API_KEY: 'k' });
    equal(await phoneLineProblems({ fetcher: async () => ({ ok: true, json: async () => ({ status: 'active' }) }) }), []);
    const off = await phoneLineProblems({ fetcher: async () => ({ ok: true, json: async () => ({ status: 'suspended' }) }) });
    equal(off.length, 1);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
    done();
  }
});

test('the whole pass runs on an empty database without breaking', async () => {
  const { done } = await db();
  try {
    const r = await runManagerAuto({ dry: true, now: at('10:00'), deps: { aging: async () => ({ units: 0 }), fetcher: async () => ({ ok: true, json: async () => ({}) }) } });
    equal(r.results.filter((x) => x.error), []);
  } finally { done(); }
});

test('by voice: state, preview, switch; a practice call changes nothing', async () => {
  const { done } = await db();
  try {
    const log = []; const said = async (...a) => log.push(a);
    equal((await runToolH('auto_jobs', {}, {}, said)).jobs.length, JOB_KEYS.length);
    equal((await runToolH('preview_auto_job', { job: 'window_text' }, {}, said)).wouldSend, 0);
    assert((await readBackH('set_auto_job', { job: 'window_text', state: 'on' })).includes('messages customers'));
    await runToolH('set_auto_job', { job: 'window_text', state: 'on' }, { dry: true }, said);
    equal((await autoState()).window_text.on, false); equal(log.length, 0);
    await runToolH('set_auto_job', { job: 'window_text', state: 'on' }, { callId: 1 }, said);
    equal((await autoState()).window_text.on, true); equal(log.length, 1);
    assert((await runToolH('set_auto_job', { job: 'nope', state: 'on' }, {}, said)).error);
  } finally { done(); }
});

test('words and hours', () => {
  assert(soundsAngry('Customer was furious') && !soundsAngry('Happy with the fridge'));
  assert(!inHours('window_text', at('07:00')) && inHours('window_text', at('12:00')));
});
