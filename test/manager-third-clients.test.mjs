// Delivery clients: staged run sheets, rate-sheet check, chasing details, proof
// of delivery, damage, profit, volume, rate increase. No network.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createJob, ensureJobSchema, upsertClient } from '../lib/jobs.js';
import { ensureImportSchema } from '../lib/import-batches.js';
import { torontoToday } from '../lib/constants.js';
import {
  TOOLS_CL, NAMES_CL, GATED_CL, runToolCL, readBackCL, precheckCL, JOBS_CL, PLANS_CL, AFTER_CL, volumeDrops
} from '../lib/manager-third-clients.js';

suite('manager — delivery clients');

const today = torontoToday();
const ago = (n) => new Date(Date.parse(`${today}T12:00:00Z`) - n * 86400_000).toISOString().slice(0, 10);
const log = [];
const mails = [];
const said = async (...a) => { log.push(a); };
const mail = async (m) => { mails.push(m); return { ok: true }; };
const run = (name, input, ctx = {}) => runToolCL(name, input, { callId: 1, dept: 'gm', mail, ...ctx }, said);
const view = (v, extra = {}, ctx = {}) => run('client_insight', { view: v, ...extra }, ctx);
const act = (action, client, ctx = {}, extra = {}) => run('client_action', { action, client, ...extra }, ctx);

async function db(fn) {
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    await ensureImportSchema();
    log.length = 0; mails.length = 0;
    await fn();
  } finally { done(); }
}

const cda = () => upsertClient({ name: 'Canadian Discount Appliances', contactName: 'Matt', contactEmail: 'matt@grahams.ca' });
async function stop(clientId, { day = ago(1), status = 'done', charge = null, pay = null, services, phone = '5195550100', address = '10 King St', items = [{ description: 'Fridge' }], name = 'Pat Roe' } = {}) {
  const j = await createJob({ clientId, jobDate: day, address, city: 'Kitchener', phone, customerName: name, services, items });
  await query(
    `UPDATE jobs SET status = $2, charge_amount = $3, pay_amount = $4, completed_at = CASE WHEN $2 = 'done' THEN now() - interval '1 hour' END WHERE id = $1`,
    [j.id, status, charge, pay]);
  return j;
}
const count = async (t) => (await query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n;

test('shape: one read, one gated write, jobs match plans, nothing to a client by default', () => {
  equal(TOOLS_CL.map((t) => t.name), ['client_insight', 'client_action']);
  equal([...GATED_CL], ['client_action']);
  assert(NAMES_CL.has('client_insight'));
  for (const t of TOOLS_CL) assert(t.description.length < 220, t.name);
  equal(Object.keys(JOBS_CL).sort(), Object.keys(PLANS_CL).sort());
  equal(JOBS_CL.cl_pod_send.defaultOn, false);
});

const CSV = 'Customer,Phone,Address,City,Items\nAnn Lee,5195550101,12 Queen St,Kitchener,Fridge\nBo Fox,,,Guelph,Washer\n';
const gmail = (emails) => ({
  list: async () => emails,
  read: async () => ({ body: '' }),
  attachment: async () => ({ base64: Buffer.from(CSV).toString('base64') })
});
const SHEET_MAIL = [
  { id: 'x', from: 'Someone <a@elsewhere.com>', subject: 'run', attachments: [{ attachmentId: 'z', filename: 'run.csv', mimeType: 'text/csv' }] },
  { id: 'm1', from: 'Matt <matt@grahams.ca>', subject: 'Saturday run', attachments: [{ attachmentId: 'a', filename: 'run.csv', mimeType: 'text/csv' }] }
];

test('run sheet: dry writes nothing, then stages (never boards), and only once', () => db(async () => {
  await cda();
  const ctx = { gmail: gmail(SHEET_MAIL) };
  assert(/Saturday run/.test(await readBackCL('client_action', { action: 'stage_run_sheet', client: 'Canadian Discount Appliances' }, ctx)));
  const dry = await act('stage_run_sheet', 'Canadian Discount Appliances', { ...ctx, dry: true });
  assert(/^would read run\.csv/.test(dry.said), JSON.stringify(dry));
  equal(await count('import_batches'), 0);
  const r = await act('stage_run_sheet', 'Canadian Discount Appliances', ctx);
  assert(r.ok && /NOT on the board/.test(r.said) && /2 stops \(1 blocked/.test(r.said), JSON.stringify(r));
  equal(await count('import_batches'), 1);
  equal(await count('jobs'), 0);
  const again = await precheckCL('client_action', { action: 'stage_run_sheet', client: 'Canadian Discount Appliances' }, ctx);
  assert(/already staged/.test(again.error), JSON.stringify(again));
}));

test('chase: finds missing details, dry sends nothing, goes to the client only, not twice', () => db(async () => {
  const c = await cda();
  await stop(c.id, { day: ago(-3), status: 'unscheduled', phone: null, name: 'No Phone' });
  await stop(c.id, { day: ago(-3), status: 'unscheduled', name: 'All Good' });
  const seen = await view('missing_info');
  equal(seen.rows.length, 1);
  assert(/No Phone,.*: no phone number/.test(seen.rows[0]), seen.rows[0]);
  const dry = await act('chase_info', c.name, { dry: true });
  assert(/^would email .*matt@grahams\.ca/.test(dry.said), JSON.stringify(dry));
  equal(mails.length, 0);
  const r = await act('chase_info', c.name);
  assert(r.ok, JSON.stringify(r));
  equal(mails.length, 1);
  equal(mails[0].to, 'matt@grahams.ca');
  assert(!/All Good/.test(mails[0].html));
  assert(/already asked/.test((await act('chase_info', c.name)).error));
  equal(mails.length, 1);
  const job = await PLANS_CL.cl_missing_info({ now: new Date() });
  equal(job.length, 1);
}));

test('bill check: under, matching and missing charges against the sheet; nothing changed', () => db(async () => {
  const c = await cda();
  const a = await stop(c.id, { charge: 95, name: 'Right' });
  const b = await stop(c.id, { charge: 50, name: 'Low' });
  const d = await stop(c.id, { charge: null, name: 'Blank', services: ['haul_away'] });
  const distances = async (rows) => ({ km: new Map(rows.map((r) => [r.id, 10])), estimated: new Set() });
  const r = await view('bill_check', {}, { distances });
  assert(/1 match the sheet, 2 to look at, \$45\.00 apparently under-charged/.test(r.headline), r.headline);
  assert(r.rows.some((x) => x.includes(b.jobNumber) && /UNDER BY/.test(x)));
  assert(r.rows.some((x) => x.includes(d.jobNumber) && /sheet \$115\.00/.test(x) && /NO CHARGE/.test(x)), r.rows.join('|'));
  assert(!r.rows.some((x) => x.includes(a.jobNumber)));
  equal((await query('SELECT charge_amount::float AS c FROM jobs WHERE id = $1', [b.id])).rows[0].c, 50);
}));

test('proof of delivery job: only proof, not damage, and not again once noted', () => db(async () => {
  const c = await cda();
  const ok = await stop(c.id, { name: 'Clean' });
  const bad = await stop(c.id, { name: 'Dented' });
  await stop(c.id, { name: 'No Proof' });
  await query(`UPDATE jobs SET pod_form = '{"productDamageFree":"yes","printName":"Clean"}' WHERE id = $1`, [ok.id]);
  await query(`UPDATE jobs SET pod_form = '{"productDamageFree":"no","explanation":"door dented"}' WHERE id = $1`, [bad.id]);
  const since = { at: new Date(Date.now() - 86400_000).toISOString() };
  const items = await PLANS_CL.cl_pod_send({ now: new Date(), since });
  equal(items.map((i) => i.jobId), [ok.id]);
  equal(items[0].to, 'matt@grahams.ca');
  await AFTER_CL.cl_pod_send(items[0]);
  equal((await PLANS_CL.cl_pod_send({ now: new Date(), since })).length, 0);
  equal((await PLANS_CL.cl_pod_send({ now: new Date() })).length, 0);

  const claims = await view('damage');
  equal(claims.rows.length, 1);
  assert(claims.rows[0].stop === bad.jobNumber && /door dented/.test(claims.rows[0].explanation), JSON.stringify(claims.rows));
}));

test('profit by month and a rate increase draft use the records and send nothing', () => db(async () => {
  const c = await cda();
  await stop(c.id, { day: today, charge: 100, pay: 40 });
  const p = await view('profit');
  assert(/charged \$100\.00, crew \$40\.00, left \$60\.00/.test(p.rows[0].clients[0]), JSON.stringify(p.rows));
  const ask = await view('rate_increase', { client: c.name });
  assert(/What percentage/.test(ask.headline) && !ask.letter);
  const d = await view('rate_increase', { client: c.name, percent: 10 });
  assert(/nothing sent/.test(d.headline) && /\$95\.00 now, \$105\.00 new|\$95\.00 now, \$104\.00 new/.test(d.letter), d.letter);
  assert(!/crew/i.test(d.letter));
  equal(mails.length, 0);
}));

test('volume: a sharp drop is flagged, a new client is not', () => db(async () => {
  const c = await cda();
  const fresh = await upsertClient({ name: 'Newco Supply' });
  for (const n of [35, 38, 41, 44, 47, 50, 63, 66, 69, 72, 75, 78, 90]) await stop(c.id, { day: ago(n) });
  await stop(c.id, { day: ago(5) });
  await stop(fresh.id, { day: ago(40) });
  const all = await volumeDrops({ today });
  assert(all.find((x) => x.id === c.id).dropped, JSON.stringify(all));
  equal(all.find((x) => x.id === fresh.id).usual, null);
  const job = await PLANS_CL.cl_volume_drop({ now: new Date() });
  assert(job.length === 1 && /Canadian Discount/.test(job[0].body) && !/Newco/.test(job[0].body));
}));
