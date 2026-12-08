// Intake script, photo grade, load order, ring-ahead list, supplies and parts plan.
// No network: the tracker, RS Ops and the picture reader are passed in.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import {
  TOOLS_FL, NAMES_FL, GATED_FL, JOBS_FL, PLANS_FL, runToolFL, readBackFL, suggestGradeFromPhotos, intakeScript
} from '../lib/manager-more-floor.js';

suite('manager — floor: intake, grade, loading, ring ahead, supplies, parts');

const NOW = new Date('2026-12-08T15:00:00Z');
const TODAY = '2026-12-08';
const TOMORROW = '2026-12-09';
const ROWS = [{ sku: 'F1', category: 'Refrigerator', make: 'LG', model: 'LRFCS2503S', description: 'LG fridge', serial: 'SER1', status: 'Untested' }];
const log = [];
const said = async (...a) => { log.push(a); };
const ctx = (extra = {}) => ({ now: NOW, readTracker: async () => ROWS, floor: async () => ({ ok: true, units: [] }), callId: 1, dept: 'gm', ...extra });
const ask = (report, input = {}, extra = {}) => runToolFL('floor_help', { report, ...input }, ctx(extra), said);
const record = (action, input = {}, extra = {}) => runToolFL('floor_record', { action, ...input }, ctx(extra), said);
const count = async (table) => (await query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

async function db(fn) {
  const { done } = await withTestDb();
  try { log.length = 0; await fn(); } finally { done(); }
}

let seq = 0;
async function stop(o = {}, items = []) {
  const j = { job_number: `RS-${++seq}`, type: 'delivery', status: 'scheduled', job_date: TODAY, customer_name: 'Pat Doe', phone: '4165550101',
    address: '1 Main St', city: 'Ajax', postal: 'L1S1A1', window_start: '09:00', window_end: '12:00', ...o };
  const keys = Object.keys(j);
  const { rows } = await query(`INSERT INTO jobs (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`, keys.map((k) => j[k]));
  for (const d of items) await query('INSERT INTO job_items (job_id, description) VALUES ($1,$2)', [rows[0].id, d]);
  return j.job_number;
}
const driver = async (name) => (await query(
  `INSERT INTO users (email, name, password_hash, is_driver) VALUES ($1,$2,'x',true) RETURNING id`, [`${name}@x.test`, name])).rows[0].id;

test('two short tools, one gated, jobs match plans and none go to customers', () => {
  equal([...NAMES_FL], ['floor_help', 'floor_record']);
  equal([...GATED_FL], ['floor_record']);
  for (const t of TOOLS_FL) assert(t.description.length < 230, `${t.name} ${t.description.length}`);
  equal(Object.keys(JOBS_FL), Object.keys(PLANS_FL));
  for (const j of Object.values(JOBS_FL)) assert(j.audience === 'office' || j.audience === 'owner');
});

test('intake gives one step at a time, saves notes only, and marks nothing tested', () => db(async () => {
  const first = await ask('intake', { unit: 'F1', role: 'tech' });
  equal([first.step, first.checkAgainst.serial], ['sticker', 'SER1']);
  const second = await ask('intake', { unit: 'F1', role: 'tech', answers: [{ step: 'sticker', answer: 'matches' }] });
  equal(second.step, 'damage');
  assert(intakeScript('cleaner', 'Washer').every((s) => s.key !== 'parts'));

  const input = { unit: 'F1', role: 'tech', answers: [{ step: 'sticker', answer: 'matches' }, { step: 'damage', answer: 'dent left side' }] };
  assert(/does not mark it tested/.test(await readBackFL('floor_record', { action: 'intake_note', ...input }, ctx())));
  assert(/^I would save/.test((await record('intake_note', input, { dry: true })).said));
  equal([await count('manager_intake_notes'), log.length], [0, 0]);
  assert((await record('intake_note', input)).ok);
  equal([await count('manager_intake_notes'), log.length], [1, 1]);
  equal((await ask('intake', { unit: 'F1', role: 'tech' })).step, 'missing', 'resumes from saved notes');
}));

test('a grade is only suggested, and a bad reading gives none', () => db(async () => {
  const photos = [{ url: 'https://x.test/a.jpg', slot: 'Front' }];
  const r = await suggestGradeFromPhotos({ photos }, { see: async () => '{"usable":true,"grade":"C","damage":[{"photo":1,"where":"door","what":"dent","severity":"moderate"}]}' });
  equal([r.grade, r.saved, r.rows[0].photo], ['C', false, 'Front']);
  assert(/Not yet checked against real/.test(r.basis));
  equal((await suggestGradeFromPhotos({ photos }, { see: async () => '{"usable":false,"grade":"A"}' })).grade, null);
  assert((await suggestGradeFromPhotos({ photos }, { see: async () => 'no idea' })).error);
  assert((await suggestGradeFromPhotos({ photos: [{ url: 'file:///etc/x' }] })).error);
  const none = await ask('grade', { unit: 'F1' }, { unitPhotos: async () => new Map() });
  assert(/no photos/.test(none.error));
}));

test('the last drop is loaded first, with two-person notes', () => db(async () => {
  const ruban = await driver('Ruban');
  const a = await stop({ driver_id: ruban, seq: 1 }, ['Bosch dishwasher']);
  const b = await stop({ driver_id: ruban, seq: 2, services: ['haul_away'] }, ['LG french door fridge']);
  await stop({}, ['Washer']);
  const r = await ask('load', { driver: 'ruban' });
  const run = r.runs[0];
  equal(run.load.map((x) => [x.drop, x.stop.split(' ')[0]]), [[2, b], [1, a]]);
  assert(/only one is on this stop/.test(run.load[0].notes));
  assert(!/large/.test(run.load[1].notes || ''), 'a dishwasher is not large');
  assert(run.watch.some((w) => /old unit comes back/.test(w)));
}));

test('ring ahead uses past failures, contacts nobody, and a confirmation clears it', () => db(async () => {
  await stop({ status: 'failed', fail_reason: 'no_answer', job_date: '2026-11-01' });
  const risky = await stop({ job_date: TOMORROW });
  await stop({ job_date: TOMORROW, phone: '9055550000', address: '9 Other Rd', customer_name: 'Sam' });
  const r = await ask('fail_risk');
  equal(r.rows.map((x) => x.stop), [risky]);
  equal(r.rows[0].call.sent, false);
  assert(/Nobody home/.test(r.rows[0].reasons[0]));

  const [mail] = await PLANS_FL.fl_fail_risk(ctx());
  equal(mail.channel, 'email');
  assert(mail.body.includes(risky));

  await record('customer_confirmed', { job_number: risky }, { dry: true });
  assert(/I can record/.test((await record('call_customer', { job_number: risky })).error));
  assert((await record('customer_confirmed', { job_number: risky })).ok);
  equal((await ask('fail_risk')).rows, []);
}));

test('supplies are told by voice and listed when low', () => db(async () => {
  assert(/Nothing is on the/.test((await ask('supplies')).headline));
  await record('supply_set', { item: 'Shrink wrap', count: 5, low_at: 2 }, { dry: true });
  assert((await record('supply_set', { item: 'Shrink wrap', count: 5, low_at: 2 })).ok);
  await record('supply_low', { item: 'Degreaser' });
  equal((await ask('supplies')).rows.map((x) => x.item), ['Degreaser']);
  await record('supply_set', { item: 'shrink wraps', count: 1 });
  equal(await count('manager_supplies'), 2);
  equal((await ask('supplies')).rows.length, 2);
  await record('supply_ok', { item: 'degreaser' });
  equal((await ask('supplies')).rows.map((x) => x.item), ['Shrink wrap']);
  equal((await PLANS_FL.fl_supplies_low(ctx())).length, 1);
}));

test('the parts plan counts what is written down and orders nothing', () => db(async () => {
  const part = (await query(`INSERT INTO parts (part_number, name) VALUES ('W10295370A','Water filter') RETURNING id`)).rows[0].id;
  await query(`INSERT INTO part_moves (part_id, qty, reason) VALUES ($1,1,'purchase')`, [part]);
  const ticket = async (n, needed) => {
    const t = (await query(`INSERT INTO service_tickets (ticket_number, appliance, status) VALUES ($1,'fridge','awaiting_parts') RETURNING id`, [n])).rows[0].id;
    await stop({ ticket_id: t, type: 'service_call', status: 'done', parts_needed: needed });
  };
  await ticket('SC-1', 'W10295370A, door seal');
  await ticket('SC-2', 'water filter');
  await ticket('SC-3', null);
  const r = await ask('parts_plan', {}, { floor: async () => ({ ok: false, error: 'down' }) });
  const filter = r.rows.find((x) => x.number === 'W10295370A');
  equal([filter.wanted, filter.onShelf, filter.buy], [2, 1, 1]);
  assert(r.rows.some((x) => x.part === 'door seal' && /not in the parts catalogue/.test(x.note)));
  assert(r.missing.some((m) => /SC-3/.test(m)) && r.missing.some((m) => /RS Ops could not be read/.test(m)));
  equal(await count('purchase_orders'), 0);
  equal((await PLANS_FL.fl_parts_plan(ctx())).length, 1);
}));
