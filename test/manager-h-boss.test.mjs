// His time and the Manager itself: batch, never twice, parked, failures, dev notes, cost.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { torontoToday } from '../lib/constants.js';
import {
  TOOLS, NAMES, GATED, JOBS, PLANS, IDEAS, RULES, run, readBack, precheck, plainFailure, groupNotes,
  noteUsageBoss, hearThumbBoss, checkConnections
} from '../lib/manager-h-boss.js';
import { kept } from '../lib/manager-hundred-store.js';

suite('manager — his time and itself');

const today = torontoToday();
const owner = { callId: 1, caller: 'Owner' };
const look = (report, extra = {}, ctx = {}) => run('boss_look', { report, ...extra }, { ...owner, ...ctx });
const act = (input, extra = {}) => run('boss_do', input, { ...owner, ...extra });
const one = async (sql, p) => (await query(sql, p)).rows[0];

async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  const { done } = await withTestDb();
  try { await fn(); }
  finally { globalThis.fetch = realFetch; done(); }
}

// Six approved posts and one waiting, plus one reseller application.
async function seed() {
  for (let i = 0; i < 6; i++) {
    await query(`INSERT INTO marketing_posts (brand, channel, title, status) VALUES ('bb','instagram',$1,'approved')`, [`Old ${i}`]);
  }
  await query(`INSERT INTO marketing_posts (brand, channel, title) VALUES ('bb','instagram','Fridge week')`);
  await query(`INSERT INTO users (email, name, password_hash, member_status, member_requested_at) VALUES ('r@example.com','Test Trader','x','pending', now())`);
}

async function sale(cost) {
  const o = await one(`INSERT INTO orders (order_number, email, name, subtotal, hst, total, status)
    VALUES ($1,'c@example.com','Test Buyer',100,13,113,'confirmed') RETURNING id`, [`BB-${Math.round(Math.random() * 1e6)}`]);
  await query(`INSERT INTO order_items (order_id, sku, title, price, cost) VALUES ($1,'T-1','Range',100,$2)`, [o.id, cost]);
}

test('two tools, one gated, every job off with a plan, all twenty ideas', () => {
  equal(TOOLS.map((t) => t.name), ['boss_look', 'boss_do']);
  assert(NAMES.has('boss_look') && GATED.has('boss_do') && GATED.size === 1);
  for (const [k, j] of Object.entries(JOBS)) { assert(k.startsWith('h-boss_') && PLANS[k], k); equal(j.defaultOn, false, k); }
  equal(Object.keys(IDEAS).map(Number), Array.from({ length: 20 }, (_, i) => 81 + i));
  assert(RULES.includes('one sentence') && RULES.includes('boss_look asked'));
});

test('batch gives a pick and a no-reply line, and a rule is only offered', () => db(async () => {
  await seed();
  const b = await look('batch');
  equal(b.queue.length, 2);
  assert(/nothing changes/.test(b.say), b.say);
  assert(b.rows.some((r) => /yes \(you said yes to 6 of the last 6/.test(r)), b.rows.join('|'));
  assert(b.rows.some((r) => /my rule of thumb/.test(r)), b.rows.join('|'));
  const p = await look('patterns');
  assert(/instagram posts: yes 6/.test(p.rows[0]), p.rows.join('|'));
  equal((await one(`SELECT status FROM marketing_posts WHERE title = 'Fridge week'`)).status, 'pending');
  await act({ action: 'stop_suggesting', what: 'instagram posts' });
  equal((await look('patterns')).rows, []);
  equal((await look('refused')).rows, ['instagram posts']);
  await act({ action: 'suggest_again', what: 'instagram posts' });
  equal((await look('refused')).rows, []);
}));

test('an answer is remembered so it is not asked again', () => db(async () => {
  equal((await look('asked', { q: 'open on Sunday in December?' })).already, false);
  await act({ action: 'answered', question: 'Do we open on Sunday in December?', answer: 'Yes, noon to five' });
  const r = await look('asked', { q: 'open on Sunday in December?' });
  equal(r.already, true);
  assert(/noon to five/.test(r.rows[0]));
}));

test('not this week leaves the batch and comes back on the day', () => db(async () => {
  await seed();
  const said = [];
  const r = await run('boss_do', { action: 'not_this_week', what: 'reseller' }, owner, async (...a) => said.push(a));
  assert(/parked until/.test(r.said), r.said);
  equal(said.length, 1);
  equal((await look('batch')).queue.length, 1);
  equal((await look('later')).rows.length, 1);
  equal(await PLANS['h-boss_back']({ now: new Date() }), []);
  const due = await PLANS['h-boss_back']({ now: new Date(Date.now() + 8 * 86400_000) });
  equal(due.length, 1);
  await act({ action: 'bring_back', what: 'reseller' });
  equal((await look('batch')).queue.length, 2);
}));

test('the batch and the evening list mail each thing once', () => db(async () => {
  await seed();
  await query(`CREATE TABLE IF NOT EXISTS manager_auto_sends (job text NOT NULL, ref text NOT NULL, at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'claimed', sent_to text, body text, reason text, PRIMARY KEY (job, ref))`);
  const [am] = await PLANS['h-boss_batch_am']({});
  assert(/Fridge week/.test(am.body) && /My pick/.test(am.body));
  await query(`INSERT INTO manager_auto_sends (job, ref) VALUES ('h-boss_batch_am', $1)`, [am.ref]);
  equal(await PLANS['h-boss_batch_pm']({}), []);
  await act({ action: 'hold', what: 'Two photos are missing' });
  const [eve] = await PLANS['h-boss_evening']({});
  assert(/Two photos/.test(eve.body));
  await query(`INSERT INTO manager_auto_sends (job, ref) VALUES ('h-boss_evening', $1)`, [eve.ref]);
  equal(await PLANS['h-boss_evening']({}), []);
}));

test('money made today: profit for the owner only, missing cost named', () => db(async () => {
  assert(/No sales/.test((await look('today')).say));
  await sale(60); await sale(null);
  const mine = await look('today');
  assert(/\$200.*2 orders.*gross profit \$40.*1 unit with no cost/.test(mine.say), mine.say);
  const staff = await look('today', {}, { caller: 'Ravi' });
  assert(!/profit/.test(staff.say), staff.say);
  assert((await look('cost', {}, { caller: 'Ravi' })).error);
}));

test('failures are said in plain words with a fix', () => db(async () => {
  equal(plainFailure('relation "x" does not exist').fix, 'press Run schema migration on Operations');
  assert(/do not recognise/.test(plainFailure('zzz').why));
  await query(`CREATE TABLE IF NOT EXISTS manager_tool_misses (id serial PRIMARY KEY, call_id int, tool text NOT NULL, why text, at timestamptz NOT NULL DEFAULT now())`);
  await query(`INSERT INTO manager_tool_misses (tool, why) VALUES ('find_unit', 'fetch failed')`);
  const r = await look('failures');
  assert(/find unit: the other service did not answer\. Fix:/.test(r.rows[0]), r.rows.join('|'));
}));

test('developer notes are grouped and tidy closes only the repeats', () => db(async () => {
  for (const b of ['DEV: add a print button to invoices', 'DEV: add a print button on invoices', 'DEV: dark mode for drivers', 'Call the bank']) {
    await query('INSERT INTO manager_notes (body) VALUES ($1)', [b]);
  }
  equal(groupNotes([{ body: 'a print button' }, { body: 'print button' }]).length, 1);
  const r = await look('dev_notes');
  assert(/3 developer notes, 2 different things, 1 repeat/.test(r.say), r.say);
  assert(/close 1 repeated/.test(await readBack('boss_do', { action: 'dev_tidy' })));
  const dry = await act({ action: 'dev_tidy' }, { dry: true });
  assert(/^I would close/.test(dry.said));
  equal((await one('SELECT count(*)::int AS n FROM manager_notes WHERE done_at IS NULL')).n, 4);
  await act({ action: 'dev_tidy' });
  equal((await one('SELECT count(*)::int AS n FROM manager_notes WHERE done_at IS NULL')).n, 3);
  assert((await precheck('boss_do', { action: 'dev_tidy' }, owner)).error);
  assert((await precheck('boss_do', { action: 'hold', what: 'x' }, { caller: 'Ravi' })).error);
}));

test('a meeting has five items at most and starts with what changed', () => db(async () => {
  await seed();
  const first = await look('meeting');
  assert(first.rows.length <= 5 && /first meeting/.test(first.rows[0]), first.rows[0]);
  await act({ action: 'meeting_done' });
  await query(`UPDATE marketing_posts SET status = 'approved' WHERE title = 'Fridge week'`);
  await sale(60);
  // The test database clock can sit a few ms behind this process: date the sale clearly after the meeting.
  await query(`UPDATE orders SET created_at = now() + interval '5 seconds'`);
  const next = await look('meeting');
  assert(next.rows.length === 5 && /\$100.*1 of your questions closed, 0 new/.test(next.rows[0]), next.rows[0]);
}));

test('week, cost and thumbs report only what was recorded', () => db(async () => {
  assert(/no model use has been counted/.test((await look('cost')).say));
  await noteUsageBoss({ input_tokens: 1_000_000 });
  await noteUsageBoss({ output_tokens: 100_000 });
  assert(/US\$4\.50/.test((await look('cost')).say), (await look('cost')).say);
  equal(await hearThumbBoss({ id: 1, log: [] }, 'what time is it'), null);
  assert(await hearThumbBoss({ id: 1, log: [{ role: 'assistant', content: 'Six stops today.' }] }, 'thumbs down'));
  await act({ action: 'thumbs', rating: 'up' });
  const t = await look('thumbs');
  assert(/1 thumbs up and 1 down/.test(t.say) && /Six stops/.test(t.rows[0]), t.say);
  const w = await look('week');
  assert(/0 recorded tasks/.test(w.say) && /Money saved is not recorded/.test(w.note), w.say);
  const [mail] = await PLANS['h-boss_week']({});
  equal(mail.ref, today);
  equal((await kept('h-boss_thumb')).length, 2);
}));

test('connections are read-only GETs and only a fault is mailed', () => db(async () => {
  const env = { ANTHROPIC_API_KEY: 'k', RESEND_API_KEY: 'k', TWILIO_ACCOUNT_SID: 'AC0', TWILIO_AUTH_TOKEN: 't' };
  const methods = [];
  const fetchImpl = async (url, o) => {
    methods.push(o.method);
    if (url.includes('resend')) return { ok: false, status: 401, text: async () => 'restricted_api_key' };
    return { ok: !url.includes('twilio'), status: url.includes('twilio') ? 401 : 200, text: async () => '' };
  };
  const r = await checkConnections({ env, fetchImpl });
  assert(methods.length === 3 && methods.every((m) => m === 'GET'));
  assert(r.bad.length === 1 && /phone and texts/.test(r.bad[0]), r.bad.join('|'));
  assert(r.unchecked.some((u) => /only sends/.test(u)));
  equal((await PLANS['h-boss_connections']({ check: { env, fetchImpl } })).length, 1);
  equal(await PLANS['h-boss_connections']({ check: { env: {}, fetchImpl } }), []);
  const shown = await look('connections', {}, { check: { env, fetchImpl } });
  assert(/1 connection broken/.test(shown.say), shown.say);
}));
