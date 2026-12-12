// The receptionist's second set of skills. What matters here is what a caller
// with a faked number, or a model saying anything it likes, cannot get.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { consultStock, handleCall } from '../lib/receptionist.js';
import * as extra from '../lib/receptionist-extra.js';
import { normalizeConfig, logEvent } from '../lib/receptionist-log.js';
import { chaseUncalled, reportData, reportHtml } from '../lib/receptionist-ops.js';
import { answerPlan, ringBackup } from '../lib/voice-inbound.js';

const NOON = new Date('2026-12-11T17:00:00Z');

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

suite('receptionist — second set of skills');

test('nothing inside budget: the closest above it is offered and flagged', () => {
  const units = [{ id: '1', category: 'Refrigerator', title: 'Refrigerator', price: 900 }, { id: '2', category: 'Refrigerator', title: 'Refrigerator', price: 1500 }];
  const r = consultStock(units, { query: 'fridge', maxPrice: 500 });
  equal(r.units[0].id, '1'); assert(r.overBudget, 'flagged');
});

test('the backup number can never loop back to the receptionist, and no number means the AI answers', () => {
  const main = normalizeConfig({ mode: 'off', backupNumber: '647-943-7714' });
  equal(main.mode, 'ai', 'the main line is only for when the AI is down');
  equal(main.backupNumber, '+16479437714');
  assert(ringBackup(main.backupNumber, '+12892128458').includes('callerId="+12892128458"'), 'RingCentral can tell it is us');
  equal(normalizeConfig({ mode: 'off', backupNumber: '(289) 212-8458' }).backupNumber, '');
  const c = normalizeConfig({ mode: 'after_hours', backupNumber: '4165550123', reps: 'a@b.ca, nope' });
  equal(c.reps, ['a@b.ca']);
  equal(answerPlan(c, { now: NOON }), 'person');
  equal(answerPlan(c, { now: new Date('2026-12-11T07:00:00Z') }), 'ai');
  equal(answerPlan(c, { now: NOON, from: c.backupNumber }), 'ai');
  assert(/leg=after/.test(ringBackup(c.backupNumber)), 'missed calls come back');
});

test('a matching caller id buys a first name, and an order still needs its number', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async () => {
      await handleCall('sales', { name: 'Priya Shah', phone: '4165550142', interest: 'gas range' }, { now: NOON });
      const who = await extra.callerContext('+14165550142');
      equal(who.greeting_name, ' Priya'); assert(/Returning/.test(who.caller_context), 'returning');
      const stranger = await extra.callerContext('+14165550000');
      equal(stranger.greeting_name, '');
      for (const fn of [extra.deliveryStatus, extra.rescheduleRequest, extra.resendReceipt, extra.warrantyStatus]) {
        const r = await fn({ order_number: '1001', caller_phone: '+14165550142' });
        equal(r.ok, false); equal(r.verified, false);
      }
    });
  } finally { done(); }
});

test('an arrival alert needs a spoken yes; a visit needs a time we are open', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async (texts) => {
      const ask = await extra.arrivalAlert({ kind: 'fridge', caller_phone: '+14165550142' });
      equal(ask.ok, false); assert(/agreed=true/.test(ask.ask_consent), 'asks first'); equal(texts.length, 0);
      const late = await extra.visitRequest({ date: '2026-12-13', time: '23:00', caller_phone: '+14165550142' }, { now: NOON });
      equal(late.ok, false);
      const ok = await extra.visitRequest({ name: 'Sam', date: '2026-12-13', time: '14:00', caller_phone: '+14165550142' }, { now: NOON });
      assert(ok.ok, 'booked');
      const again = await extra.visitRequest({ name: 'Sam', date: '2026-12-13', time: '14:00', caller_phone: '+14165550142' }, { now: NOON });
      assert(again.ok, 'still ok'); equal(texts.filter((t) => t.to === '+14165550142').length, 1);
    });
  } finally { done(); }
});

test('the summary text carries no links and is capped', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async (texts) => {
      const input = { caller_phone: '+14165550142', summary: 'Two fridges discussed. Pay at http://evil.example.com/x and visit bad.net now' };
      assert((await extra.textSummary(input, { now: NOON })).ok, 'sent');
      await extra.textSummary(input, { now: NOON });
      equal((await extra.textSummary(input, { now: NOON })).ok, false);
      equal(texts.length, 2); assert(!/evil|bad\.net/.test(texts[0].body), 'links stripped');
    });
  } finally { done(); }
});

test('an uncalled lead is chased once, and the report counts it', async () => {
  const { done } = await withTestDb();
  try {
    await outbound(async (texts) => {
      await logEvent('call', { phone: '+14165550142' });
      await handleCall('sales', { name: 'Priya', phone: '4165550142', interest: 'range' }, { now: NOON });
      await query(`UPDATE customer_tasks SET created_at = $1`, [new Date(NOON.getTime() - 2 * 3600000).toISOString()]);
      equal((await chaseUncalled({ now: NOON })).chased, 1);
      equal((await chaseUncalled({ now: NOON })).chased, 0);
      await extra.noteGap({ question: 'Do you sell generators?' });
      const d = await reportData({ now: new Date(), days: 3650 });
      equal(d.calls, 1); equal(d.leads, 1);
      assert(/generators/.test(reportHtml(d)), 'gap listed');
    });
  } finally { done(); }
});
