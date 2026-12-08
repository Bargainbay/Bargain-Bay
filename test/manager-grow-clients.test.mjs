// Keeping delivery clients: scorecard, gone quiet, unbilled, claim file, rate
// against cost, missing details. No network.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createJob, ensureJobSchema, upsertClient } from '../lib/jobs.js';
import { ensureImportSchema } from '../lib/import-batches.js';
import { torontoToday, SERVICE_EMAIL, dispatchDesk } from '../lib/constants.js';
import {
  TOOLS_GC, NAMES_GC, GATED_GC, runToolGC, readBackGC, precheckGC, JOBS_GC, PLANS_GC
} from '../lib/manager-grow-clients.js';

suite('manager — keeping delivery clients');

const now = new Date('2026-12-02T15:00:00Z');
const today = torontoToday(now);
const day = (n) => new Date(Date.parse(`${today}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const mails = [];
const log = [];
const mail = async (m) => { mails.push(m); return { ok: true }; };
const said = async (...a) => { log.push(a); };
const run = (name, input, ctx = {}) => runToolGC(name, input, { caller: 'Owner', now, mail, callId: 1, dept: 'gm', ...ctx }, said);
const read = (report, extra = {}, ctx = {}) => run('client_growth', { report, ...extra }, ctx);
const act = (action, extra = {}, ctx = {}) => run('client_growth_do', { action, ...extra }, ctx);

async function db(fn) {
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    await ensureImportSchema();
    mails.length = 0; log.length = 0;
    await fn();
  } finally { done(); }
}

const acme = (email = 'ops@acme.example') => upsertClient({ name: 'Acme Appliance', contactName: 'Sam', contactEmail: email });
async function stop(clientId, { on = day(-5), status = 'done', charge = null, pay = null, type, window = ['09:00', '12:00'], arrived = '10:00', phone = '5195550100', address = '10 King St', name = 'Pat Roe', fail = null, form = null } = {}) {
  const j = await createJob({ clientId, type, jobDate: on, address, city: 'Kitchener', phone, customerName: name, items: [{ description: 'Fridge' }] });
  await query(
    `UPDATE jobs SET status = $2, charge_amount = $3, pay_amount = $4, window_start = $5, window_end = $6, fail_reason = $7, pod_form = $8::jsonb,
            time_in = CASE WHEN $9::text IS NOT NULL AND job_date IS NOT NULL THEN (job_date + $9::time) AT TIME ZONE 'America/Toronto' END
      WHERE id = $1`,
    [j.id, status, charge, pay, window?.[0] || null, window?.[1] || null, fail, form ? JSON.stringify(form) : null, ['done', 'failed'].includes(status) ? arrived : null]);
  return j;
}
const sends = async () => (await query('SELECT to_regclass($1) AS t', ['manager_auto_sends'])).rows[0].t
  ? (await query('SELECT count(*)::int AS n FROM manager_auto_sends')).rows[0].n : 0;

test('shape: one read, one gated write, jobs match plans, all off by default', () => {
  equal(TOOLS_GC.map((t) => t.name), ['client_growth', 'client_growth_do']);
  equal([...GATED_GC], ['client_growth_do']);
  assert(NAMES_GC.has('client_growth'));
  for (const t of TOOLS_GC) assert(t.description.length < 220, t.name);
  equal(Object.keys(JOBS_GC).sort(), Object.keys(PLANS_GC).sort());
  for (const j of Object.values(JOBS_GC)) assert(j.defaultOn === false && ['owner', 'office'].includes(j.audience));
});

test('scorecard: counts, lateness and damage; no money; sends once, only on the owner\'s yes', () => db(async () => {
  const c = await acme();
  const on = '2026-11-10';
  await stop(c.id, { on, charge: 111, pay: 44 });
  await stop(c.id, { on, arrived: '14:30', charge: 111, form: { productDamageFree: 'no' } });
  await stop(c.id, { on, status: 'failed', fail: 'no_answer' });
  const r = await read('scorecard', { client: 'Acme Appliance' });
  assert(/3 stops, 2 completed, 1 failed \(1 nobody home\); 1 of 2 on time \(50%\); 1 with damage/.test(r.headline), r.headline);
  assert(!/111|44|\$/.test(r.draft), r.draft);

  const input = { action: 'send_scorecard', client: 'Acme Appliance' };
  assert(/Only the owner/.test((await precheckGC('client_growth_do', input, { caller: 'Ravi', now })).error));
  assert(/ops@acme\.example/.test(await readBackGC('client_growth_do', input, { now })));
  assert(/^I would email/.test((await act('send_scorecard', { client: 'Acme Appliance' }, { dry: true })).said));
  equal(mails.length, 0);
  equal(await sends(), 0);
  assert((await act('send_scorecard', { client: 'Acme Appliance' })).ok);
  equal(mails.map((m) => m.to), ['ops@acme.example']);
  assert(!/\$|111/.test(mails[0].html));
  assert(/already has/.test((await act('send_scorecard', { client: 'Acme Appliance' })).error));
  assert(/not over yet/.test((await act('send_scorecard', { client: 'Acme Appliance', month: '2026-12' })).error));
}));

test('quiet: a client who stopped is named; one with work booked is not', () => db(async () => {
  const c = await acme();
  for (const n of [-70, -63, -56, -49, -42, -35]) await stop(c.id, { on: day(n) });
  const r = await read('quiet');
  assert(/1 gone quiet/.test(r.headline) && /nothing for 35 days/.test(r.rows[0]), JSON.stringify(r));
  equal((await PLANS_GC.gc_quiet({ now })).map((i) => i.to), [SERVICE_EMAIL]);
  await stop(c.id, { on: day(3), status: 'scheduled' });
  assert(/No client has dropped off/.test((await read('quiet')).headline));
}));

test('unbilled: priced, unpriced and void-invoice stops named; zero and pickups are not; owner only', () => db(async () => {
  const c = await acme();
  await stop(c.id, { charge: 90 });
  const bare = await stop(c.id, { name: 'No Price' });
  await stop(c.id, { charge: 0 });
  await stop(c.id, { type: 'pickup' });
  const voided = await stop(c.id, { charge: 80, name: 'Voided One' });
  const { rows: [inv] } = await query(`INSERT INTO invoices (number, email, status) VALUES ('INV-9','a@b.example','void') RETURNING id`);
  await query('UPDATE jobs SET invoice_id = $2 WHERE id = $1', [voided.id, inv.id]);
  assert(/Only the owner/.test((await read('unbilled', {}, { caller: 'Ravi' })).error));
  const r = await read('unbilled');
  assert(/0 of 5 .*1 priced \(\$90\.00\), 1 with no charge, 1 on a void invoice/.test(r.headline), r.headline);
  assert(r.rows.some((x) => x.includes(bare.job_number || 'No Price')) && r.rows.some((x) => /INV-9/.test(x)), JSON.stringify(r.rows));
  assert(/1 service call or pickup .* 1 stop set to zero/.test(r.note), r.note);
}));

test('claim file: form, photos, history; amounts hidden from staff; emailed in-house only', () => db(async () => {
  const c = await acme();
  const j = await stop(c.id, { charge: 90, form: { productDamageFree: 'no', explanation: 'dent on the door' } });
  const { rows: [{ job_number: no }] } = await query('SELECT job_number FROM jobs WHERE id = $1', [j.id]);
  await query(`INSERT INTO job_photos (job_id, pathname) VALUES ($1,'p/1.jpg')`, [j.id]);
  await query(`INSERT INTO job_events (job_id, event, detail) VALUES ($1,'invoiced','INV-1 · $90.00'), ($1,'note','customer offered $50')`, [j.id]);
  const r = await read('claim_file', { job_number: no }, { caller: 'Ravi' });
  assert(/product MARKED DAMAGED.*1 photo.*NOT signed/.test(r.headline), r.headline);
  assert(!JSON.stringify(r).includes('$'), JSON.stringify(r.history));
  equal(r.photos.length, 1);
  assert(r.missing.includes('no signature'));
  assert((await act('email_claim_file', { job_number: no })).ok);
  equal(mails.map((m) => m.to), [SERVICE_EMAIL]);
  assert(/cannot find/.test((await read('claim_file', { job_number: 'RS-999999' })).error));
}));

test('rate against cost: compares what has both, says what is missing, owner only', () => db(async () => {
  const c = await acme();
  await stop(c.id, { charge: 90, pay: 40 });
  await stop(c.id, { charge: 90, arrived: null });
  assert(/Only the owner/.test((await read('rate_vs_cost', {}, { caller: 'Ravi' })).error));
  const r = await read('rate_vs_cost');
  assert(/rate \$90\.00.*crew \$40\.00.*Compared 1 of 2 \(1 no cost\)/.test(r.rows[0]), JSON.stringify(r));
  assert(r.missing.some((m) => /without in and out times/.test(m)), JSON.stringify(r.missing));
}));

test('missing details: found including window; office told; client only on the owner\'s yes, not twice', () => db(async () => {
  const c = await acme();
  await stop(c.id, { on: day(1), status: 'scheduled', phone: '', window: null });
  await stop(c.id, { on: day(1), status: 'scheduled' });
  const r = await read('missing_details', { client: 'Acme Appliance' });
  assert(/^1 client stop /.test(r.headline) && /no phone number, no time window/.test(r.rows[0]), JSON.stringify(r));
  assert(/preferred time window/.test(r.draft));

  equal((await PLANS_GC.gc_details({ now, dry: true })).map((i) => i.to), [dispatchDesk()]);
  equal(await sends(), 0);
  assert((await act('tell_office', {}, { caller: 'Ravi' })).ok);
  equal(mails[0].to, dispatchDesk());
  assert(/Only the owner/.test((await act('chase_details', { client: 'Acme Appliance' }, { caller: 'Ravi' })).error));
  assert((await act('chase_details', { client: 'Acme Appliance' })).ok);
  equal(mails[1].to, 'ops@acme.example');
  assert(/already been asked/.test((await act('chase_details', { client: 'Acme Appliance' })).error));
}));

test('automatic jobs never write to a client, and write nothing themselves', () => db(async () => {
  const c = await acme();
  await stop(c.id, { on: '2026-11-10', charge: 90 });
  const items = [];
  for (const plan of Object.values(PLANS_GC)) items.push(...await plan({ now, dry: true }));
  assert(items.length >= 2, String(items.length));
  for (const i of items) assert([SERVICE_EMAIL, dispatchDesk()].includes(i.to), i.to);
  equal(await sends(), 0);
  equal(mails.length, 0);
}));
