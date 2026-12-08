// The floor and fleet abilities. No network: the tracker, RS Ops and email are passed in.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createJob, ensureJobSchema } from '../lib/jobs.js';
import { ensureShiftSchema } from '../lib/shifts.js';
import { ensureLocationSchema, moveUnits } from '../lib/locations.js';
import { ensurePartSchema } from '../lib/parts.js';
import { ensureFinanceSchema } from '../lib/finance.js';
import { ensureTeamSchema, CHECK_ITEMS } from '../lib/manager-next-team.js';
import { torontoToday } from '../lib/constants.js';
import {
  TOOLS_GF, NAMES_GF, GATED_GF, JOBS_GF, PLANS_GF, runToolGF, readBackGF, precheckGF, ensureGrowFloorSchema
} from '../lib/manager-grow-floor.js';

suite('manager — floor and fleet');

const today = torontoToday();
const NOW = new Date(`${today}T19:00:00Z`);
const day = (k) => new Date(Date.parse(`${today}T12:00:00Z`) + k * 86400_000).toISOString().slice(0, 10);
const ago = (d) => new Date(NOW.getTime() - d * 86400_000).toISOString();
const mails = [];
const mail = async (m) => { mails.push(m); return { ok: true }; };
const tracker = [
  { sku: 'A-1', make: 'LG', model: 'LRF100', status: 'Untested', retail: '$900', price: '' },
  { sku: 'A-2', make: 'GE', model: 'GRX200', status: 'Tested Not Working - Needs Diagnosis', retail: '$3,000', price: '' },
  { sku: 'A-3', make: 'GE', model: 'ZZ1', status: 'Waiting for parts', retail: '$9,000', price: '' },
  { sku: 'A-4', make: 'GE', model: 'ZZ2', status: 'Tested Working', retail: '$9,000', price: '$100' }
];
const floor = (units) => async () => ({ ok: true, units });
const ctx = (extra = {}) => ({
  caller: 'Owner', callId: 1, dept: 'gm', now: NOW, mail,
  readTracker: async () => tracker, bench: async () => ({ ok: true, units: [] }), floor: floor([]), ...extra
});
const ask = (report, input = {}, extra) => runToolGF('shop_check', { report, ...input }, ctx(extra));
const act = (action, input = {}, extra) => runToolGF('shop_record', { action, ...input }, ctx(extra));
const all = async (sql, p) => (await query(sql, p)).rows;
const count = async (t) => Number((await all(`SELECT count(*) AS n FROM ${t}`))[0].n);

async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{}', { status: 500 });
  const { done } = await withTestDb();
  try {
    await ensureJobSchema(); await ensureShiftSchema(); await ensureLocationSchema(); await ensurePartSchema();
    await ensureFinanceSchema(); await ensureTeamSchema(); await ensureGrowFloorSchema();
    // The layout is seeded once per process, so a later test database needs its lanes.
    await query(`INSERT INTO warehouse_locations (code, kind, area) VALUES ('V1','lane','front'), ('V2','lane','front') ON CONFLICT (code) DO NOTHING`);
    mails.length = 0;
    await fn();
  } finally { globalThis.fetch = realFetch; done(); }
}
const truck = async (name = 'Box Truck') => (await all('INSERT INTO vehicles (name) VALUES ($1) RETURNING id', [name]))[0].id;
const driver = async (name) => (await all(
  `INSERT INTO users (email, password_hash, name, is_driver) VALUES ($1,'x',$2,true) RETURNING id`, [`${name.toLowerCase()}@example.com`, name]))[0].id;

test('shape: one read, one gated write, jobs off by default with a plan each', () => {
  equal(TOOLS_GF.map((t) => t.name), ['shop_check', 'shop_record']);
  assert(NAMES_GF.has('shop_check') && GATED_GF.has('shop_record') && !GATED_GF.has('shop_check'));
  equal(Object.keys(JOBS_GF).sort(), Object.keys(PLANS_GF).sort());
  assert(Object.values(JOBS_GF).every((j) => j.defaultOn === false && j.audience !== 'customer'));
});

test('bench: dearest first, split between techs, money for the owner only', () => db(async () => {
  const r = await ask('bench', { techs: ['Sam', 'Raj'] });
  assert(r.rows[0].startsWith('Sam: A-2') && r.rows[1].startsWith('Raj: A-1'), r.rows.join('|'));
  assert(!r.rows.join().includes('A-3') && !r.rows.join().includes('A-4'));
  assert(r.rows[0].includes('$3,000'));
  const other = await ask('bench', { techs: ['Sam'] }, { caller: 'Sam' });
  assert(!JSON.stringify(other.rows).includes('$'), other.rows.join('|'));
}));

test('stuck units, his own limit, and donors from shelf and scrap', () => db(async () => {
  const units = [
    { id: 'U1', model: 'GRX200', status: 'parts', since: ago(20), own: true },
    { id: 'U2', model: 'LRF100', status: 'qa', since: ago(2), own: true }
  ];
  equal((await ask('stuck', {}, { floor: floor(units) })).rows.length, 1);
  assert((await act('set_stage_days', { stage: 'qa', days: 1 })).ok);
  equal((await ask('stuck', {}, { floor: floor(units) })).rows.length, 2);
  await query(`INSERT INTO salvage_units (sku, model) VALUES ('S-9','GRX200')`);
  const [p] = await all(`INSERT INTO parts (name, fits) VALUES ('Igniter', ARRAY['LRF100']) RETURNING id`);
  await query(`INSERT INTO part_moves (part_id, qty, reason) VALUES ($1,1,'purchase')`, [p.id]);
  const d = await ask('donors', {}, { floor: floor([units[0], { ...units[1], status: 'repair' }]) });
  assert(d.rows.some((x) => x.includes('S-9')) && d.rows.some((x) => x.includes('Igniter')), d.rows.join('|'));
  equal((await PLANS_GF.gf_stuck(ctx({ floor: floor(units) }))).length, 1);
}));

test('shelf count: dry writes nothing, unknown SKU refused, difference chased', () => db(async () => {
  await moveUnits({ skus: ['A-1', 'A-2'], code: 'V1' });
  assert((await ask('count')).headline.startsWith('Count V1'));
  assert((await act('count_result', { spot: 'v1', skus: ['A-1'] }, { dry: true })).said.startsWith('I would'));
  equal(await count('location_audits'), 0);
  assert((await precheckGF('shop_record', { action: 'count_result', spot: 'V1', skus: ['NOPE'] }, ctx())).error);
  assert((await act('count_result', { spot: 'V1', skus: ['A-1'] })).said.includes('NOT found: A-2'));
  assert((await ask('count')).rows[0].includes('A-2'));
  await moveUnits({ skus: ['A-2'], code: 'V2' });
  equal((await ask('count')).rows.length, 0);
}));

test('floor space is only ever from his capacities', () => db(async () => {
  await moveUnits({ skus: ['A-1', 'A-2'], code: 'V1' });
  assert((await ask('space')).headline.includes('cannot say'));
  assert((await act('set_spot_capacity', { spot: 'V1', holds: 2 })).ok);
  const r = await ask('space');
  assert(r.headline.startsWith('Nearly full') && r.rows[0] === 'V1: 2 of 2', r.headline);
  const [m] = await PLANS_GF.gf_space(ctx());
  assert(m.body.includes('V1'));
}));

test('truck dates, renewals and the oil job', () => db(async () => {
  await truck();
  assert((await act('truck_date', { vehicle: 'box', kind: 'oil_change', due_on: day(5) })).ok);
  assert((await act('truck_date', { vehicle: 'box', kind: 'plate_sticker', due_on: day(100) })).ok);
  assert((await act('truck_date', { vehicle: 'box', kind: 'safety', due_on: day(-1) })).ok);
  assert((await act('truck_date', { vehicle: 'Warehouse', kind: 'lease', due_on: day(30) })).ok);
  const r = await ask('truck_dates');
  assert(r.rows[0].includes(day(5)) && r.rows[0].includes('OVERDUE'), r.rows[0]);
  assert((await ask('renewals')).rows.some((x) => x.includes('Warehouse: lease')));
  const [m] = await PLANS_GF.gf_truck_dates(ctx());
  assert(m.body.includes('oil change') && !m.body.includes('lease'), m.body);
  assert((await act('truck_date', { vehicle: 'box', kind: 'safety' })).error);
}));

test('truck check walks every item; a failed one emails the office', () => db(async () => {
  await truck();
  assert((await ask('truck_check_steps', { answered: ['Brakes'] })).item === CHECK_ITEMS[1]);
  assert((await act('truck_check', { results: [{ item: 'Brakes', ok: true }] })).error);
  const results = CHECK_ITEMS.map((item) => ({ item, ok: item !== 'Brakes' }));
  await act('truck_check', { results }, { dry: true });
  equal(mails.length, 0);
  const r = await act('truck_check', { results, driver: 'Sam' });
  assert(r.ok && mails.length === 1 && /safety/i.test(r.said), JSON.stringify(r));
}));

test('a ticket goes to whoever had that van then, and amounts are the owner\'s', () => db(async () => {
  const v = await truck();
  const sam = await driver('Sam');
  await query(`INSERT INTO driver_shifts (user_id, vehicle_id, driving, started_at, ended_at)
    VALUES ($1,$2,true, ($3::date + time '08:00') AT TIME ZONE 'America/Toronto', ($3::date + time '17:00') AT TIME ZONE 'America/Toronto')`, [sam, v, day(-1)]);
  const input = { kind: 'ticket', vehicle: 'box', date: day(-1), time: '10:15', amount: 85 };
  assert((await readBackGF('shop_record', { action: 'log_fine', ...input }, ctx())).includes('Sam was driving'));
  await act('log_fine', input, { dry: true });
  equal(await count('manager_gf_fines'), 0);
  assert((await act('log_fine', input)).ok);
  assert((await act('log_fine', input)).error);
  assert((await act('log_fine', { ...input, time: '20:00' })).said.includes('no driver named'));
  assert((await ask('fines')).headline.includes('$170'));
  assert(!JSON.stringify(await ask('fines', {}, { caller: 'Sam' })).includes('$'));
}));

test('training records and expiry, with no legal claim', () => db(async () => {
  await driver('Sam');
  await driver('Raj');
  assert((await act('training', { person: 'Sam', course: 'WHMIS', done_on: day(-300), expires_on: day(10) })).ok);
  const r = await ask('training');
  equal(r.nothingOnFileFor, ['Raj']);
  assert(r.rows[0].includes('WHMIS') && /check with WSIB/.test(r.note));
  equal((await PLANS_GF.gf_training(ctx())).length, 1);
}));

test('a bill creeping up three months, owner only', () => db(async () => {
  let m = `${today.slice(0, 7)}-01`;
  for (const amount of [140, 120, 100]) {
    m = `${new Date(Date.parse(`${m}T12:00:00Z`) - 86400_000).toISOString().slice(0, 7)}-01`;
    await query(`INSERT INTO expenses (incurred_on, category, vendor, amount) VALUES ($1,'Utilities','Hydro One',$2)`, [m, amount]);
  }
  const r = await ask('bills');
  assert(r.rows.some((x) => x.includes('Creeping up: Hydro One')), JSON.stringify(r));
  assert((await ask('bills', {}, { caller: 'Sam' })).error);
  equal((await PLANS_GF.gf_bills(ctx())).length, 1);
}));

test('tomorrow\'s loading order goes out with the last drop first', () => db(async () => {
  const sam = await driver('Sam');
  for (const [n, item] of [[1, 'Fridge'], [2, 'Stove']]) {
    await createJob({ address: `${n} Main St`, city: 'Ajax', customerName: `C${n}`, jobDate: day(1), windowStart: `${8 + n}:00`.padStart(5, '0'), driverId: sam, items: [{ description: item }] });
  }
  const [m] = await PLANS_GF.gf_load(ctx());
  assert(m && m.body.indexOf('Stove') < m.body.indexOf('Fridge'), m?.body);
}));
