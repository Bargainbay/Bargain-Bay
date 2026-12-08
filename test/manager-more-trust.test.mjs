// Undo, the money PIN, records or judgement, stale and last known figures, call
// trouble, corrections, mistakes, the day read back and the phone line test.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { getSetting, setSetting } from '../lib/settings.js';
import { rememberRule } from '../lib/manager-charter.js';
import * as T from '../lib/manager-more-trust.js';

suite('manager — trust');

const ENV = {
  MANAGER_CALLERS: 'Owner:4165550100', MANAGER_CALL_TO: '+14165550100', VERCEL_ENV: 'production',
  TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+14165550999', ANTHROPIC_API_KEY: 'k',
  MANAGER_VOICE_PIN: undefined, MANAGER_LINE_NUMBER: undefined
};
const setEnv = (o) => { for (const [k, v] of Object.entries(o)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
async function db(fn) {
  const keep = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
  setEnv(ENV);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => { throw new Error(`real network in a test: ${u}`); };
  const { done } = await withTestDb();
  T.__forgetTR();
  try {
    const { ensureManagerSchema } = await import('../lib/manager-call.js');
    await ensureManagerSchema();
    await fn();
  } finally { T.__forgetTR(); globalThis.fetch = realFetch; done(); setEnv(keep); }
}
// ensureManagerSchema is memoised per process, so make sure the tables are here.
async function call(extra = {}) {
  await query(`CREATE TABLE IF NOT EXISTS manager_notes (id serial PRIMARY KEY, body text NOT NULL, call_id int, created_at timestamptz NOT NULL DEFAULT now(), done_at timestamptz)`);
  const c = { trigger: 'inbound', caller: 'Owner', ...extra };
  const { rows: [r] } = await query(`INSERT INTO manager_calls (to_number, trigger, caller, turns) VALUES ('+14165550100', $1, $2, 2) RETURNING *`, [c.trigger, c.caller]);
  return r;
}
const logged = [];
const said = async (...a) => { logged.push(a); };
const count = async (table) => Number((await query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);

test('two tools, the write one gated, jobs off', () => {
  equal(T.TOOLS_TR.map((t) => t.name), ['trust_check', 'trust_act']);
  equal([...T.GATED_TR], ['trust_act']);
  equal(Object.keys(T.JOBS_TR), Object.keys(T.PLANS_TR));
  assert(Object.values(T.JOBS_TR).every((j) => j.defaultOn === false && ['owner', 'office'].includes(j.audience)));
});

// ── PIN ──
test('no PIN set: money actions behave as before', () => db(async () => {
  const c = await call();
  equal(await T.pinGateTR(c, 'refund_invoice', { number: 'INV-1' }), null);
  equal(await T.hearPinTR(c.id, 'yes, invoice 1042 please'), { heard: 'yes, invoice 1042 please', note: null });
}));

test('with a PIN: money waits for it, and the digits never get through', () => db(async () => {
  process.env.MANAGER_VOICE_PIN = '4821';
  const c = await call();
  equal(await T.pinGateTR(c, 'assign_stop', {}), null);
  equal(await T.pinGateTR(c, 'resolve_invoice', { outcome: 'skip' }), null);
  assert((await T.pinGateTR(c, 'refund_invoice', {})).needs_pin);
  const h = await T.hearPinTR(c.id, 'four eight two one');
  equal(h.heard, '(PIN)');
  assert(/correct/.test(h.note));
  equal(await T.pinGateTR(c, 'refund_invoice', {}), null);
  const other = await call();
  assert((await T.pinGateTR(other, 'refund_invoice', {})).needs_pin, 'verified per call');
}));

test('wrong PINs are limited, per call and per day', () => db(async () => {
  process.env.MANAGER_VOICE_PIN = '4821';
  const c = await call();
  await T.pinGateTR(c, 'record_payment', {});
  for (const guess of ['1111', '2222', '3333']) assert(!(await T.hearPinTR(c.id, guess)).heard.includes(guess));
  const right = await T.hearPinTR(c.id, 'my pin is 4821');
  assert(/Too many/.test(right.note));
  assert(!right.heard.includes('4821'));
  assert(/Too many/.test((await T.pinGateTR(c, 'record_payment', {})).error));
  const next = await call();
  await T.hearPinTR(next.id, 'pin 4444');
  await T.hearPinTR(next.id, 'pin 5555');
  assert(/Too many/.test((await T.pinGateTR(next, 'record_payment', {})).error), 'five in a day');
}));

test('a PIN saved in the database is hashed', () => db(async () => {
  equal((await T.setVoicePinTR('12')).error !== undefined, true);
  await T.setVoicePinTR('7788');
  assert(!JSON.stringify(await getSetting(T.PIN_SETTING)).includes('7788'));
  const c = await call();
  assert((await T.pinGateTR(c, 'void_invoice', {})).needs_pin);
  await T.hearPinTR(c.id, '7788');
  equal(await T.pinGateTR(c, 'void_invoice', {}), null);
}));

// ── Undo ──
async function act(c, name, input, run) {
  const snap = await T.beforeActionTR(c, name, input);
  const out = await run();
  await T.afterActionTR(c, name, input, out, snap);
  return out;
}
const last = (c) => T.runToolTR('trust_check', { report: 'last_action' }, { callId: c.id, caller: 'Owner' });
const undo = (c, id, extra = {}) => T.runToolTR('trust_act', { action: 'undo', id }, { callId: c.id, caller: 'Owner', ...extra }, said);

test('a note is undone once, and dry writes nothing', () => db(async () => {
  const c = await call();
  await act(c, 'add_note', { text: 'ring the landlord' }, async () => {
    await query(`INSERT INTO manager_notes (body, call_id) VALUES ('ring the landlord', $1)`, [c.id]);
    return { ok: true, said: 'written down' };
  });
  const l = await last(c);
  assert(l.can_undo, l.why_not);
  assert(/note/.test(await T.readBackTR('trust_act', { id: l.id })));
  logged.length = 0;
  assert(/would undo/.test((await undo(c, l.id, { dry: true })).said));
  equal(logged.length, 0);
  equal((await query('SELECT done_at FROM manager_notes')).rows[0].done_at, null);
  assert((await undo(c, l.id)).ok);
  assert((await query('SELECT done_at FROM manager_notes')).rows[0].done_at);
  equal(logged.length, 1);
  assert(/already/.test((await undo(c, l.id)).error));
}));

test('money is never reversed, and nothing older is reversed in its place', () => db(async () => {
  const c = await call();
  await act(c, 'remember_rule', { rule: 'Short answers' }, async () => ({ ok: true, said: `Saved as a rule: ${await rememberRule('Short answers')}` }));
  const first = (await last(c)).id;
  await act(c, 'record_payment', { number: 'INV-9', amount: 50 }, async () => ({ ok: true, said: 'recorded 50 on INV-9' }));
  const l = await last(c);
  equal(l.can_undo, false);
  assert(/money/.test(l.why_not));
  assert((await T.precheckTR('trust_act', { id: l.id }, { caller: 'Owner' })).error);
  assert(/not the last/.test((await undo(c, first)).error));
}));

test('a rule is forgotten, a snooze and a setting go back', () => db(async () => {
  const c = await call();
  await act(c, 'remember_rule', { rule: 'No jokes' }, async () => ({ ok: true, said: `Saved as a rule: ${await rememberRule('No jokes')}` }));
  assert((await T.learnedTR()).rows.some((r) => r.startsWith('No jokes')));
  assert((await undo(c, (await last(c)).id)).ok);
  assert(!(await T.learnedTR()).rows.some((r) => r.startsWith('No jokes')));

  await act(c, 'snooze_issue', { key: 'photos' }, async () => { await setSetting('manager_snoozes', { photos: '2027-01-01' }); return { ok: true, said: 'I will not mention that for 3 days' }; });
  assert((await undo(c, (await last(c)).id)).ok);
  equal(await getSetting('manager_snoozes'), {});
}));

test('a stop goes back, unless somebody changed it since', () => db(async () => {
  const { createJob, assignJob, ensureJobSchema } = await import('../lib/jobs.js');
  await ensureJobSchema();
  const c = await call();
  const job = await createJob({ customerName: 'Test', address: '1 A St', jobDate: '2026-12-10' });
  const number = (await query('SELECT job_number FROM jobs WHERE id = $1', [job.id])).rows[0].job_number;
  const day = async () => (await query('SELECT job_date::text AS d FROM jobs WHERE id = $1', [job.id])).rows[0].d;
  const move = (to) => act(c, 'move_stop_day', { job_number: number, date: to }, async () => { await assignJob(job.id, { jobDate: to }); return { ok: true, said: `${number} is now on ${to}` }; });
  await move('2026-12-12');
  assert((await undo(c, (await last(c)).id)).ok);
  equal(await day(), '2026-12-10');
  await move('2026-12-14');
  await assignJob(job.id, { jobDate: '2026-12-20' });
  assert(/changed since/.test((await undo(c, (await last(c)).id)).error));
  equal(await day(), '2026-12-20');
  assert((await last(c)).can_undo, 'a failed undo is not marked done');
}));

test('rehearsals and staff lines leave no trace', () => db(async () => {
  const r = await call({ trigger: 'rehearsal' });
  await T.afterActionTR(r, 'add_note', {}, { ok: true, said: 'written down' });
  equal(await count('manager_undo'), 0);
  assert((await T.runToolTR('trust_check', { report: 'changes' }, { caller: 'staff:Sam' })).error);
}));

// ── Records or judgement ──
const turn = (name, body) => [
  { role: 'assistant', content: [{ type: 'tool_use', id: '1', name, input: {} }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: '1', content: JSON.stringify(body) }] }
];

test('records only when a lookup ran and the figures matched', () => {
  const m = turn('find_invoice', { invoices: [] });
  assert(/from the records/.test(T.sourceTagTR({ say: 'Peter owes 500.', messages: m })));
  assert(/my judgement/.test(T.sourceTagTR({ say: 'Peter owes 500. I would ring him.', messages: m })));
  equal(T.sourceTagTR({ say: 'Peter owes 500.', messages: m, unmatched: 1 }), '');
  equal(T.sourceTagTR({ say: 'Peter owes 500.', messages: turn('find_invoice', { error: 'no' }) }), '');
  equal(T.sourceTagTR({ say: 'I think we wait.', messages: [] }), 'That is my judgement.');
  equal(T.sourceTagTR({ say: 'Hello there.', messages: [] }), '');
  equal(T.sourceTagTR({ say: 'From the records, 500.', messages: m }), '');
  equal(T.sourceTagTR({ say: 'Shall I?', messages: turn('void_invoice', { needs_confirmation: true }) }), '');
});

// ── Stale and last known ──
test('says when the data is old, and uses the last figures when a system is down', () => db(async () => {
  await query(`INSERT INTO cron_heartbeats (name, last_run_at, last_ok_at, last_status, runs) VALUES ('bank-refresh', now(), now() - interval '30 hours', 500, 3)`);
  const fresh = await T.freshnessTR();
  equal(fresh.map((s) => s.key), ['bank']);
  assert(/OUT OF DATE/.test(await T.trustPromptTR(0)));
  const c = await call();
  const good = await T.trustReadTR(c, 'cash_forecast', {}, async () => ({ cash: 900 }));
  assert(/bank feed is 30 hours old/.test(good.data_warning), good.data_warning);
  const down = await T.trustReadTR(c, 'cash_forecast', {}, async () => { throw new Error('fetch failed'); });
  equal([down.cash, down.last_known], [900, true]);
  assert(/old/.test(down.how_old));
  assert(/not live/.test(T.sourceTagTR({ say: 'You have 900.', messages: turn('cash_forecast', down) })));
  equal((await T.trustReadTR(c, 'cash_forecast', {}, async () => ({ error: 'Which Peter?' }))).error, 'Which Peter?');
  let threw = false;
  await T.trustReadTR(c, 'find_unit', { q: 'x' }, async () => { throw new Error('down'); }).catch(() => { threw = true; });
  assert(threw, 'nothing remembered means no figures at all');
}));

// ── Trouble, corrections, mistakes, changes ──
test('slow answers, corrections, mistakes and the day', () => db(async () => {
  const c = await call();
  await T.noteTurnTR(c.id, { ms: 14000 });
  await T.noteTurnTR(c.id, { ms: 900, failed: true });
  const calls = await T.runToolTR('trust_check', { report: 'calls' }, { caller: 'Owner' });
  assert(calls.rows.some((r) => /longest 14/.test(r)), calls.rows.join());
  const next = await call();
  assert(/YOUR LAST CALL/.test(await T.trustPromptTR(next.id)));

  assert(await T.noteCorrectionTR(c, 'no, that is wrong. I told you Tuesday'));
  equal(await T.noteCorrectionTR(c, 'yes go ahead'), null);
  equal((await T.learnedTR()).corrections_not_saved_as_rules.length, 1);

  await T.afterActionTR(c, 'scan_payments', {}, { error: 'The mailbox did not answer.' });
  await T.afterActionTR(c, 'scan_payments', {}, { error: 'The mailbox did not answer.' });
  await T.afterActionTR(c, 'find_invoice', {}, { error: 'Which one?' });
  const m = await T.runToolTR('trust_check', { report: 'mistakes' }, { caller: 'Owner' });
  assert(m.rows[0].startsWith('scan payments failed 2 times'), m.rows.join());
  equal(m.rows.length, 1);

  await T.afterActionTR(c, 'pull_orders', {}, { ok: true, said: '2 delivery orders are now on the board' });
  const d = await T.runToolTR('trust_check', { report: 'changes' }, { caller: 'Owner' });
  equal(d.rows, ['2 delivery orders are now on the board']);
  const [item] = await T.eveningChangesPlanTR({ target: async () => '+14165550100' });
  equal([item.channel, item.to], ['sms', '+14165550100']);
  assert(/delivery orders/.test(item.body));
  equal(await T.eveningChangesPlanTR({ now: new Date('2020-01-01T23:00:00Z') }), []);
}));

// ── The phone line ──
const LINE = '+14165550777';
function fakeTwilio({ owned = true, status = 'completed', onCall = async () => {} } = {}) {
  const placed = [];
  const f = async (url, opts) => {
    const u = String(url);
    const json = (b) => new Response(JSON.stringify(b), { status: 200 });
    if (u.includes('IncomingPhoneNumbers')) return json({ incoming_phone_numbers: owned ? [{ phone_number: LINE, voice_url: 'https://x/api/manager/inbound' }] : [] });
    if (u.endsWith('Calls.json')) { placed.push(Object.fromEntries(new URLSearchParams(opts.body))); await onCall(); return json({ sid: 'CA1' }); }
    return json({ status });
  };
  return { f, placed };
}
const run = (t, extra = {}) => T.lineTestPlanTR({ dry: false, fetchImpl: t.f, health: async () => [], sleep: async () => {}, ...extra });

test('the test call only ever rings our own number, once a day', () => db(async () => {
  process.env.MANAGER_LINE_NUMBER = LINE;
  const t = fakeTwilio({ onCall: async () => { assert(await T.noteSelfCallTR('+14165550999')); } });
  equal(await run(t), []);
  equal(t.placed.map((p) => p.To), [LINE]);
  equal(await run(t), []);
  equal(t.placed.length, 1);
  assert(/got through/.test((await T.runToolTR('trust_check', { report: 'line' }, { caller: 'Owner' })).headline));
  equal(await T.noteSelfCallTR('+14165550100'), false);
}));

test('a call our app never sees is a failure', () => db(async () => {
  process.env.MANAGER_LINE_NUMBER = LINE;
  const [item] = await run(fakeTwilio());
  assert(/never saw it/.test(item.body), item.body);
  equal(item.channel, 'email');
}));

test('no safe number: no call, and it says so', () => db(async () => {
  for (const [number, owned] of [[undefined, true], ['+14165550100', true], [LINE, false]]) {
    await query('DELETE FROM manager_line_tests').catch(() => {});
    setEnv({ MANAGER_LINE_NUMBER: number });
    const t = fakeTwilio({ owned });
    const [item] = await run(t);
    equal(t.placed.length, 0);
    assert(/did not place a test call/.test(item.body), item.body);
  }
}));

test('preview, an unwired runner and a non-production deploy never call', () => db(async () => {
  process.env.MANAGER_LINE_NUMBER = LINE;
  const t = fakeTwilio();
  await run(t, { dry: true });
  equal(await count('manager_line_tests'), 0);
  await run(t, { dry: undefined });
  await query('DELETE FROM manager_line_tests');
  process.env.VERCEL_ENV = 'preview';
  await run(t);
  equal(t.placed.length, 0);
}));
