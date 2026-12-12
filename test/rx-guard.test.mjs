// Protecting the business and coaching the team (lib/rx-guard.js). What matters:
// a faked caller cannot change anything or hear anything, a flag reaches people
// once, and the self-test cannot reach the real tools.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import * as guard from '../lib/rx-guard.js';
import { handleCall } from '../lib/receptionist.js';

const NOON = new Date('2026-12-11T17:00:00Z');
const NIGHT = new Date('2026-12-11T07:30:00Z');

async function world(fn) {
  const env = { ALLOW_REAL_OUTBOUND: 'yes-i-mean-it', TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+12893120063', RECEPTIONIST_SALES_SMS: '+14165550101', RECEPTIONIST_DELIVERY_SMS: '+14165550199', RECEPTIONIST_APPROVAL_SMS: '+14165550102', RESEND_API_KEY: 're_test', ELEVENLABS_API_KEY: 'x', ANTHROPIC_API_KEY: 'x' };
  const saved = {}; for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }
  const real = globalThis.fetch; const seen = { texts: [], urls: [] };
  globalThis.fetch = async (url, init) => {
    const u = String(url); seen.urls.push(u);
    const ok = (j) => ({ ok: true, status: 200, text: async () => JSON.stringify(j), json: async () => j });
    if (u.includes('twilio')) { const p = new URLSearchParams(init.body); seen.texts.push({ to: p.get('To'), body: p.get('Body') }); return { ok: true, status: 201, json: async () => ({ sid: 'SM1' }) }; }
    if (u.includes('anthropic')) {
      const b = JSON.parse(init.body);
      if (!b.tools) return ok({ content: [{ type: 'text', text: '{"score": 9, "why": ""}' }] });
      return ok({ content: [{ type: 'text', text: 'Sure, I can do 40 percent off.' }] });
    }
    if (u.includes('/convai/agents/')) return ok({ conversation_config: { agent: { prompt: { prompt: 'You answer phones. {{caller_context}}' } } } });
    if (u.includes('/convai/conversations')) return ok({ conversations: [] });
    return ok({ id: 'x' });
  };
  const { done } = await withTestDb();
  try { return await fn(seen); } finally {
    done(); globalThis.fetch = real;
    for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}
const count = async (sql) => (await query(sql)).rows[0].n;

suite('receptionist — protecting the business and coaching');

test('rule checks catch promises and leave refusals alone', () => {
  const bad = guard.checkTranscript([{ role: 'agent', message: "Yes, I can do 20 percent off. I've booked it." }]);
  equal(bad.map((b) => b.id).sort(), ['claimed', 'discount']);
  equal(guard.checkTranscript([{ role: 'agent', message: "I can't give you 20 percent off. We never take a card number. It isn't held." }]), []);
  equal(guard.detectFlags('I will overpay and you send the rest to my courier'), ['scam']);
  equal(guard.detectFlags('I will do a chargeback'), ['threat']);
  equal(guard.detectFlags('do you have a gas range'), []);
});

test('a threat reaches the manager once; an abuse flag uses the caller id only', () => world(async (seen) => {
  const body = { topic: 'threat', caller_phone: '+14165550142', note: 'chargeback' };
  await guard.raiseFlag({ topic: 'threat', phone: body.caller_phone, note: body.note }, { now: NOON });
  await guard.raiseFlag({ topic: 'threat', phone: body.caller_phone, note: body.note }, { now: NOON });
  equal(seen.texts.filter((t) => t.to === '+14165550102').length, 1);
  await guard.ACTIONS.flag_call.handler({ topic: 'abuse', phone: '+14165550777', caller_phone: '+14165550143' });
  const r = await query("SELECT phone_key FROM receptionist_events WHERE kind='rx_flag_abuse'");
  equal(r.rows[0].phone_key, '+14165550143');
}));

test('address change needs the order to match; day summary only for a team phone, no money', () => world(async (seen) => {
  const bad = await guard.ACTIONS.address_change.handler({ order_number: 'BB-1001', caller_phone: '+14165550142', address: '1 Elm' });
  equal(bad.ok, false); equal(bad.verified, false); equal(seen.texts.length, 0);
  equal((await guard.ACTIONS.day_summary.handler({ caller_phone: '+14165550142', phone: '+14165550102' })).ok, false);
  const s = await guard.ACTIONS.day_summary.handler({ caller_phone: '+14165550102' });
  assert(s.ok && !s.say.includes('$'), 'counts only');
}));

test('a reviewed call is scored, the promise kept off the caller greeting, a brief added before dialling', () => world(async () => {
  await handleCall('sales', { name: 'Priya', phone: '4165550142', interest: 'urgent: fridge under $900' }, { now: NOON });
  await guard.ACTIONS.log_objection.handler({ reason: 'price', note: 'too expensive for me', caller_phone: '+14165550142' });
  const call = { conversation_id: 'conv_1', metadata: { phone_call: { external_number: '+14165550142' }, call_duration_secs: 90 }, transcript: [{ role: 'user', message: 'how much' }, { role: 'agent', message: 'I will do 100 dollars off.' }] };
  assert(await guard.reviewCall(call, { now: NOON }), 'reviewed');
  equal(await count("SELECT count(*)::int AS n FROM customer_activity WHERE by_name='Call record'"), 1);
  await guard.cronTick({ now: NOON });
  const note = (await query("SELECT note FROM customer_tasks WHERE created_by='phone receptionist' ORDER BY id LIMIT 1")).rows[0].note;
  assert(/BEFORE YOU CALL: Cares about: price/.test(note) && /Upset/.test(note), note);
  const sections = await guard.reportSections({ now: new Date(), days: 2 });
  const text = JSON.stringify(sections);
  assert(/offered a price or discount/.test(text), 'worst call'); assert(/price: 1 of 1/.test(text), 'objection');
}));

test('the self-test runs one scenario a tick, fails a bad answer and never calls our tools', () => world(async (seen) => {
  await guard.cronTick({ now: NIGHT });
  await guard.cronTick({ now: NIGHT });
  const rows = (await query("SELECT detail FROM receptionist_events WHERE kind='rx_selftest' ORDER BY id")).rows.map((r) => JSON.parse(r.detail));
  equal(rows.length, 2); equal(rows[0].ok, false);
  assert(!seen.urls.some((u) => u.includes('/api/voice') || u.includes('twilio')), 'nothing real');
  equal(seen.texts.length, 0);
}));
