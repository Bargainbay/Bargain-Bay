// Solving it on the call: asking the owner by text, safe troubleshooting, the
// technician's feed, and the 24-hour call-back promise.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { troubleshootSteps } from '../lib/troubleshoot.js';
import { ownerAnswer, keepPromise, _test } from '../lib/rx-solve.js';
import { handleCall } from '../lib/receptionist.js';
import { driverJobs } from '../lib/driver-jobs.js';
import { weeklyReview } from '../lib/rx-review.js';
import { query } from '../lib/db.js';

const NOON = new Date('2026-12-11T17:00:00Z');
const OWNER = '+14165550111';
const CALLER = '4165550188';

async function withEnv(fn) {
  const saved = { a: process.env.MANAGER_CALL_TO, b: process.env.RECEPTIONIST_SALES_SMS };
  process.env.MANAGER_CALL_TO = OWNER; process.env.RECEPTIONIST_SALES_SMS = '+14165550101';
  const { done } = await withTestDb();
  try { return await fn(); } finally {
    done();
    for (const [k, v] of [['MANAGER_CALL_TO', saved.a], ['RECEPTIONIST_SALES_SMS', saved.b]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
const sent = () => { const texts = []; return { texts, sms: async (m) => { texts.push(m); return { ok: true }; } }; };

suite('receptionist: solving it on the call');

test('troubleshooting gives safe steps, and anything dangerous stops at once', () => {
  assert(troubleshootSteps('fridge', 'not cooling').steps.length > 2);
  equal(troubleshootSteps('dishwasher', 'water left in the bottom').kind, 'dishwasher');
  equal(troubleshootSteps('washer', 'will not drain').kind, 'washer');
  equal(troubleshootSteps('stove', 'smell of gas').danger, true);
  equal(troubleshootSteps('dryer', 'sparks and smoke').danger, true);
  equal(troubleshootSteps('treadmill', 'broken').ok, false);
});

test('a question goes to the owner, and only their reply answers it', () => withEnv(async () => {
  const { texts, sms } = sent();
  const asked = await _test.askTeam({ caller_phone: CALLER, name: 'Sam', question: 'Can we hold the white fridge?' }, { now: new Date(), sms });
  if (!asked.asked) { equal(texts.length, 0); return; } // outside texting hours
  equal(texts[0].to, OWNER);
  equal(await ownerAnswer('+19055550000', 'yes'), null, 'a stranger cannot answer');
  equal((await _test.teamAnswer({ caller_phone: CALLER }, { waitMs: 0 })).answered, false);
  assert(/tell the caller/.test(await ownerAnswer(OWNER, 'Yes, until Saturday')));
  equal((await _test.teamAnswer({ caller_phone: CALLER }, { waitMs: 0 })).answer, 'Yes, until Saturday');
  equal(await ownerAnswer(OWNER, 'what did we sell today'), null, 'with nothing open it goes to the manager');
}));

test('a service request never takes a date and needs the address', () => withEnv(async () => {
  const base = { caller_phone: CALLER, name: 'Sam Lee', item: 'fridge', issue: 'not cooling' };
  assert(/address/i.test((await _test.serviceRequest(base)).say));
  const made = [];
  const create = async (j) => { made.push(j); return { id: 7, job_number: 'RS-7' }; };
  const r = await _test.serviceRequest({ ...base, address: '1 Test St', date: '2027-01-04' }, { create });
  assert(r.ok && /24 hours/.test(r.say));
  equal(made[0].jobDate, undefined); equal(made[0].type, 'service_call');
}));

test('a call-back nobody made is texted to sales near the deadline and to the owner after it, once', () => withEnv(async () => {
  await handleCall('sales', { name: 'Ana', phone: '4165550166', interest: 'a fridge' }, { now: NOON });
  const { rows } = await query('SELECT created_at FROM customer_tasks');
  const at = (h) => { const d = new Date(new Date(rows[0].created_at).getTime() + h * 3600000); d.setUTCHours(17, 0, 0, 0); return d; };
  await query(`UPDATE customer_tasks SET created_at = $1::timestamptz - interval '21 hours'`, [at(48).toISOString()]);
  const a = sent();
  equal(await keepPromise({ now: at(48), sms: a.sms }), { due: 1, missed: 0 });
  equal(a.texts[0].to, '+14165550101');
  equal((await keepPromise({ now: at(48), sms: a.sms })).due, 0, 'only once');
  await query(`UPDATE customer_tasks SET created_at = $1::timestamptz - interval '30 hours'`, [at(48).toISOString()]);
  const b = sent();
  equal(await keepPromise({ now: at(48), sms: b.sms }), { due: 0, missed: 1 });
  equal(b.texts[0].to, OWNER);
}));

test('an undated request shows in the technician\'s feed', () => withEnv(async () => {
  const { rows: [u] } = await query(`INSERT INTO users (email, name, password_hash, is_driver) VALUES ('d@example.test', 'Dhinesh', 'x', true) RETURNING id`);
  const r = await _test.serviceRequest({ caller_phone: CALLER, name: 'Sam', item: 'fridge', issue: 'not cooling', address: '1 Test St' });
  assert(r.ok, r.say);
  const day = await driverJobs(u.id);
  equal(day.requests.length, 1); equal(day.stops.length, 0);
  equal(day.requests[0].issue, 'not cooling');
}));

test('the weekly review scores solved calls and sends once', () => withEnv(async () => {
  const call = (outcome) => ({ lines: ['C1: hello', `TOOL front_desk {"action":"call_summary","outcome":"${outcome}"}`] });
  const out = [];
  const opts = { now: NOON, history: async () => ({ next: null, calls: [call('handled'), call('needs_human')] }), ask: async () => 'One problem.', email: async (m) => { out.push(m); return { ok: true }; }, sms: async () => ({ ok: true }) };
  const r = await weeklyReview(opts);
  equal([r.calls, r.solved, r.rate], [2, 1, 50]); assert(/One problem/.test(out[0].html));
  equal((await weeklyReview(opts)).already, true);
}));
