// The Manager standing in for the day: open it, runs, cover, stalled work, the
// close, a broken truck, an injury, an outage and the second person.
// No network: email, texts and the website check are passed in or stubbed.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createJob, ensureJobSchema } from '../lib/jobs.js';
import { ensureShiftSchema } from '../lib/shifts.js';
import { assignTask } from '../lib/manager-chase.js';
import { runToolVM } from '../lib/manager-mandate.js';
import { ensureTeamSchema } from '../lib/manager-next-team.js';
import { torontoToday } from '../lib/constants.js';
import {
  TOOLS_VD, NAMES_VD, GATED_VD, JOBS_VD, PLANS_VD, AFTER_VD, runToolVD, readBackVD, precheckVD
} from '../lib/manager-vac-day.js';

suite('manager — standing in for the day');

const today = torontoToday();
// Mid-afternoon in Toronto, so morning windows have passed.
const NOW = new Date(`${today}T19:00:00Z`);
const mails = [];
const texts = [];
const log = [];
const said = async (...a) => { log.push(a); };
const mail = async (m) => { mails.push(m); return { ok: true }; };
const send = async (m) => { texts.push(m); return { ok: true }; };
const ctx = (extra = {}) => ({ caller: 'Owner', callId: 1, dept: 'gm', now: NOW, mail, send, fetch: async () => ({ ok: true, status: 200 }), ...extra });
const ask = (topic, input = {}, extra) => runToolVD('standin_day', { topic, ...input }, ctx(extra), said);
const act = (action, input = {}, extra) => runToolVD('standin_do', { action, ...input }, ctx(extra), said);
const all = async (sql, p) => (await query(sql, p)).rows;
const count = async (table) => Number((await all(`SELECT count(*) AS n FROM ${table}`))[0].n);

async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"status":"ZERO_RESULTS"}', { status: 200 });
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    await ensureShiftSchema();
    await ensureTeamSchema();
    mails.length = 0; texts.length = 0; log.length = 0;
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    done();
  }
}

const driver = async (name, phone = '4165550111') => (await all(
  `INSERT INTO users (email, password_hash, name, phone, is_driver) VALUES ($1,'x',$2,$3,true) RETURNING id`,
  [`${name.toLowerCase()}@example.com`, name, phone]))[0].id;
const clockIn = (userId) => query('INSERT INTO driver_shifts (user_id, started_at, driving) VALUES ($1,$2,true)', [userId, new Date(NOW.getTime() - 3600_000).toISOString()]);
const stop = (o = {}) => createJob({ address: '1 Main St', city: 'Ajax', customerName: 'Ann Lee', jobDate: today, windowStart: '09:00', windowEnd: '12:00', ...o });
const job = async (id) => (await all('SELECT job_number, driver_id, driver2_id, status FROM jobs WHERE id = $1', [id]))[0];
const idOf = (j) => j.id ?? j;
const off = (name) => query('INSERT INTO manager_absences (who, who_email, day) VALUES ($1,$2,$3::date)', [name, `${name.toLowerCase()}@example.com`, today]);
const vacation = (extra = {}) => runToolVM('vacation_set', { action: 'start', to: today, ...extra }, { caller: 'Owner', now: NOW });

test('shape: one read, one gated write, every job off by default and has a plan', () => {
  equal(TOOLS_VD.map((t) => t.name), ['standin_day', 'standin_do']);
  assert(NAMES_VD.has('standin_day') && GATED_VD.has('standin_do') && !GATED_VD.has('standin_day'));
  equal(Object.keys(JOBS_VD).sort(), Object.keys(PLANS_VD).sort());
  assert(Object.values(JOBS_VD).every((j) => j.defaultOn === true && j.audience !== 'customer'));
  assert(Object.keys(AFTER_VD).every((k) => JOBS_VD[k]));
});

test('opening the day names the gaps and what is due', () => db(async () => {
  const ray = await driver('Ray');
  const sam = await driver('Sam', '4165550112');
  await clockIn(sam);
  await off('Ray');
  await stop({ driverId: ray });
  await stop({});
  await assignTask({ who: 'Sam', title: 'Wash the truck', dueOn: today, send });
  const r = await ask('open_day');
  assert(/1 person in, 2 stops open, 1 task due, 2 gaps/.test(r.headline), r.headline);
  assert(r.rows.some((x) => x.includes('Ray is off') && x.includes('Sam')), r.rows.join('|'));
  assert(/no second person|Vacation mode is not on/i.test(r.second));
  const c = await ask('cover');
  assert(c.rows[0].includes('Ray is recorded off'), c.rows.join('|'));
}));

test('runs: assign_runs fills only the blanks, and a dry run writes nothing', () => db(async () => {
  const ray = await driver('Ray');
  const sam = await driver('Sam');
  await clockIn(sam);
  const mine = idOf(await stop({ driverId: ray }));
  const loose = idOf(await stop({}));
  assert(/Sam/.test(await readBackVD('standin_do', { action: 'assign_runs' }, ctx())));
  const dry = await act('assign_runs', {}, { dry: true });
  assert(dry.said.startsWith('I would'), JSON.stringify(dry));
  equal((await job(loose)).driver_id, null);
  const r = await act('assign_runs');
  assert(r.ok, JSON.stringify(r));
  equal((await job(loose)).driver_id, sam);
  equal((await job(mine)).driver_id, ray);
  assert((await ask('runs')).headline.includes('0 with no driver'));
  assert((await precheckVD('standin_do', { action: 'assign_runs' }, ctx())).error);
}));

test('move_run moves unstarted stops only and tells no customer', () => db(async () => {
  const ray = await driver('Ray');
  const sam = await driver('Sam');
  const a = idOf(await stop({ driverId: ray, driver2Id: sam }));
  const b = idOf(await stop({ driverId: ray }));
  await query(`UPDATE jobs SET status = 'arrived' WHERE id = $1`, [b]);
  const r = await act('move_run', { driver: 'Ray', to: 'Sam' });
  assert(r.ok && /Customers have not been told/.test(r.said), JSON.stringify(r));
  equal(await job(a).then((j) => [j.driver_id, j.driver2_id]), [sam, null]);
  equal((await job(b)).driver_id, ray);
  equal(mails.length + texts.length, 0);
  assert((await act('move_run', { driver: 'Ray' })).error);
}));

test('stalled tasks can be chased and reassigned', () => db(async () => {
  await driver('Ray');
  await driver('Sam', '4165550112');
  const t = await assignTask({ who: 'Ray', title: 'Return the dolly', dueOn: '2020-01-01', send });
  assert((await ask('stalled')).rows[0].includes('Return the dolly'));
  assert((await act('chase_task', { id: t.id })).ok);
  equal(texts.length, 1);
  assert((await act('reassign_task', { id: t.id, who: 'Sam' })).ok);
  equal((await all('SELECT owner_name FROM manager_tasks'))[0].owner_name, 'Sam');
  assert((await act('chase_task', { id: 999 })).error);
}));

test('closing the day counts cash against the door reports and gives loose ends an owner', () => db(async () => {
  const ray = await driver('Ray');
  const j = idOf(await stop({ driverId: ray }));
  await query(`INSERT INTO job_collections (job_id, amount, method, collected_at) VALUES ($1, 100, 'cash', $2)`, [j, NOW.toISOString()]);
  const before = await ask('close_day');
  assert(before.headline.includes('$100'), before.headline);
  await act('close_day', { cash_counted: 80, who: 'Ray' }, { dry: true });
  equal(await count('manager_vd_closes'), 0);
  const r = await act('close_day', { cash_counted: 80, who: 'Ray' });
  assert(r.ok && /SHORT/.test(r.said), JSON.stringify(r));
  const tasks = await count('manager_tasks');
  assert(tasks >= 2, String(tasks));
  await act('close_day', { who: 'Ray' });
  equal(await count('manager_tasks'), tasks);
  equal(Number((await all('SELECT cash_counted FROM manager_vd_closes'))[0].cash_counted), 80);
  equal((await all('SELECT status FROM job_collections'))[0].status, 'pending');
}));

test('a breakdown invents no company, records it and tells the office and the second', () => db(async () => {
  const ray = await driver('Ray');
  await driver('Sam', '4165550112');
  await stop({ driverId: ray });
  await vacation({ second: 'Sam' });
  const r = await ask('breakdown', { driver: 'Ray' });
  assert(r.contacts.every((c) => c.endsWith('nothing on record')), r.contacts.join('|'));
  assert(/1 open stop/.test(r.headline));
  assert((await act('set_contact', { role: 'rental', name: 'Acme Rentals' }, { caller: 'Sam' })).error);
  assert((await act('set_contact', { role: 'rental', name: 'Acme Rentals' })).ok);
  assert((await ask('breakdown')).contacts.some((c) => c.includes('Acme Rentals')));
  const done = await act('report_breakdown', { driver: 'Ray', what: 'flat tire', where: 'Hwy 401' });
  assert(done.ok, JSON.stringify(done));
  equal(mails.length, 1);
  equal(texts.length, 1);
  equal((await all('SELECT kind FROM manager_vd_events'))[0].kind, 'breakdown');
}));

test('an injury gets the steps, is recorded and takes added notes', () => db(async () => {
  const s = await ask('incident', { kind: 'injury' });
  assert(s.rows[0].includes('911') && s.rows.some((x) => x.includes('WSIB')));
  await act('log_incident', { kind: 'injury', who: 'Ray', what: 'cut his hand' }, { dry: true });
  equal(await count('manager_vd_events'), 0);
  equal(mails.length, 0);
  const r = await act('log_incident', { kind: 'injury', who: 'Ray', what: 'cut his hand' });
  assert(r.ok && /second person not texted/.test(r.said), JSON.stringify(r));
  const [{ id }] = await all('SELECT id FROM manager_vd_events');
  assert((await act('add_note', { id, what: 'went to the clinic' })).ok);
  equal(await count('manager_vd_notes'), 1);
}));

test('an outage is checked, gets a backup process, and can be closed', () => db(async () => {
  const r = await ask('outage', { system: 'website' }, { fetch: async () => { throw new Error('down'); } });
  assert(r.headline.includes('down') && r.backup.length > 1, JSON.stringify(r));
  assert((await ask('outage')).rows.length === 3);
  assert((await act('log_outage', { system: 'phones', what: 'no dial tone' })).ok);
  assert((await act('outage_over', { system: 'phones' })).ok);
  assert((await all('SELECT closed_at FROM manager_vd_events'))[0].closed_at);
}));

test('the second person is named, or it says there is none', () => db(async () => {
  assert(/not on/i.test((await ask('reach')).headline));
  assert((await act('tell_second', { message: 'call me' })).error);
  await driver('Sam');
  await vacation({ second: 'Sam' });
  assert((await ask('reach')).headline.includes('Sam'));
  assert((await act('tell_second', { message: 'call me' })).ok);
  equal(texts[0].to.name, 'Sam');
}));

test('jobs do nothing unless vacation is on, and move nothing without move_work', () => db(async () => {
  const ray = await driver('Ray');
  const sam = await driver('Sam');
  await clockIn(sam);
  await off('Ray');
  const theirs = idOf(await stop({ driverId: ray }));
  const loose = idOf(await stop({ windowStart: '13:00', windowEnd: '16:00' }));
  for (const [k, plan] of Object.entries(PLANS_VD)) equal(await plan({ now: NOW }), [], k);
  await vacation({});
  equal(await PLANS_VD.vd_assign_runs({ now: NOW }), []);
  equal(await PLANS_VD.vd_cover({ now: NOW }), []);
  equal((await PLANS_VD.vd_open_day({ now: NOW })).length, 1, 'open');
  equal((await PLANS_VD.vd_stalled({ now: NOW })).length, 1, 'stalled');
  equal((await PLANS_VD.vd_close_day({ now: NOW })).length, 1, 'close');
  equal((await job(theirs)).driver_id, ray);
  equal((await job(loose)).driver_id, null);

  await runToolVM('vacation_set', { action: 'change', move_work: true }, { caller: 'Owner', now: NOW });
  equal((await PLANS_VD.vd_cover({ now: NOW, dry: true })).length, 1, 'cover dry');
  equal((await PLANS_VD.vd_assign_runs({ now: NOW, dry: true })).length, 1, 'assign dry');
  equal((await job(theirs)).driver_id, ray);
  equal((await job(loose)).driver_id, null);

  const [c] = await PLANS_VD.vd_cover({ now: NOW });
  assert(c.body.includes('No customer was told'), c.body);
  equal((await job(theirs)).driver_id, sam);
  equal((await PLANS_VD.vd_assign_runs({ now: NOW })).length, 1, 'assign');
  equal((await job(loose)).driver_id, sam);
}));
