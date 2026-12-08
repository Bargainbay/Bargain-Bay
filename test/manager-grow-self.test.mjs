// The Manager looking at itself.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { setSetting, getSetting } from '../lib/settings.js';
import { ensureManagerSchema } from '../lib/manager-call.js';
import { ensureTrustSchema } from '../lib/manager-more-trust.js';
import { runToolVM, activeMandate } from '../lib/manager-mandate.js';
import { DISCOUNT_REASON } from '../lib/flat-discount.js';
import {
  runToolGH, precheckGH, readBackGH, disabledToolsGH, canDisableGH, practiceDay, lineCheckGH,
  questionOfTheDay, PLANS_GH, JOBS_GH, repeatsIn
} from '../lib/manager-grow-self.js';

suite('manager — looking at itself');

const now = new Date('2026-12-20T15:00:00Z');
const ctx = { caller: 'Owner', now };
async function db(fn) { const { client, done } = await withTestDb(); try { await fn(client); } finally { done(); } }
const unit = (sku, price, cost) => query(`INSERT INTO products (sku, make, model, title, category, condition, price, cost, active) VALUES ($1,'LG','M','LG fridge','Refrigerator','New Open Box',$2,$3,true)`, [sku, price, cost]);
const ask = (sku, amount) => query(
  `INSERT INTO invoice_approval_requests (requested_by, requested_name, payload, payload_hash, reason, customer, total) VALUES ('rep@x.ca','Rep',$1::jsonb,$2,$3,'Pat',$4)`,
  [JSON.stringify({ name: 'Pat', items: [{ kind: 'unit', sku, description: 'LG fridge', amount }], addHst: true }), `${sku}${amount}`, `${DISCOUNT_REASON}: x`, amount]);
async function snapshot() {
  const { rows } = await query(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`);
  const out = {};
  for (const { t } of rows) {
    const r = await query(`SELECT count(*)::int AS n, COALESCE(md5(string_agg(x::text, ',' ORDER BY x::text)),'') AS h FROM "${t}" x`);
    if (r.rows[0].n) out[t] = `${r.rows[0].n}:${r.rows[0].h}`;
  }
  return out;
}

test('only the owner', () => db(async () => {
  for (const caller of ['Ravi', undefined]) {
    assert((await runToolGH('self_check', { report: 'calls' }, { caller })).error);
    assert((await runToolGH('self_set', { action: 'tool_off', tool: 'stale_stock' }, { caller })).error);
    assert((await precheckGH('self_set', { action: 'tool_off', tool: 'stale_stock' }, { caller })).error);
  }
}));

test('calls are marked from what was recorded', () => db(async () => {
  await ensureManagerSchema(); await ensureTrustSchema();
  const log = [{ role: 'user', content: 'who owes us money today' }, { role: 'assistant', content: 'x' }, { role: 'user', content: 'who owes us money today?' }];
  equal(repeatsIn(log), 1);
  const { rows: [c] } = await query(`INSERT INTO manager_calls (trigger, status, turns, log, answered_at, started_at) VALUES ('inbound','answered',2,$1::jsonb,$2,$2) RETURNING id`, [JSON.stringify(log), now.toISOString()]);
  await query(`INSERT INTO manager_corrections (call_id, words) VALUES ($1,'that is wrong')`, [c.id]);
  await query(`INSERT INTO manager_tool_misses (call_id, tool, why) VALUES ($1,'find_unit','boom')`, [c.id]);
  const r = await runToolGH('self_check', { report: 'calls' }, ctx);
  assert(r.headline.includes('average 65'), r.headline);
  assert(r.rows[0].includes('find unit failed') && r.rows[0].includes('ask again'), r.rows[0]);
}));

test('cost is only recorded bills, and time saved says it is an estimate', () => db(async () => {
  const empty = await runToolGH('self_check', { report: 'cost' }, ctx);
  assert(empty.headline.includes('no AI or phone bill'), empty.headline);
  await (await import('../lib/finance.js')).ensureFinanceSchema();
  await query(`INSERT INTO expenses (incurred_on, vendor, amount) VALUES ('2026-12-03','Twilio',20), ('2026-12-04','Hydro',500)`);
  const r = await runToolGH('self_check', { report: 'cost' }, ctx);
  assert(r.headline.includes('20') && !r.headline.includes('520'), r.headline);
  assert(r.note.includes('ESTIMATE') && r.note.includes('3 minutes'), r.note);
}));

test('unused abilities are proposed, switched off and on, and the safety ones never', () => db(async () => {
  await ensureManagerSchema();
  const tools = ['stale_stock', 'find_unit', 'end_call', 'vacation_set', 'decide_approval'];
  const log = JSON.stringify([{ role: 'assistant', content: [{ type: 'tool_use', name: 'find_unit' }] }]);
  for (let i = 0; i < 5; i++) await query(`INSERT INTO manager_calls (trigger, log, started_at) VALUES ('inbound',$1::jsonb,$2)`, [log, now.toISOString()]);
  const c = { ...ctx, tools };
  equal((await runToolGH('self_check', { report: 'unused' }, c)).tools, ['stale_stock']);
  for (const t of ['end_call', 'vacation', 'vacation_set', 'stand_in_decide', 'trust_act', 'decide_approval', 'confirm_door_money', 'self_set']) {
    assert(!canDisableGH(t), t);
    assert((await precheckGH('self_set', { action: 'tool_off', tool: t }, c)).error, t);
  }
  const off = { action: 'tool_off', tool: 'stale_stock' };
  assert((await readBackGH('self_set', off, c)).includes('switch off stale stock'));
  await runToolGH('self_set', off, { ...c, dry: true });
  equal((await disabledToolsGH()).size, 0);
  await runToolGH('self_set', off, c);
  equal([...await disabledToolsGH()], ['stale_stock']);
  // A hand-edited setting cannot take the end of a call away.
  await setSetting('manager_gh_tools_off', { end_call: 'x', stale_stock: 'x' });
  equal([...await disabledToolsGH()], ['stale_stock']);
  await runToolGH('self_set', { action: 'tool_on', tool: 'stale_stock' }, c);
  equal([...await disabledToolsGH()], []);
}));

test('practice day shows the decisions, matches the real dry run, and writes and sends nothing', () => db(async () => {
  await unit('A1', 1000, 400); await unit('B2', 1000, 400);
  await ask('A1', 850); await ask('B2', 700);
  const real = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async () => { fetched += 1; throw new Error('nothing may be sent'); };
  try {
    const input = { report: 'practice_day', discount: 200, daily_total: 500, chase_invoices: true, move_work: true, reprice_stock: true };
    await runToolGH('self_check', input, ctx);            // lets any table be created
    const before = await snapshot();
    const r = await runToolGH('self_check', input, ctx);
    equal(await snapshot(), before);
    equal(fetched, 0);
    equal(await activeMandate(now), null);
    equal((await query('SELECT count(*)::int AS n FROM manager_mandates')).rows[0].n, 0);
    assert(r.headline.startsWith('Practice only'), r.headline);
    // No tracker credentials here, and it says so rather than reporting no slow stock.
    equal(r.could_not_check, ['slow stock']);
    const mine = (await practiceDay(input, { now })).rows.filter((x) => x.area === 'discounts').map((x) => x.would);
    equal(mine, ['do', 'hold']);
    // Under a real mandate the existing dry run agrees.
    await runToolVM('vacation_set', { action: 'start', from: '2026-12-20', to: '2026-12-27', discount: 200, daily_total: 500 }, ctx);
    equal((await practiceDay(input, { now })).real.map((x) => x.status), ['would_do', 'would_hold']);
    equal((await query(`SELECT count(*)::int AS n FROM manager_alone`)).rows[0].n, 0);
  } finally { globalThis.fetch = real; }
}));

test('one question a day, and a skipped or answered one is not asked', () => db(async () => {
  const first = await questionOfTheDay(now);
  assert(first.gap && first.open >= 10, String(first.open));
  equal((await runToolGH('self_check', { report: 'question' }, ctx)).key, first.gap.key);
  assert((await questionOfTheDay(new Date(now.getTime() + 86400_000))).gap.key !== first.gap.key);
  await runToolGH('self_set', { action: 'skip_question', key: first.gap.key }, ctx);
  equal((await questionOfTheDay(now)).open, first.open - 1);
  const [msg] = await PLANS_GH.gh_question({ now, dry: true });
  equal([msg.channel, msg.severe], ['owner', false]);
  assert(Object.values(JOBS_GH).every((j) => j.defaultOn === false));
  assert(await getSetting('manager_gh_skipped_questions', null));
}));

test('the line check only reads, never places a call, and says what is wrong', () => db(async () => {
  const base = 'https://example.test';
  const seen = [];
  const env = { TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't' };
  const world = (voiceUrl, status = 403) => async (url, opts = {}) => {
    seen.push(`${opts.method || 'GET'} ${url}`);
    return url.includes('api.twilio.com')
      ? { ok: true, status: 200, json: async () => ({ incoming_phone_numbers: [{ voice_url: voiceUrl, voice_method: 'POST' }] }) }
      : { ok: false, status };
  };
  const health = async () => [];
  const good = await lineCheckGH({ env, base, health, fetchImpl: world(`${base}/api/manager/inbound`) });
  equal(good.problems, []);
  assert(!seen.some((s) => s.includes('/Calls') || (s.startsWith('POST') && s.includes('twilio'))), seen.join());
  const bad = await lineCheckGH({ env, base, health, fetchImpl: world('https://other.test/api/manager/inbound', 500) });
  equal(bad.problems.length, 2);
  const [mail] = await PLANS_GH.gh_line_check({ now, line: { env, base, health, fetchImpl: world('https://x.test/nothing') } });
  equal(mail.channel, 'email');
}));
