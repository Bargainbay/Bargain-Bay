// Billing against his own sheets, delivered-unpaid, and the late delivery fix.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema, createJob } from '../lib/jobs.js';
import { torontoToday } from '../lib/constants.js';
import {
  TOOLS_FV, GATED_FV, JOBS_FV, PLANS_FV, runToolFV, readBackFV, parseSheetLines, matchSheetLines,
  addSheet, weeklyDrafts, deliveredUnpaid, ensureCloseLoopSchema
} from '../lib/manager-five.js';

suite('manager — close the loop');

const today = torontoToday();
const day = (d) => new Date(Date.parse(`${today}T12:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);
const owner = { callId: 1, caller: 'Owner' };
const read = (report, extra = {}) => runToolFV('close_loop', { report, ...extra }, owner);
const act = (input, extra = {}) => runToolFV('close_loop_do', input, { ...owner, ...extra });
const one = async (sql, p) => (await query(sql, p)).rows[0];

async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('no network in tests'); };
  const { done } = await withTestDb();
  try { await ensureJobSchema(); await ensureCloseLoopSchema(); await fn(); }
  finally { globalThis.fetch = realFetch; done(); }
}

const client = async (name = 'Canadian Discount Appliances') =>
  (await one(`INSERT INTO clients (name, contact_email) VALUES ($1,'ap@example.com') RETURNING id`, [name])).id;

async function finished(clientId, name, charge, { notes = null, date = day(-5) } = {}) {
  const j = await createJob({ clientId, customerName: name, address: '1 Main St', jobDate: date, notes, type: 'delivery' }, 'test@example.com');
  const id = j.id ?? j.job?.id;
  await query(`UPDATE jobs SET status = 'done', charge_amount = $2 WHERE id = $1`, [id, charge]);
  return id;
}

test('two tools, one gated, both jobs off with a plan', () => {
  equal(TOOLS_FV.map((t) => t.name), ['close_loop', 'close_loop_do']);
  equal([...GATED_FV], ['close_loop_do']);
  for (const [k, j] of Object.entries(JOBS_FV)) { assert(PLANS_FV[k], k); equal(j.defaultOn, false, k); }
});

test('a pasted sheet is read into reference, name and amount, without the totals', () => {
  equal(parseSheetLines('202403074 Theresa Schott $105.00\n202403057/2023122674\tBrendan Seale  $125.00\nSubtotal $230.00\n\n'), [
    { ref: '202403074', customer: 'Theresa Schott', amount: 105 },
    { ref: '202403057 2023122674', customer: 'Brendan Seale', amount: 125 }
  ]);
});

test('a reference is a sure match, a name near the date a probable one, and a line is used once', () => {
  const lines = [
    { sheet_no: 'A', line_no: 1, ref: '202403074', customer: 'Theresa Schott', day: '2026-10-13' },
    { sheet_no: 'A', line_no: 2, ref: '', customer: 'Luke McGlynn', day: '2026-10-13' }
  ];
  const found = matchSheetLines([
    { id: 1, hay: 'PO 202403074', customer: 'T Schott', day: '2026-10-05' },
    { id: 2, hay: '', customer: 'Luke McGlynn', day: '2026-10-06' },
    { id: 3, hay: '', customer: 'Luke McGlynn', day: '2026-10-07' },
    { id: 4, hay: '', customer: 'Theresa Schott', day: '2026-10-05' }
  ], lines);
  equal(found.get(1), { sheet: 'A', sure: true });
  equal(found.get(2), { sheet: 'A', sure: false });
  equal(found.has(3), false);
  equal(found.has(4), false);
});

test('a stop on his sheet is never billed again', () => db(async () => {
  const c = await client();
  await finished(c, 'Theresa Schott', 105, { notes: 'Ref 202403074' });
  await finished(c, 'Annette Matte', 220);
  await addSheet({ sheet: '1000308', sheetDate: today, lines: [{ ref: '202403074', customer: 'Theresa Schott', amount: 105 }] });

  const m = await read('billing_match');
  assert(/1 of 2 stops/.test(m.headline), m.headline);
  const [d] = await weeklyDrafts({ today });
  equal([d.lines.length, d.subtotal, d.onSheets], [1, 220, 1]);
  const back = await readBackFV('close_loop_do', { action: 'bill_week', client: 'Canadian' });
  assert(/1 stop /.test(back) && /leaving off 1/.test(back) && /NOT email/.test(back), back);

  const r = await act({ action: 'bill_week', client: 'Canadian' });
  assert(r.ok, r.error);
  equal((await one('SELECT count(*)::int AS n FROM jobs WHERE invoice_id IS NOT NULL')).n, 1);
  equal((await one('SELECT subtotal::float AS s FROM invoices')).s, 220);
}));

test('the older bill_client path leaves sheet stops off too', () => db(async () => {
  const c = await client();
  await finished(c, 'Theresa Schott', 105, { notes: '202403074' });
  await addSheet({ sheet: '1000308', sheetDate: today, lines: [{ ref: '202403074', customer: 'Theresa Schott' }] });
  const { runNewTool } = await import('../lib/manager-tools.js');
  const r = await runNewTool('bill_client', { client: 'Canadian Discount Appliances', from: day(-30), to: today }, { dry: true, caller: 'Owner' });
  assert(/already on one of your own invoice sheets/.test(JSON.stringify(r)), JSON.stringify(r));
}));

test('delivered and not paid lists the balance; a paid or undelivered order is left alone', () => db(async () => {
  const order = async (n, status, invStatus) => {
    const o = await one(
      `INSERT INTO orders (order_number, email, name, subtotal, hst, total, status) VALUES ($1,'a@example.com',$1,100,13,113,$2) RETURNING id`, [n, status]);
    const i = await one(
      `INSERT INTO invoices (number, email, order_id, subtotal, hst, total, status) VALUES ($1,'a@example.com',$2,100,13,113,$3) RETURNING id`, [`INV-${n}`, o.id, invStatus]);
    return i.id;
  };
  const { ensureInvoiceSchema } = await import('../lib/invoices.js');
  if (ensureInvoiceSchema) await ensureInvoiceSchema();
  const part = await order('BB-1', 'delivered', 'partial');
  await query(`INSERT INTO invoice_payments (invoice_id, amount, method) VALUES ($1,13,'cash')`, [part]);
  await order('BB-2', 'delivered', 'paid');
  await order('BB-3', 'confirmed', 'open');
  const list = await deliveredUnpaid();
  equal(list.map((r) => [r.order_number, r.balance]), [['BB-1', 100]]);
  assert(/1 delivered order still owe/.test((await read('delivered_unpaid')).headline));
}));

test('a late stop is moved and the read-back says what the customer will hear', () => db(async () => {
  const j = await createJob({ customerName: 'Ann Lee', address: '1 Main St', jobDate: today, phone: '4165550100', type: 'delivery' }, 'test@example.com');
  const id = j.id ?? j.job?.id;
  const input = { action: 'late_fix', stop: 'Ann', from: '15:00', to: '17:00' };
  const back = await readBackFV('close_loop_do', input);
  assert(/15:00 to 17:00/.test(back) && /running behind/.test(back), back);

  const dry = await act(input, { dry: true });
  assert(/^I would/.test(dry.said), dry.error);
  equal((await one('SELECT window_start::text AS w FROM jobs WHERE id = $1', [id])).w, null);

  const r = await act({ ...input, tell: false });
  assert(r.ok, r.error);
  equal((await one('SELECT window_start::text AS w FROM jobs WHERE id = $1', [id])).w, '15:00:00');
  assert((await act({ action: 'late_fix', stop: 'Ann', date: day(-1) })).error);
}));

test('only the owner can bill, move a stop or save a sheet', () => db(async () => {
  for (const action of ['bill_week', 'late_fix', 'sheet_add', 'sheet_remove']) {
    const r = await runToolFV('close_loop_do', { action }, { caller: 'Staff' });
    assert(/Only the owner/.test(r.error), `${action}: ${r.error}`);
  }
}));
