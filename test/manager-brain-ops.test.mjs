// The Manager's operations questions: plan a day, a late truck, doors, damage
// photos, who fixes what, and what fixed it last time.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createJob, ensureJobSchema, completeJob } from '../lib/jobs.js';
import { TOOLS_OPSQ, NAMES_OPSQ, GATED_OPSQ, runToolOPSQ, readBackOPSQ } from '../lib/manager-brain-ops.js';

suite('manager — operations brain');

const DAY = '2099-06-10';
const NOON = new Date(`${DAY}T16:00:00Z`); // 12:00 in Toronto
const log = [], sent = [];
const said = async (...a) => { log.push(a); };

async function db(fn) {
  const realFetch = globalThis.fetch;
  const keep = {};
  for (const k of ['GOOGLE_MAPS_SERVER_KEY', 'RSOPS_INTAKE_KEY', 'RESEND_API_KEY', 'STAGING_EMAIL_TO']) { keep[k] = process.env[k]; delete process.env[k]; }
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('api.resend.com')) { sent.push(JSON.parse(opts.body)); return new Response('{"id":"x"}', { status: 200 }); }
    return new Response('{}', { status: 500 });
  };
  const { done } = await withTestDb();
  try { await ensureJobSchema(); log.length = 0; sent.length = 0; await fn(); }
  finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(keep)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    done();
  }
}

const ctx = { callId: 1, dept: 'delivery', now: NOON };
const ask = (input, extra = {}) => runToolOPSQ('ops_insight', input, { ...ctx, ...extra }, said);
const write = (input, extra = {}) => runToolOPSQ('ops_record', input, { ...ctx, ...extra }, said);
const one = async (sql, p) => (await query(sql, p)).rows[0];
const driver = async (name) => (await one(
  `INSERT INTO users (email, name, password_hash, is_driver) VALUES ($1,$2,'x',true) RETURNING id`, [`${name.toLowerCase()}@d.test`, name])).id;
const stop = (name, extra = {}) => createJob({
  type: 'delivery', customerName: name, phone: '4165550100', address: '1 Main St', city: 'Ajax', jobDate: DAY,
  items: ['Whirlpool fridge'], ...extra
});
const crewOf = (id) => one('SELECT driver_id, driver2_id, seq FROM jobs WHERE id = $1', [id]);

test('two tools, only the writer is gated', async () => {
  equal([...NAMES_OPSQ], ['ops_insight', 'ops_record']);
  equal([...GATED_OPSQ], ['ops_record']);
  assert(TOOLS_OPSQ.length === 2);
});

test('plan_day proposes without writing; applying keeps windows and the second driver', () => db(async () => {
  const ruban = await driver('Ruban'), ardy = await driver('Ardy'), sam = await driver('Sam');
  const pm = await stop('Pat Late', { windowKey: 'pm', driverId: ruban, driver2Id: ardy });
  const am = await stop('Amy Early', { windowKey: 'am', city: 'Toronto' });
  const other = await stop('Sol Other', { city: 'Hamilton', driverId: sam });
  const r = await ask({ report: 'plan_day', date: DAY });
  assert(r.headline && r.rows.length === 2 && r.apply, JSON.stringify(r));
  equal((await crewOf(am.id)).driver_id, null);
  const rubans = r.apply.runs.find((x) => x.driver === 'Ruban');
  if (rubans.stops.includes(am.jobNumber)) assert(rubans.stops.indexOf(am.jobNumber) < rubans.stops.indexOf(pm.jobNumber), 'morning first');

  const input = { action: 'apply_plan', date: DAY, runs: [{ driver: 'Ruban', stops: [am.jobNumber, pm.jobNumber] }, { driver: 'Sam', stops: [other.jobNumber] }] };
  const back = await readBackOPSQ('ops_record', input, ctx);
  assert(back.includes(`${am.jobNumber} nobody to Ruban`), back);
  assert(/^would /.test((await write(input, { dry: true })).said));
  equal((await crewOf(am.id)).driver_id, null);
  assert((await write(input)).ok);
  equal(await crewOf(am.id), { driver_id: ruban, driver2_id: null, seq: 1 });
  equal(await crewOf(pm.id), { driver_id: ruban, driver2_id: ardy, seq: 2 });
  equal(log.length, 1);

  const bad = await write({ ...input, runs: [{ driver: 'Ruban', stops: [pm.jobNumber, am.jobNumber] }] });
  assert(/breaks a promise/.test(bad.error), JSON.stringify(bad));
  const short = await write({ ...input, runs: [{ driver: 'Ruban', stops: [am.jobNumber] }] });
  assert(/leaves out/.test(short.error), JSON.stringify(short));
}));

test('plan_day with nobody working asks, and a second person rides', () => db(async () => {
  await driver('Ruban'); await driver('Ardy');
  await stop('A');
  assert(/Who is working/.test((await ask({ report: 'plan_day', date: DAY })).error));
  const r = await ask({ report: 'plan_day', date: DAY, crews: ['Ruban + Ardy'] });
  equal(r.apply.runs[0].second, 'Ardy');
}));

test('late_rescue names the promise at risk, drafts, and sends nothing', () => db(async () => {
  const ruban = await driver('Ruban');
  const am = await stop('Amy Early', { windowStart: '09:00', windowEnd: '13:00', driverId: ruban });
  await stop('Pat Late', { windowStart: '16:00', windowEnd: '20:00', driverId: ruban });
  const r = await ask({ report: 'late_rescue', driver: 'Ruban', delay_minutes: 90 });
  assert(/1 window will be missed/.test(r.headline), JSON.stringify(r));
  equal(r.drafts.length, 1);
  assert(r.drafts[0].stop === am.jobNumber && r.drafts[0].sent === false && /Hi Amy/.test(r.drafts[0].text));
  equal(sent.length, 0);
  assert(r.missing.some((m) => /rough/.test(m)));
}));

test('door_check lists big units with no answer, and recording clears it', () => db(async () => {
  const j = await stop('Dee Door', { notes: 'Ring first' });
  await stop('Small', { items: ['Bosch dishwasher'] });
  const before = await ask({ report: 'door_check' }, { now: new Date(`${DAY}T12:00:00Z`) });
  equal(before.rows.map((x) => x.stop), [j.jobNumber]);
  const input = { action: 'access', job_number: j.jobNumber, stairs: 12, door_width_inches: 30 };
  assert(/12 steps, narrowest door 30 in/.test(await readBackOPSQ('ops_record', input)));
  assert((await write(input)).ok);
  assert((await write({ action: 'access', job_number: j.jobNumber, stairs: 0 })).ok);
  equal((await one('SELECT notes FROM jobs WHERE id = $1', [j.id])).notes, 'Ring first [ACCESS no stairs, narrowest door 30 in]');
  equal((await ask({ report: 'door_check' })).rows.length, 0);
}));

test('damage_check gathers both sides and judges nothing; email goes only to him', () => db(async () => {
  const j = await stop('Dana', { items: [{ description: 'LG fridge', sku: 'SS-1-001' }] });
  await query(`CREATE TABLE IF NOT EXISTS unit_photos (id serial PRIMARY KEY, sku text NOT NULL, path text NOT NULL, url text NOT NULL, position int NOT NULL DEFAULT 0, created_by text, created_at timestamptz DEFAULT now())`);
  await query(`INSERT INTO unit_photos (sku, path, url) VALUES ('SS-1-001','p','/api/photo/SS-1-001-1')`);
  await query(`INSERT INTO job_photos (job_id, pathname) VALUES ($1,'x')`, [j.id]);
  const r = await ask({ report: 'damage_check', sku: 'ss-1-001' });
  equal([r.before.length, r.after.length], [1, 1]);
  assert(/not judged/.test(r.headline) && /jobphoto=/.test(r.after[0].url), JSON.stringify(r));
  process.env.RESEND_API_KEY = 'test';
  process.env.STAGING_EMAIL_TO = 'stage@example.com';
  const m = await write({ action: 'email_photos', job_number: j.jobNumber });
  assert(m.ok, JSON.stringify(m));
  equal(sent.length, 1);
  assert(/Service@rssolutions\.ca/.test(sent[0].subject));
}));

test('tech_match counts call-backs against a fix and states the sample', () => db(async () => {
  const sai = await driver('Sai'), vee = await driver('Vee');
  const visit = async (tech, outcome, extra = {}) => {
    const j = await createJob({ type: 'service_call', address: '1 Main St', appliance: 'Samsung fridge', issue: 'warm', driverId: tech, ...extra });
    await completeJob(j.id, { outcome, timeIn: `${DAY}T14:00:00Z`, timeOut: `${DAY}T14:40:00Z` });
    return j;
  };
  const few = await ask({ report: 'tech_match', appliance: 'fridge' });
  assert(/No finished/.test(few.headline), few.headline);
  for (let i = 0; i < 3; i++) await visit(sai, 'fixed');
  const first = await visit(vee, 'fixed');
  await visit(sai, 'fixed', { ticketId: first.ticketId });
  const r = await ask({ report: 'tech_match', appliance: 'fridge' });
  assert(/Sai on fridge: fixed 4 of 4 over 4 visits, typically 40 minutes/.test(r.headline), r.headline);
  equal(r.rows.find((x) => x.tech === 'Vee').calledBack, 1);
  assert(r.missing.some((m) => /RS Ops/.test(m)));
}));

test('fix_memory finds past tickets and a recorded fix', () => db(async () => {
  const j = await createJob({ type: 'service_call', address: '1 Main St', appliance: 'Samsung RF28R7201SR fridge', issue: 'not cooling' });
  await completeJob(j.id, { outcome: 'fixed', partsUsed: 'evaporator fan' });
  const before = await ask({ report: 'fix_memory', model: 'rf28r7201sr', symptom: 'not cooling' });
  assert(/used evaporator fan/.test(before.headline), before.headline);
  const input = { action: 'fix', model: 'RF28R7201SR', symptom: 'not cooling', fix: 'replaced the evaporator fan' };
  assert(/remember for RF28R7201SR/.test(await readBackOPSQ('ops_record', input)));
  assert((await write(input)).ok);
  assert(/already written down/.test((await write(input)).error));
  const after = await ask({ report: 'fix_memory', model: 'RF28R7201SR' });
  assert(/fixed by replaced the evaporator fan/.test(after.headline), after.headline);
  assert(/Nothing on record/.test((await ask({ report: 'fix_memory', symptom: 'leaking' })).headline));
}));
