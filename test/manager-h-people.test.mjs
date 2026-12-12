// Team and marketing ideas 61-80: the reports, each action's yes and dry path, and jobs off.
import { readFileSync } from 'node:fs';
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { ensureAssistantSchema } from '../lib/assistant/store.js';
import { marketingSnapshot } from '../lib/manager-marketing.js';
import { torontoToday } from '../lib/constants.js';
import { TOOLS, NAMES, GATED, JOBS, PLANS, AFTER, IDEAS, run, readBack, precheck, phoneAskAtClockIn } from '../lib/manager-h-people.js';

suite('manager — team and marketing (61-80)');

const NOW = new Date('2026-12-11T19:00:00Z'); // Friday 2pm in Toronto
const today = torontoToday(NOW);
const day = (d) => new Date(Date.parse(`${today}T12:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);
const owner = { callId: 1, caller: 'Owner', now: NOW };
const look = (report, extra = {}, ctx = {}) => run('people_look', { report, ...extra }, { ...owner, ...ctx });
const act = (input, extra = {}) => run('people_do', input, { ...owner, ...extra });
const one = async (sql, p) => (await query(sql, p)).rows[0];
const count = async (sql, p) => Number((await one(sql, p)).n);
const sent = [];
const sendStaff = async (m) => { sent.push(m); return { ok: true }; };

async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  const { done } = await withTestDb();
  const env = { SALES_EMAILS: process.env.SALES_EMAILS, MARKETING_REPORT_FOLDER_ID: process.env.MARKETING_REPORT_FOLDER_ID };
  process.env.SALES_EMAILS = 'sam@example.com';
  sent.length = 0;
  try { await ensureJobSchema(); await ensureAssistantSchema(); await fn(); }
  finally {
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    globalThis.fetch = realFetch; done();
  }
}

const employee = async (name, { email, phone = null, role = null, rate = 17 } = {}) =>
  (await one('INSERT INTO employees (email, name, phone, role_label, hourly_rate) VALUES ($1,$2,$3,$4,$5) RETURNING id', [email, name, phone, role, rate])).id;
const driver = async (name, email, phone) =>
  (await one(`INSERT INTO users (email, name, phone, password_hash, is_driver) VALUES ($1,$2,$3,'x',true) RETURNING id`, [email, name, phone])).id;
let seq = 0;
const stop = (driverId, date, status = 'done') => query(
  `INSERT INTO jobs (job_number, type, customer_name, address, job_date, status, driver_id) VALUES ($1,'delivery','A Customer','1 Main St',$2,$3,$4)`,
  [`RS-HP${seq += 1}`, date, status, driverId]);

test('two tools, one gated, every job off with a plan, all twenty ideas answered', () => {
  equal(TOOLS.map((t) => t.name), ['people_look', 'people_do']);
  equal([...NAMES], ['people_look', 'people_do']);
  equal([...GATED], ['people_do']);
  for (const [k, j] of Object.entries(JOBS)) { assert(k.startsWith('h-people_') && PLANS[k], k); equal(j.defaultOn, false, k); }
  equal(Object.keys(IDEAS).map(Number), Array.from({ length: 20 }, (_, i) => 61 + i));
  for (const i of Object.values(IDEAS)) {
    assert(i.note && i.use, 'note and use');
    if (i.how === 'report') assert(TOOLS[0].input_schema.properties.report.enum.includes(i.use), i.use);
    if (i.how === 'action') assert(TOOLS[1].input_schema.properties.action.enum.includes(i.use), i.use);
    if (i.how === 'job') assert(JOBS[i.use], i.use);
  }
});

test('a missing number is listed, asked for at clock-in, and saved only by the owner without touching the rate', () => db(async () => {
  const id = await employee('Kim Lee', { email: 'kim@example.com', rate: 18.5 });
  await employee('Sam Roe', { email: 'sam@example.com', phone: '4165550101' });
  await query('INSERT INTO staff_shifts (employee_id, started_at) VALUES ($1,$2)', [id, '2026-12-11T15:00:00Z']);
  equal((await look('no_phone')).rows, ['Kim Lee']);
  assert(await phoneAskAtClockIn({ email: 'kim@example.com' }));
  equal(await phoneAskAtClockIn({ email: 'sam@example.com' }), null);
  const [m] = await PLANS['h-people_ask_phone']({ now: NOW });
  equal(m.to, 'kim@example.com');

  const input = { action: 'save_phone', who: 'Kim', phone: '416-555-0102' };
  assert((await act(input, { caller: 'Ravi' })).error);
  assert(/^I would save/.test((await act(input, { dry: true })).said));
  equal((await one('SELECT phone FROM employees WHERE id = $1', [id])).phone, null);
  assert((await act(input)).ok);
  const e = await one('SELECT phone, hourly_rate::float AS r FROM employees WHERE id = $1', [id]);
  equal([e.phone, e.r], ['416-555-0102', 18.5]);
}));

test('a first-week checklist is texted on a yes and not on a dry run', () => db(async () => {
  await employee('Kim Lee', { email: 'kim@example.com', phone: '4165550102' });
  const input = { action: 'send_checklist', who: 'Kim', role: 'warehouse' };
  assert(/^I would text Kim Lee the 5-day warehouse/.test((await act(input, { dry: true, sendStaff })).said));
  equal(sent.length, 0);
  assert((await act(input, { sendStaff })).ok);
  assert(/Day 1:/.test(sent[0].body) && /Day 5:/.test(sent[0].body));
  assert(/warehouse first-week/.test(await readBack('people_do', input, owner)));
}));

test('sales cover: unknown until sales use the clock, then warns when nobody is in', () => db(async () => {
  const id = await employee('Sam Roe', { email: 'sam@example.com', phone: '4165550101' });
  assert(/two weeks/.test((await look('sales_cover')).say));
  equal(await PLANS['h-people_sales_cover']({ now: NOW }), []);
  await query('INSERT INTO staff_shifts (employee_id, started_at, ended_at) VALUES ($1,$2,$3)', [id, '2026-12-10T15:00:00Z', '2026-12-10T22:00:00Z']);
  assert(/nobody on sales/.test((await look('sales_cover')).say));
  equal((await PLANS['h-people_sales_cover']({ now: NOW })).length, 1);
  await query('INSERT INTO staff_shifts (employee_id, started_at) VALUES ($1,$2)', [id, '2026-12-11T15:00:00Z']);
  assert(/Sam Roe is clocked in/.test((await look('sales_cover')).say));
  equal(await PLANS['h-people_sales_cover']({ now: NOW }), []);
}));

test('time off is recorded, shows a clash and booked stops, and can be taken out', () => db(async () => {
  const d1 = await driver('Dee One', 'dee@example.com', '4165550103');
  await driver('Dan Two', 'dan@example.com', '4165550104');
  await stop(d1, day(5), 'scheduled');
  const a = { action: 'add_time_off', who: 'Dee', from: day(4), to: day(6) };
  assert(/1 stop booked while off/.test((await act(a, { dry: true })).said));
  equal((await look('time_off')).rows, []);
  assert((await act(a)).ok);
  assert((await act({ action: 'add_time_off', who: 'Dan', from: day(5) })).ok);
  const r = await look('time_off');
  equal(r.rows.length, 2);
  assert(r.clashes.some((c) => /both driver/.test(c)), r.clashes.join('|'));
  assert((await act({ action: 'remove_time_off', who: 'Dan' })).ok);
  equal((await look('time_off')).rows.length, 1);
}));

test('a clean day is praised once, to the person', () => db(async () => {
  const d1 = await driver('Dee One', 'dee@example.com', '4165550103');
  const d2 = await driver('Dan Two', 'dan@example.com', '4165550104');
  for (let i = 0; i < 3; i += 1) { await stop(d1, day(-1)); await stop(d2, day(-1), i ? 'done' : 'failed'); }
  equal((await look('good_days')).rows, ['Dee One: all 3 stops done, none missed']);
  const [m] = await PLANS['h-people_praise']({ now: NOW });
  equal([m.channel, m.staff.name], ['sms', 'Dee One']);
  assert(/^I would text Dee One/.test((await act({ action: 'praise' }, { dry: true, sendStaff })).said));
  equal(sent.length, 0);
  assert((await act({ action: 'praise' }, { sendStaff })).ok);
  equal(sent.length, 1);
  await AFTER['h-people_praise'](m);
  equal(await PLANS['h-people_praise']({ now: NOW }), []);
  assert((await precheck('people_do', { action: 'praise' }, owner)).error);
}));

test('who has not used the assistant, and what slowed people down', () => db(async () => {
  await employee('Kim Lee', { email: 'kim@example.com', phone: '4165550102' });
  const uid = await driver('Dee One', 'dee@example.com', '4165550103');
  const t = await one('INSERT INTO assistant_threads (person_key) VALUES ($1) RETURNING id', [`user:${uid}`]);
  await query(`INSERT INTO assistant_messages (thread_id, role, content, at) VALUES ($1,'user','hi',$2)`, [t.id, '2026-12-10T12:00:00Z']);
  equal((await look('not_using_me')).rows, ['Kim Lee: never recorded']);

  equal(await PLANS['h-people_monthly_ask']({ now: NOW }), []);
  equal((await PLANS['h-people_monthly_ask']({ now: new Date('2026-12-02T16:00:00Z') })).length, 2);
  const note = { action: 'note_slowdown', who: 'Kim', note: 'waiting on parts' };
  assert((await act(note, { dry: true })).ok);
  equal((await look('slowdowns')).rows, []);
  assert((await act(note)).ok);
  const r = await look('slowdowns');
  assert(/waiting on parts/.test(r.rows[0]));
  equal(r.notHeardThisMonth, ['Dee One']);
}));

test('the marketing report is read from the folder only when set up and fresh', () => db(async () => {
  delete process.env.MARKETING_REPORT_FOLDER_ID;
  equal(await PLANS['h-people_marketing_report']({ now: NOW }), []);
  assert(/not set up/.test((await act({ action: 'read_marketing_report' })).error));
  process.env.MARKETING_REPORT_FOLDER_ID = 'folder12345';
  const drive = (modifiedTime) => ({ files: {
    list: async () => ({ data: { files: [{ id: 'f1', name: 'Report', mimeType: 'application/vnd.google-apps.document', modifiedTime }] } }),
    export: async () => ({ data: `Morning report. ${'Clicks and visits. '.repeat(20)}` })
  } });
  const old = drive('2026-12-01T12:00:00Z');
  assert(/too old/.test((await act({ action: 'read_marketing_report' }, { drive: old })).error));
  const fresh = drive('2026-12-11T12:00:00Z');
  assert((await act({ action: 'read_marketing_report' }, { drive: fresh, dry: true })).ok);
  await PLANS['h-people_marketing_report']({ now: NOW, drive: fresh, dry: true });
  equal(await marketingSnapshot(), null);
  equal(await PLANS['h-people_marketing_report']({ now: NOW, drive: fresh }), []);
  assert(/Morning report/.test((await marketingSnapshot()).text));
}));

const images = JSON.parse(readFileSync(new URL('../data/images.json', import.meta.url), 'utf8'));
const [PICTURED, OTHER] = Object.entries(images).filter(([, v]) => typeof v === 'string' && v.includes('assets.ajmadison.com')).map(([k]) => k);
const product = (sku, model, price, category = 'Refrigerator') => query(
  `INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost, active) VALUES ($1,'LG',$2,$3,$4,'New Open Box',$5,$6,111,true)`,
  [sku, model, category, `LG ${category}`, price, price * 2]);

test('what to post, what has no email picture, and next month\'s offers', () => db(async () => {
  await product('HP-1', OTHER, 900);
  await product('HP-2', PICTURED, 500);
  await product('HP-3', 'NOPICTUREXYZ', 300, 'Range');
  const p = await look('post_today');
  equal(p.rows.map((r) => r.split(':')[0]), ['HP-2', 'HP-1']);
  assert(/1 unit left out/.test(p.noPhoto));
  equal((await PLANS['h-people_post_today']({ now: NOW })).length, 1);
  await query('CREATE TABLE IF NOT EXISTS manager_hc_fb_posts (sku text PRIMARY KEY, posted_at timestamptz DEFAULT now(), taken_down_at timestamptz)');
  await query(`INSERT INTO manager_hc_fb_posts (sku) VALUES ('HP-2')`);
  equal((await look('post_today')).rows.map((r) => r.split(':')[0]), ['HP-1']);

  equal((await look('email_photos')).rows.map((r) => r.split(':')[0]), ['HP-3']);
  equal((await look('email_photos', { skus: ['HP-1'] })).rows, []);

  const o = await look('offer_plan', {}, { trackerRows: async () => [{ sku: 'HP-1', dateReceived: '2026-08-01' }] });
  assert(/January/.test(o.say), o.say);
  assert(o.rows.some((r) => /^Refrigerator: 2 on sale, 0 sold in 30 days, 1 over 60 days old/.test(r)), o.rows.join('|'));
  assert(!/111/.test(JSON.stringify(o)), 'no cost');
}));

test('creators, Instagram follow-ups and messages from posts', () => db(async () => {
  const log = { action: 'log_contact', who: 'Maya', platform: 'instagram', status: 'messaged', rate: '$150 a reel' };
  assert((await act(log, { dry: true })).ok);
  equal((await look('creators')).rows, []);
  assert((await act(log, { now: new Date('2026-12-06T17:00:00Z') })).ok);
  assert(/rate \$150/.test((await look('creators')).rows[0]));
  assert(!/150/.test((await look('creators', {}, { caller: 'Ravi' })).rows[0]));
  equal((await look('instagram_followups')).rows.length, 1);
  equal((await PLANS['h-people_followups']({ now: NOW })).length, 1);
  assert((await act({ action: 'log_contact', who: 'maya', status: 'replied' })).ok);
  equal((await look('instagram_followups')).rows, []);
  equal(await count('SELECT count(*)::int AS n FROM manager_hundred WHERE kind = $1', ['h-people_creator']), 1);

  const msg = { action: 'note_post_message', post: 'hp-9' };
  assert((await act(msg, { dry: true })).ok);
  assert((await act(msg)).ok);
  assert((await act(msg, { now: new Date(NOW.getTime() + 1000) })).ok);
  equal((await look('post_messages')).rows, ['HP-9: 2 messages noted']);
}));
