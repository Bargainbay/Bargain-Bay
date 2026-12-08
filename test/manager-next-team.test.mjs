// A draft week, sick calls, the day per person, hiring notes, truck checks,
// delivery prospects, ads, arrival drafts, auctions, the map and Friday.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { ensureShiftSchema } from '../lib/shifts.js';
import { torontoToday } from '../lib/constants.js';
import { listPosts } from '../lib/manager-marketing.js';
import {
  TOOLS_TM, NAMES_TM, GATED_TM, JOBS_TM, PLANS_TM, AFTER_TM, runToolTM, readBackTM, ensureTeamSchema
} from '../lib/manager-next-team.js';

suite('manager — the team');

const today = torontoToday();
const day = (d) => new Date(Date.parse(`${today}T12:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);
const at = (d, h = 16) => `${day(d)}T${String(h).padStart(2, '0')}:00:00Z`;
const log = [];
const said = async (...a) => { log.push(a); };
const mails = [];
const mail = async (m) => { mails.push(m); return { ok: true }; };
const ask = (report, extra = {}) => runToolTM('team_insight', { report, ...extra }, { callId: 1 }, said);
const record = (input, extra = {}) => runToolTM('team_record', input, { callId: 1, mail, ...extra }, said);
const one = async (sql, p) => (await query(sql, p)).rows[0];
const count = async (t) => (await one(`SELECT count(*)::int AS n FROM ${t}`)).n;

async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    await ensureShiftSchema();
    await ensureTeamSchema();
    log.length = 0; mails.length = 0;
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    done();
  }
}

const person = async (name, email, role = 'Warehouse') => (await one(
  'INSERT INTO employees (name, email, hourly_rate, phone, role_label) VALUES ($1,$2,20,$3,$4) RETURNING id', [name, email, '4165550111', role])).id;
const driver = async (name, email) => (await one(
  `INSERT INTO users (name, email, password_hash, is_driver) VALUES ($1,$2,'x',true) RETURNING id`, [name, email])).id;
const stop = (driverId, date, city, status = 'scheduled', extra = {}) => query(
  `INSERT INTO jobs (type, status, customer_name, city, job_date, driver_id, pickup_address) VALUES ('delivery',$1,$2,$3,$4::date,$5,$6)`,
  [status, extra.customer || 'Cust', city, date, driverId, extra.pickup || null]);
let seq = 0;
async function sale(daysAgo, price, extra = {}) {
  seq += 1;
  await query(
    `INSERT INTO orders (order_number, email, phone, status, subtotal, hst, total, created_at, lead_source, sales_rep) VALUES ($1,$2,$3,'delivered',$4,0,$4,$5,$6,$7)`,
    [`BB-TM${seq}`, extra.email || 'c@example.com', extra.phone || null, price, at(-daysAgo), extra.source || null, extra.rep || null]);
}
const product = (sku, model, price) => query(
  `INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost, image_url) VALUES ($1,'LG',$2,'Refrigerator',$3,'Scratch & Dent',$4,$5,111,NULL)`,
  [sku, model, `LG ${model} Refrigerator`, price, price * 2]);

test('two tools, one gated, every job off and with a plan', () => {
  equal([...NAMES_TM], ['team_insight', 'team_record']);
  equal([...GATED_TM], ['team_record']);
  equal(Object.keys(JOBS_TM), Object.keys(PLANS_TM));
  for (const j of Object.values(JOBS_TM)) { equal(j.defaultOn, false); assert(j.audience !== 'customer'); }
  for (const t of TOOLS_TM) assert(t.description.length < 260, `${t.name} ${t.description.length}`);
  assert(AFTER_TM.arrival_posts);
});

test('every report answers on an empty database and writes nothing', () => db(async () => {
  for (const t of TOOLS_TM[0].input_schema.properties.report.enum.filter((r) => r !== 'cover')) {
    const r = await ask(t, {});
    assert(r.headline && Array.isArray(r.rows), `${t}: ${JSON.stringify(r)}`);
  }
  assert(/Who is it/.test((await ask('cover')).error));
  equal(log.length, 0);
  equal(await count('marketing_posts').catch(() => 0), 0);
  for (const p of Object.keys(PLANS_TM)) if (p !== 'arrival_posts') equal((await PLANS_TM[p]({})).length >= 0, true);
}));

test('dry changes and sends nothing', () => db(async () => {
  await person('Sam Roy', 'sam@example.com');
  await query(`INSERT INTO vehicles (name) VALUES ('Box truck')`);
  for (const input of [
    { action: 'sick_call', who: 'Sam' }, { action: 'hiring_note', who: 'Lee', note: 'on time' },
    { action: 'truck_check', defects: ['brakes soft'] }, { action: 'add_auction', name: 'Lot sale', day: day(3) },
    { action: 'propose_posts' }
  ]) assert(/^would /.test((await record(input, { dry: true })).said), input.action);
  for (const t of ['manager_absences', 'manager_hiring_notes', 'manager_truck_checks', 'manager_auctions', 'manager_arrivals_seen']) equal(await count(t), 0);
  equal(mails.length, 0);
  equal(log.length, 0);
}));

test('a sick call is recorded, lists the stops and who has less booked', () => db(async () => {
  const ann = await driver('Ann Lee', 'ann@example.com');
  const bob = await driver('Bob Ray', 'bob@example.com');
  await driver('Cy Orr', 'cy@example.com');
  await stop(ann, day(1), 'Ajax', 'scheduled', { customer: 'Mrs Poe' });
  await stop(bob, day(1), 'Whitby');
  const r = await record({ action: 'sick_call', who: 'Ann', day: day(1) });
  assert(r.ok && r.rows.some((x) => /Mrs Poe/.test(x)), JSON.stringify(r));
  assert(/Cy Orr \(nothing booked\), Bob Ray/.test(r.whoCouldCover[0]), r.whoCouldCover[0]);
  equal(await count('manager_absences'), 1);
  equal((await one('SELECT driver_id FROM jobs WHERE customer_name = $1', ['Mrs Poe'])).driver_id, ann);
  equal(mails.length, 0);
}));

test('the draft week follows habit, and a day off sick comes out', () => db(async () => {
  const id = await person('Sam Roy', 'sam@example.com');
  const monday = (() => { const d = new Date(`${today}T12:00:00Z`); return day(-((d.getUTCDay() + 6) % 7)); })();
  const back = (weeks) => new Date(Date.parse(`${monday}T14:00:00Z`) - weeks * 7 * 86400_000);
  for (let w = 1; w <= 4; w += 1) {
    await query('INSERT INTO staff_shifts (employee_id, started_at, ended_at, rate) VALUES ($1,$2,$3,20)',
      [id, back(w).toISOString(), new Date(back(w).getTime() + 8 * 3600_000).toISOString()]);
  }
  const r = await ask('schedule_draft');
  assert(/^Mon.*Sam Roy/.test(r.rows[0]) && /nobody/.test(r.rows[1]), JSON.stringify(r.rows));
  assert(/draft/i.test(r.draftOnly));
}));

test('the scorecard says nothing recorded, shows sales value and never profit', () => db(async () => {
  await person('Sam Roy', 'sam@example.com', 'Sales');
  await person('Tia Fox', 'tia@example.com');
  await sale(0, 900, { rep: 'Sam' });
  const r = await ask('scorecard');
  assert(r.rows.includes('Tia Fox: nothing recorded'), JSON.stringify(r.rows));
  assert(r.rows.some((x) => /Sam Roy: 1 sale, \$900\.00 before tax/.test(x)), JSON.stringify(r.rows));
  assert(!/profit|commission/i.test(JSON.stringify(r)));
}));

test('hiring gives the same questions and keeps only his words', () => db(async () => {
  const q = await ask('hiring', { role: 'driver' });
  assert(q.rows.length === 7 && /25 or more/.test(q.rules.join(' ')) && /do not interview/.test(q.rules[0]));
  assert((await record({ action: 'hiring_note', who: 'Lee Park', role: 'driver', note: 'Has a G licence' })).ok);
  const notes = await ask('hiring', { who: 'lee' });
  assert(/Has a G licence/.test(notes.rows[0]));
}));

test('a truck defect is recorded, emailed to the office, then marked fixed', () => db(async () => {
  await query(`INSERT INTO vehicles (name) VALUES ('Box truck')`);
  assert(/Was anything wrong/.test((await record({ action: 'truck_check' })).error));
  assert(/email the office/.test(await readBackTM('team_record', { action: 'truck_check', defects: ['brakes soft'] })));
  const r = await record({ action: 'truck_check', defects: ['brakes soft'], driver: 'Ann' });
  assert(r.ok && r.officeTold && /safety/.test(r.warning), JSON.stringify(r));
  equal(mails.length, 1);
  equal((await ask('truck_checks')).rows.length, 1);
  assert((await record({ action: 'defect_fixed', id: r.id })).ok);
  equal((await ask('truck_checks')).rows.length, 0);
  const ok = await record({ action: 'truck_check', all_ok: true });
  assert(ok.ok); equal(mails.length, 1);
  await query(`DELETE FROM manager_truck_checks`);
  const bad = await runToolTM('team_record', { action: 'truck_check', defects: ['horn'] }, { mail: async () => ({ ok: false }) }, said);
  assert(/did NOT go/.test(bad.said), bad.said);
}));

test('delivery prospects come from leads, leave out clients, and are only drafted', () => db(async () => {
  const lead = (company, segment, tags) => query(
    `INSERT INTO leads (side, company, contact_name, email, segment, interest_tags) VALUES ('bb',$1,'Dee Moss','d@example.com',$2,$3)`, [company, segment, tags]);
  await lead('Maple Homes', 'property_management', []);
  await lead('Old Client', 'retailer', ['delivery']);
  await lead('Cafe', 'other', []);
  await query(`INSERT INTO clients (name) VALUES ('old client')`);
  const r = await ask('b2b_prospects', { rep: 'Sai' });
  equal(r.rows.length, 1);
  assert(/Maple Homes/.test(r.headline) && /Hi Dee/.test(r.draft.body) && !/\{/.test(r.draft.body), r.draft.body);
  equal(mails.length, 0);
}));

test('ads: only a marked lead or campaign counts, the rest is said', () => db(async () => {
  await query(`INSERT INTO leads (contact_name, phone, source, utm_campaign, created_at) VALUES ('A','416-555-0101','social','fridge-week',$1)`, [at(-5)]);
  await sale(1, 700, { email: 'a@example.com', phone: '+1 (416) 555-0101', source: 'facebook' });
  await sale(1, 300, { email: 'b@example.com' });
  await query(`INSERT INTO ad_spend (spent_on, channel, amount) VALUES ($1,'Meta',50)`, [day(-2)]);
  const r = await ask('ad_sales');
  assert(/\$1,000\.00.*\$700\.00 can be tied.*\$300\.00 cannot/.test(r.headline), r.headline);
  assert(r.rows.some((x) => /fridge-week/.test(x)) && r.rows.some((x) => /not recorded/.test(x)), JSON.stringify(r.rows));
  equal(r.spend, ['Meta: $50.00']);
}));

test('arrivals: baseline first, plans write nothing, only new units reach the board', () => db(async () => {
  await product('OLD-1', 'LRFXS2503S', 800);
  const first = await PLANS_TM.arrival_posts({});
  equal(await count('manager_arrivals_seen'), 0);
  await AFTER_TM.arrival_posts(first[0]);
  equal(await count('manager_arrivals_seen'), 2);
  equal((await PLANS_TM.arrival_posts({})).length, 0);
  // A model with a stock photo in data/images.json, and one with none.
  const { default: images } = await import('../data/images.json', { with: { type: 'json' } });
  const model = Object.keys(images).find((k) => /^[A-Z0-9]{7,}$/.test(k));
  await product('NEW-1', model, 600);
  await product('NEW-2', 'NOPHOTO999', 500);
  const plan = await PLANS_TM.arrival_posts({});
  equal(plan.length, 1);
  equal(await count('marketing_posts').catch(() => 0), 0);
  const r = await record({ action: 'propose_posts' });
  assert(r.ok && /nothing published/.test(r.said), JSON.stringify(r));
  const posts = await listPosts();
  equal(posts.length, 1);
  assert(posts[0].status === 'pending' && /\$(600\.00|599\.99) \+ HST/.test(posts[0].caption) && /^https:/.test(posts[0].image_url), JSON.stringify(posts[0]));
  assert(!/one of a kind/i.test(posts[0].caption));
  equal((await PLANS_TM.arrival_posts({})).length, 0);
}));

test('auctions are watched, reminded and dropped', () => db(async () => {
  assert(/date/.test((await record({ action: 'add_auction', name: 'Lot sale' })).error));
  assert((await record({ action: 'add_auction', name: 'Lot sale', day: day(2) })).ok);
  const due = await PLANS_TM.auction_reminder({});
  assert(/in 2 days/.test(due[0].subject));
  const { id } = await one('SELECT id FROM manager_auctions');
  assert((await record({ action: 'drop_auction', id })).ok);
  equal((await PLANS_TM.auction_reminder({})).length, 0);
}));

test('the delivery map counts far stops and says what it cannot know', () => db(async () => {
  const d = await driver('Ann Lee', 'ann@example.com');
  for (let i = 0; i < 15; i += 1) await stop(d, day(-3), 'Ajax', 'done');
  for (let i = 0; i < 8; i += 1) await stop(d, day(-3), 'Kitchener', 'done', { pickup: '1 King St' });
  const r = await ask('second_location');
  assert(/8 of 23.*around Kitchener/.test(r.headline), r.headline);
  assert(/rents/.test(r.cannotKnow) && /8 stops/.test(r.startedElsewhere));
}));

test('Friday goes to the owner only, by email', () => db(async () => {
  await sale(1, 1000);
  await sale(10, 500);
  const [m] = await PLANS_TM.friday_state({});
  equal(m.channel, 'email');
  equal(m.to.toLowerCase(), 'service@rssolutions.ca');
  assert(/\$1,000\.00 \(week before \$500\.00\)/.test(m.body), m.body);
  assert(/Not read: the bank balance/.test(m.body), m.body);
}));
