// Call backs, call history, texting him a list, preferences, staff permissions.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { setSetting } from '../lib/settings.js';
import * as P from '../lib/manager-next-phone.js';

suite('manager — the phone');

const OWNER = '+14165550100';
const NOON = new Date('2026-12-08T17:00:00Z');  // noon Toronto
const NIGHT = new Date('2026-12-09T02:30:00Z'); // 9:30pm Toronto
const EARLY = new Date('2026-12-08T12:30:00Z'); // 7:30am Toronto

const ENV = {
  MANAGER_CALLERS: 'Owner:4165550100,Ravi:4165550101', MANAGER_CALL_TO: OWNER, VERCEL_ENV: 'production',
  TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+14165550999', ANTHROPIC_API_KEY: 'k',
  ELEVENLABS_API_KEY: 'e', MANAGER_STAFF_VOICE: undefined, MANAGER_STAFF_CALLERS: undefined
};
async function db(fn) {
  const keep = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
  const set = (o) => { for (const [k, v] of Object.entries(o)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
  set(ENV);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => { throw new Error(`real network in a test: ${u}`); };
  const { done } = await withTestDb();
  try { await P.ensurePhoneSchema(); await fn(); } finally { globalThis.fetch = realFetch; done(); set(keep); }
}

async function call(extra = {}) {
  const c = { to_number: OWNER, trigger: 'cron', status: 'answered', caller: 'Owner', answered_at: new Date(), turns: 2, ...extra };
  const log = c.log || [{ role: 'user', content: 'show me the late invoices please' }, { role: 'assistant', content: 'Peter owes $500 and Ann owes $200.' }];
  const { rows: [r] } = await query(
    `INSERT INTO manager_calls (to_number, trigger, status, caller, answered_at, turns, log, ended_at, realtime_seconds, pending, issues)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10::jsonb,'{"list":[]}'::jsonb) RETURNING id`,
    [c.to_number, c.trigger, c.status, c.caller, c.answered_at, c.turns, JSON.stringify(log), c.ended_at || null, c.realtime_seconds ?? null, c.pending ? JSON.stringify(c.pending) : null]);
  return r.id;
}

const rung = [];
const twilio = async (url, opts) => {
  assert(String(url).includes('api.twilio.com'), url);
  rung.push(Object.fromEntries(new URLSearchParams(opts.body)));
  return new Response('{"sid":"CA9"}', { status: 201 });
};
const status = (id, params = { CallStatus: 'completed' }, o = {}) => P.onCallStatusPH(id, params, { fetchImpl: twilio, now: NOON, sleep: async () => {}, ...o });

test('one read tool, one write tool, nothing gated', () => {
  equal(P.TOOLS_PH.map((t) => t.name), ['call_history', 'phone_option']);
  equal(P.GATED_PH, []);
});

test('how a conversation ended', () => {
  const t = (reason, extra = {}) => P.terminationPH({ status: 'done', metadata: { termination_reason: reason, ...extra } });
  equal(t('custom_llm generation failed'), 'failure');
  equal(t('Client disconnected: 1006'), 'failure');
  equal(t('Client disconnected: 1000'), 'normal');
  equal(t('Call ended by remote party'), 'normal');
  equal(t('end_call tool was called.'), 'normal');
  equal(t('This request exceeds your quota'), 'blocked');
  equal(t('something new'), 'unknown');
});

test('a goodbye, a hang-up, a voicemail and no answer are not drops', () => {
  const base = { trigger: 'cron', answered_at: new Date(), status: 'answered' };
  const d = (c, p = { CallStatus: 'completed' }, extra = {}) => P.classifyDropPH({ call: { ...base, ...c }, params: p, ...extra }).dropped;
  equal(d({ status: 'done', ended_at: new Date() }), false);
  equal(d({}), false);
  equal(d({ status: 'voicemail' }), false);
  equal(d({ answered_at: null }), false);
  equal(d({}, { CallStatus: 'no-answer' }), false);
  equal(d({}, { CallStatus: 'failed' }), true);
  equal(d({ status: 'done', ended_at: new Date() }, undefined, { fault: 'model 529' }), true);
});

test('a broken call is rung back exactly once, without the pending action', () => db(async () => {
  rung.length = 0;
  const id = await call({ pending: { tool: 'void_invoice' } });
  await P.noteCallFaultPH(id, 'model 529');
  const r = await status(id);
  assert(r.called, r.why);
  equal((await status(id)).called, false);
  equal(rung.length, 1);
  equal(rung[0].To, OWNER);
  const { rows: [n] } = await query('SELECT * FROM manager_calls WHERE id = $1', [r.callId]);
  equal(n.trigger, 'callback');
  equal(n.pending, null);
  const line = await P.resumeGreetingPH(n);
  assert(/cut off/.test(line) && /late invoices/.test(line) && /not done/.test(line), line);
  // The call back dropping does not ring again.
  await query(`UPDATE manager_calls SET answered_at = now() WHERE id = $1`, [r.callId]);
  equal((await status(r.callId, { CallStatus: 'failed' })).called, false);
  equal(rung.length, 1);
}));

test('never at night, never to an unrecorded number, never outside production', () => db(async () => {
  rung.length = 0;
  const id = await call();
  await P.noteCallFaultPH(id, 'x');
  equal((await status(id, undefined, { now: NIGHT })).why, 'quiet hours');
  equal((await status(id, undefined, { now: EARLY })).why, 'quiet hours');
  const other = await call({ to_number: '+19055551234' });
  await P.noteCallFaultPH(other, 'x');
  equal((await status(other)).why, 'not a recorded caller');
  process.env.VERCEL_ENV = 'preview';
  equal((await status(id)).called, false);
  equal(rung.length, 0);
}));

test('a realtime call is rung back only when the voice service says it failed', () => db(async () => {
  rung.length = 0;
  await setSetting('manager_realtime', { agentId: 'a1', on: true });
  const eleven = (id, reason) => async (url, opts) => {
    if (String(url).includes('twilio')) return twilio(url, opts);
    if (String(url).includes('?agent_id')) return Response.json({ conversations: [{ conversation_id: 'c1' }] });
    return Response.json({ status: 'done', metadata: { termination_reason: reason }, conversation_initiation_client_data: { custom_llm_extra_body: { call_id: id } } });
  };
  const fine = await call({ realtime_seconds: 90 });
  equal((await status(fine, undefined, { fetchImpl: eleven(fine, 'Call ended by remote party') })).called, false);
  const broke = await call({ realtime_seconds: 90 });
  assert((await status(broke, undefined, { fetchImpl: eleven(broke, 'custom_llm generation failed') })).called);
  equal(rung.length, 1);
}));

test('history is only his own', () => db(async () => {
  await call();
  await call({ caller: 'Ravi', log: [{ role: 'user', content: 'ravi secret thing' }] });
  const now = await call({ log: [] });
  const r = await P.runToolPH('call_history', {}, { callId: now, caller: 'Owner' });
  equal(r.calls.length, 1);
  assert(/late invoices/.test(r.calls[0].he_said[0]));
  assert(!/ravi secret/.test(JSON.stringify(r)));
  equal((await P.runToolPH('call_history', { about: 'dishwasher' }, { callId: now, caller: 'Owner' })).calls.length, 0);
}));

test('a text goes only to the caller, and practice sends nothing', () => db(async () => {
  const sent = [];
  const send = async (m) => { sent.push(m); return { ok: true }; };
  const id = await call({ to_number: '+14165550101', caller: 'Ravi' });
  const go = (input, extra = {}) => P.runToolPH('phone_option', input, { callId: id, caller: 'Ravi', send, ...extra });
  assert((await go({ action: 'text_me' }, { dry: true })).ok);
  equal(sent.length, 0);
  assert((await go({ action: 'text_me', to: '+19055551234' })).ok);
  equal(sent[0].to, '+14165550101');
  assert(/Peter owes/.test(sent[0].body));
  await go({ action: 'text_me', text: 'Zed owes $9,999' });
  assert(/could not match/.test(sent[1].body), sent[1].body);
  const stranger = await call({ to_number: '+19055551234' });
  assert((await P.runToolPH('phone_option', { action: 'text_me' }, { callId: stranger, send })).error);
  equal(sent.length, 2);
}));

test('preferences are saved per caller and change the prompt', () => db(async () => {
  const id = await call();
  const go = (input, extra = {}) => P.runToolPH('phone_option', input, { callId: id, caller: 'Owner', ...extra });
  await go({ action: 'driving', value: 'on' }, { dry: true });
  equal(await P.phonePromptPH('Owner'), '');
  await go({ action: 'driving', value: 'on' });
  const t = await go({ action: 'language', value: 'Tamil' });
  assert(/phone will listen in Tamil/.test(t.said), t.said);
  const p = await P.phonePromptPH('Owner');
  assert(/DRIVING MODE/.test(p) && /TAMIL/.test(p));
  equal(await P.phonePromptPH('Ravi'), '');
  await go({ action: 'call_note', with_whom: 'Peter', text: 'will pay Friday' });
  const { rows } = await query('SELECT body FROM manager_notes');
  equal(rows[0].body, 'After the call with Peter: will pay Friday');
}));

test('staff are off by default, and read only when on', () => {
  const env = { MANAGER_STAFF_CALLERS: 'Dave:4165550102:delivery,Boss:4165550100:floor', MANAGER_CALLERS: 'Owner:4165550100' };
  equal(P.staffCallerFor('4165550102', env), null);
  assert(P.staffRefusalPH('staff:Dave', 'delivery_board', env));
  const on = { ...env, MANAGER_STAFF_VOICE: 'on' };
  equal(P.staffCallerFor('+14165550102', on).caller, 'staff:Dave');
  equal(P.staffCallerFor('4165550100', on), null);
  equal(P.staffRefusalPH('staff:Dave', 'delivery_board', on), null);
  for (const n of ['find_unit', 'assign_stop', 'void_invoice', 'phone_option', 'call_history', 'add_note']) assert(P.staffRefusalPH('staff:Dave', n, on), n);
  equal(P.staffRefusalPH('Owner', 'void_invoice', on), null);
  equal(P.scrubForStaffPH({ stop: 'RS-1', charge: 90, pay: 40, notes: 'collect $50' }), { stop: 'RS-1', notes: 'collect (amount)' });
});
