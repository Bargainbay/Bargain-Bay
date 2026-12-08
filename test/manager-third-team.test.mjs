// A sick call reshuffled, clock reminders, a first day, written procedures, top
// three, hours against stops, where a number came from, and a texted list.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { ensureShiftSchema } from '../lib/shifts.js';
import { ensureManagerSchema } from '../lib/manager-call.js';
import { ensureTaskSchema } from '../lib/manager-chase.js';
import { appendToPlaybook } from '../lib/playbook.js';
import { torontoToday } from '../lib/constants.js';
import {
  TOOLS_TV, NAMES_TV, GATED_TV, JOBS_TV, PLANS_TV, AFTER_TV, runToolTV, readBackTV, precheckTV, ensureThirdTeamSchema
} from '../lib/manager-third-team.js';

suite('manager — the crew, third set');

const today = torontoToday();
const day = (d) => new Date(Date.parse(`${today}T12:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);
const log = [];
const said = async (...a) => { log.push(a); };
const staffTexts = [];
const ownTexts = [];
const sendStaff = async (m) => { staffTexts.push(m); return { ok: true }; };
const send = async (m) => { ownTexts.push(m); return { ok: true }; };
const ctx = (extra = {}) => ({ callId: 1, caller: 'Owner', sendStaff, send, ...extra });
const help = (report, input = {}, extra = {}) => runToolTV('crew_help', { report, ...input }, ctx(extra), said);
const act = (input, extra = {}) => runToolTV('crew_action', input, ctx(extra), said);
const one = async (sql, p) => (await query(sql, p)).rows[0];
const count = async (t, where = '') => (await one(`SELECT count(*)::int AS n FROM ${t} ${where}`)).n;

async function db(fn) {
  const realFetch = globalThis.fetch;
  const callersWas = process.env.MANAGER_CALLERS;
  process.env.MANAGER_CALLERS = 'Owner:4165550100';
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    await ensureShiftSchema();
    await ensureManagerSchema();
    await ensureTaskSchema();
    await ensureThirdTeamSchema();
    log.length = 0; staffTexts.length = 0; ownTexts.length = 0;
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    if (callersWas === undefined) delete process.env.MANAGER_CALLERS; else process.env.MANAGER_CALLERS = callersWas;
    done();
  }
}

let phones = 0;
const phone = () => `416555${String(1000 + (phones += 1))}`;
const driver = async (name) => (await one(
  `INSERT INTO users (name, email, password_hash, is_driver, phone, hourly_rate) VALUES ($1,$2,'x',true,$3,20) RETURNING id`,
  [name, `${name.toLowerCase()}@drivers.test`, phone()])).id;
const employee = async (name) => (await one(
  'INSERT INTO employees (name, email, hourly_rate, phone) VALUES ($1,$2,20,$3) RETURNING id', [name, `${name.toLowerCase()}@staff.test`, phone()])).id;
const stop = async (number, driverId, date, extra = {}) => (await one(
  `INSERT INTO jobs (job_number, type, status, customer_name, city, job_date, driver_id, driver2_id, time_in, time_out, window_start, window_end)
   VALUES ($1,'delivery',$2,'Smith','Ajax',$3::date,$4,$5,$6,$7,$8,$9) RETURNING id`,
  [number, extra.status || 'scheduled', date, driverId, extra.second || null, extra.in || null, extra.out || null, extra.ws || null, extra.we || null])).id;
const crewOf = (n) => one('SELECT driver_id, driver2_id, job_date::text AS d FROM jobs WHERE job_number = $1', [n]);
const staffShift = (id, from, to) => query('INSERT INTO staff_shifts (employee_id, started_at, ended_at, rate) VALUES ($1,$2,$3,20)', [id, from, to]);
const driverShift = (id, from, to) => query('INSERT INTO driver_shifts (user_id, started_at, ended_at) VALUES ($1,$2,$3)', [id, from, to]);
const ago = (h) => new Date(Date.now() - h * 3600_000).toISOString();
const newCall = async (extra = {}) => {
  await query(
    `INSERT INTO manager_calls (id, to_number, trigger, caller, log, turns, issues) VALUES ($1,$2,'cron','Owner',$3::jsonb,1,$4::jsonb)`,
    [extra.id || 1, extra.to || '+14165550100', JSON.stringify(extra.log || []), JSON.stringify({ list: [] })]);
  await query(`SELECT setval(pg_get_serial_sequence('manager_calls','id'), (SELECT max(id) FROM manager_calls))`);
};

test('two tools, one gated, every job off with a plan', () => {
  equal([...NAMES_TV], ['crew_help', 'crew_action']);
  equal([...GATED_TV], ['crew_action']);
  equal(Object.keys(JOBS_TV), Object.keys(PLANS_TV));
  for (const j of Object.values(JOBS_TV)) { equal(j.defaultOn, false); assert(j.audience !== 'customer'); }
  for (const t of TOOLS_TV) assert(t.description.length < 300, `${t.name} ${t.description.length}`);
  assert(AFTER_TV.clock_reminder && AFTER_TV.morning_top_three);
});

test('everything answers on an empty database', () => db(async () => {
  await newCall();
  for (const r of ['still_clocked_in', 'top_three', 'hours_check', 'sources', 'texted_list']) {
    const out = await help(r);
    assert(out.headline && Array.isArray(out.rows), `${r}: ${JSON.stringify(out)}`);
  }
  for (const p of Object.values(PLANS_TV)) equal(await p({}), []);
}));

test('a sick call: proposed, read back change by change, then done; dry changes nothing', () => db(async () => {
  const ardy = await driver('Ardy');
  const ruban = await driver('Ruban');
  const kowsi = await driver('Kowsi');
  await stop('RS-1', ardy, day(1), { second: ruban, ws: '09:00', we: '11:00' });
  await stop('RS-2', ardy, day(1), { ws: '13:00', we: '15:00' });
  await stop('RS-3', ruban, day(1), { ws: '13:00', we: '15:00' });
  const plan = await help('reshuffle', { who: 'Ardy', day: day(1) });
  equal(plan.moves, [{ stop: 'RS-1', driver: 'Ruban' }, { stop: 'RS-2', driver: 'Kowsi' }]);
  const input = { action: 'reshuffle', who: 'Ardy', day: day(1), moves: plan.moves };
  const back = await readBackTV('crew_action', input);
  assert(/2 changes/.test(back) && /RS-1/.test(back) && /RS-2/.test(back) && /Kowsi drives instead of Ardy/.test(back), back);

  const dry = await act(input, { dry: true });
  assert(dry.ok && /practice/.test(dry.said));
  equal((await crewOf('RS-2')).driver_id, ardy);
  equal(log.length, 0);

  const done = await act(input);
  assert(done.ok, JSON.stringify(done));
  equal(await crewOf('RS-1'), { driver_id: ruban, driver2_id: null, d: day(1) });
  equal((await crewOf('RS-2')).driver_id, kowsi);
  equal(await count('manager_absences'), 1);
}));

test('one bad move changes nothing at all, and the stops left behind are named', () => db(async () => {
  const ardy = await driver('Ardy');
  await driver('Ruban');
  await stop('RS-1', ardy, today);
  await stop('RS-2', ardy, today);
  const bad = { action: 'reshuffle', who: 'Ardy', moves: [{ stop: 'RS-1', driver: 'Ruban' }, { stop: 'RS-9', driver: 'Ruban' }] };
  assert((await precheckTV('crew_action', bad)).error);
  assert((await act(bad)).error);
  equal((await crewOf('RS-1')).driver_id, ardy);
  equal(await count('manager_absences').catch(() => 0), 0);
  assert(/Still on Ardy after this: RS-2/.test(await readBackTV('crew_action', { ...bad, moves: [bad.moves[0]] })));
  const moved = await act({ action: 'reshuffle', who: 'Ardy', moves: [{ stop: 'RS-2', day: day(2) }] });
  assert(moved.ok, JSON.stringify(moved));
  equal(await crewOf('RS-2'), { driver_id: null, driver2_id: null, d: day(2) });
}));

test('clock reminders: staff numbers only, once, and not under eight hours', () => db(async () => {
  const nick = await employee('Nick');
  const sam = await employee('Sam');
  await staffShift(nick, ago(10), null);
  await staffShift(sam, ago(2), null);
  const back = await readBackTV('crew_action', { action: 'remind_clocked_in' });
  assert(/Nick/.test(back) && !/Sam/.test(back), back);
  assert((await act({ action: 'remind_clocked_in' }, { dry: true })).ok);
  equal(staffTexts.length, 0);
  const r = await act({ action: 'remind_clocked_in' });
  assert(r.ok, JSON.stringify(r));
  equal(staffTexts.length, 1);
  equal(staffTexts[0].nudge, 'shift_open');
  const items = await PLANS_TV.clock_reminder({});
  equal(items.length, 1);
  await AFTER_TV.clock_reminder(items[0]);
  equal(await PLANS_TV.clock_reminder({}), []);
  assert(/already reminded/.test((await act({ action: 'remind_clocked_in' })).error));
}));

test('a new driver: what is left to do, and the steps by text', () => db(async () => {
  await driver('Newbie');
  const r = await help('first_day', { who: 'newbie' });
  assert(r.rows.some((x) => /never opened/.test(x)), JSON.stringify(r));
  equal(r.steps.length, 8);
  assert((await act({ action: 'text_first_day', who: 'Newbie' })).ok);
  assert(/1\. Sign in/.test(staffTexts[0].body) && staffTexts[0].body.length <= 1500, String(staffTexts[0].body.length));
  assert(/not set up/.test((await help('first_day', { who: 'Nobody' })).error));
}));

test('how-to says only what is written, and says when nothing is', () => db(async () => {
  await appendToPlaybook('Damaged unit found on delivery: photograph it and ring dispatch before unloading.', 'delivery_dispatch');
  const yes = await help('how_to', { question: 'what do we do with a damaged unit on delivery?' });
  assert(yes.rows.some((x) => /delivery playbook: .*photograph it/.test(x)), JSON.stringify(yes));
  const no = await help('how_to', { question: 'how do we order uniforms?' });
  equal(no.headline, 'There is no written procedure for that.');
  equal(no.rows, []);
}));

test('top three: ordered, capped, and texted once a day', () => db(async () => {
  const ardy = await driver('Ardy');
  await stop('RS-1', ardy, today);
  for (const t of ['one', 'two', 'three']) {
    await query(`INSERT INTO manager_tasks (title, owner_name, owner_email, due_on, status) VALUES ($1,'Ardy','ardy@drivers.test',$2::date,'open')`, [t, day(-1)]);
  }
  const r = await help('top_three');
  assert(/^Ardy: Run 1 stop.*one.*two/.test(r.rows[0]) && !/three/.test(r.rows[0]), r.rows[0]);
  const items = await PLANS_TV.morning_top_three({});
  equal(items.length, 1);
  await AFTER_TV.morning_top_three(items[0]);
  equal(await PLANS_TV.morning_top_three({}), []);
  assert(/already sent/.test((await act({ action: 'send_top_three' })).error));
}));

test('hours against stops: a stop with no shift, a forgotten clock-out', () => db(async () => {
  const ardy = await driver('Ardy');
  const ruban = await driver('Ruban');
  const d = day(-1);
  await stop('RS-1', ardy, d, { status: 'done', in: `${d}T15:00:00Z`, out: `${d}T16:00:00Z` });
  await stop('RS-2', ruban, d, { status: 'done', in: `${d}T14:00:00Z`, out: `${d}T15:00:00Z` });
  await driverShift(ruban, `${d}T17:00:00Z`, `${d}T20:00:00Z`);
  const nick = await employee('Nick');
  await staffShift(nick, `${d}T13:00:00Z`, null);
  const r = await help('hours_check', { week: d });
  const text = r.rows.join(' | ');
  assert(/Ardy.*no shift clocked/.test(text), text);
  assert(/Ruban.*before clocking in/.test(text), text);
  assert(/Nick.*never clocked out/.test(text), text);
  equal(await count('staff_shifts', 'WHERE ended_at IS NULL'), 1);
}));

test('where a number came from: the record in the stored lookup, or no record', () => db(async () => {
  await newCall({
    log: [
      { role: 'user', content: 'what does Smith owe' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'find_invoice', input: { who: 'Smith' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: JSON.stringify({ invoices: [{ number: 'INV-1', balance: 1250 }] }) }] },
      { role: 'assistant', content: 'Smith owes $1,250 on INV-1, and $999 elsewhere.' }
    ]
  });
  const r = await help('sources');
  assert(r.rows.some((x) => /\$1,250.*find invoice lookup.*INV-1/.test(x)), JSON.stringify(r));
  equal(r.noRecordFor, ['$999']);
}));

test('a numbered list goes to his own recorded number and a reply can find it', () => db(async () => {
  await newCall();
  const input = { action: 'text_my_list', items: ['Ring Smith', 'Confirm the truck'] };
  assert((await act(input, { dry: true })).ok);
  equal(ownTexts.length, 0);
  equal(await count('manager_text_lists'), 0);
  const r = await act(input);
  assert(r.ok, JSON.stringify(r));
  equal(ownTexts[0].to, '+14165550100');
  assert(/1\. Ring Smith\n2\. Confirm the truck\nReply with a number/.test(ownTexts[0].body), ownTexts[0].body);
  const thread = await one(`SELECT log, caller FROM manager_calls WHERE trigger = 'text'`);
  equal(thread.caller, 'Owner');
  assert(/Confirm the truck/.test(thread.log[1].content));
  assert(/Number 2: Confirm the truck/.test((await help('texted_list', { number: 2 })).headline));

  await newCall({ id: 99, to: '+14165559999' });
  assert(/recorded number/.test((await act(input, { callId: 99 })).error));
  equal(ownTexts.length, 1);
  assert(/owner's line/.test((await act(input, { caller: 'staff:Bob' })).error));
}));
