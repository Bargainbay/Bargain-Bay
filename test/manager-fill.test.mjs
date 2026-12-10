// The gap-filling reports and the two things they can do.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema } from '../lib/jobs.js';
import { TOOLS_FILL, GATED_FILL, runToolFILL, readBackFILL } from '../lib/manager-fill.js';
import { runTool40 } from '../lib/manager-forty.js';
import { tierOf } from '../lib/manager-policy.js';
import { NEVER_QUIET } from '../lib/manager-perms.js';

suite('manager — filling the gaps');

async function db(fn) {
  const { done } = await withTestDb();
  try { await ensureJobSchema(); await fn(); } finally { done(); }
}
const owner = { callId: 1, caller: 'Owner' };
const look = (report) => runToolFILL('fill_look', { report }, owner);

test('two tools; the one that writes is owner-only and never quiet', () => {
  equal(TOOLS_FILL.map((t) => t.name), ['fill_look', 'fill_do']);
  equal([...GATED_FILL], ['fill_do']);
  equal(tierOf('fill_do'), 'owner');
  assert(NEVER_QUIET.has('fill_do'));
});

test('every database report runs on an empty database', () => db(async () => {
  for (const report of ['idle_now', 'lateness', 'wages_vs_sales', 'waiting_leads', 'quote_followups', 'unconfirmed_tomorrow', 'missing_receipts']) {
    const r = await look(report);
    assert(r.headline && !r.error, `${report}: ${JSON.stringify(r)}`);
  }
}));

test('a tracker report says it cannot read the tracker rather than reading zero', () => db(async () => {
  for (const report of ['price_outliers', 'buy_or_stop', 'supplier_grades']) {
    const r = await look(report);
    assert(/tracker/.test(r.error || ''), `${report}: ${JSON.stringify(r)}`);
  }
}));

test('waiting leads are handed out in turn, only after the owner says, and a rehearsal moves nothing', () => db(async () => {
  for (const [email, name] of [['ann@x.test', 'Ann Lee'], ['bo@x.test', 'Bo Ray']]) {
    await query(`INSERT INTO users (email, name, password_hash) VALUES ($1,$2,'x')`, [email, name]);
    await query(`INSERT INTO staff_access (email, role) VALUES ($1,'sales')`, [email]);
  }
  for (const n of ['One', 'Two']) await query(`INSERT INTO leads (contact_name) VALUES ($1)`, [n]);
  assert(/2 leads/.test((await look('waiting_leads')).headline));
  const input = { action: 'hand_out_leads', reps: ['Ann', 'Bo'] };
  assert(/1 to Ann Lee, 1 to Bo Ray/.test(await readBackFILL('fill_do', input)));
  assert(/Only the owner/.test((await runToolFILL('fill_do', input, { caller: 'Ann' })).error));
  assert((await runToolFILL('fill_do', input, { ...owner, dry: true })).ok);
  equal((await query('SELECT count(*)::int AS n FROM leads WHERE owner_email IS NOT NULL')).rows[0].n, 0);
  assert((await runToolFILL('fill_do', input, owner)).ok);
  equal((await query('SELECT owner_email FROM leads ORDER BY id')).rows.map((r) => r.owner_email), ['ann@x.test', 'bo@x.test']);
  assert(/do not have a rep/.test((await runToolFILL('fill_do', { action: 'hand_out_leads', reps: ['Zed'] }, owner)).error));
}));

test('an overdue supplier bill is reported, not read as none', () => db(async () => {
  await runTool40('forty_look', { report: 'bills_due' }, owner);
  const { rows } = await query(`INSERT INTO suppliers (name, name_key, terms_days) VALUES ('Acme','acme',30) RETURNING id`);
  await query(`INSERT INTO purchase_invoices (vendor, invoice_number, invoice_date, total, subtotal, tax, supplier_id)
               VALUES ('Acme','A-1', current_date - 60, 113, 100, 13, $1)`, [rows[0].id]);
  const r = await runTool40('forty_look', { report: 'bills_due' }, owner);
  assert(/1 supplier bill overdue/.test(r.headline) && /A-1/.test(r.rows[0]), JSON.stringify(r));
}));
