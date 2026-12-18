// The Voice Manager: when it may ring, what it says, and that a write needs a
// SECOND turn's yes. lib/manager-rules.js is pure; the tool tests run the real
// lib/manager-call.js against a real Postgres (PGlite) with no phone involved.
import { PGlite } from '@electric-sql/pglite';
import { suite, test, assert, equal } from './_harness.mjs';
import {
  rankIssues, applySnoozes, shouldCallNow, inCallHours, openingLine, toE164, MAX_ATTEMPTS_PER_DAY
} from '../lib/manager-rules.js';
import { callToken, callTokenOk, runTool, startManagerCall, managerTarget, getCall } from '../lib/manager-call.js';
import { EXPECTED } from '../lib/health.js';
import { __useTestDatabase } from '../lib/db.js';
import { migrate } from '../lib/migrate.js';

// 2026-11-04 15:00 UTC = 10:00 Toronto (EST); 03:00 UTC = 22:00 the night before.
const DAY = new Date('2026-11-04T15:00:00Z');
const NIGHT = new Date('2026-11-04T03:00:00Z');
const high = { key: 'a', severity: 'high', title: 'A', speak: 'a thing', count: 1 };
const med = { key: 'b', severity: 'medium', title: 'B', speak: 'b thing', count: 3 };
const low = { key: 'c', severity: 'low', title: 'C', speak: 'c thing', count: 9 };

suite('manager rules');
test('issues rank urgent first, then bigger counts', () => {
  equal(rankIssues([low, med, high]).map((i) => i.key), ['a', 'b', 'c']);
  equal(rankIssues([{ ...med, key: 'x', count: 1 }, med]).map((i) => i.key), ['b', 'x']);
});
test('a snoozed issue is hidden and counted, and comes back after its time', () => {
  const now = Date.parse('2026-11-04T15:00:00Z');
  const r = applySnoozes([high, med], { a: '2026-11-06T00:00:00Z', b: '2026-11-01T00:00:00Z' }, now);
  equal(r.live.map((i) => i.key), ['b']); equal(r.hidden.map((i) => i.key), ['a']);
});
test('it only rings inside calling hours, Toronto time', () => {
  assert(inCallHours(DAY)); assert(!inCallHours(NIGHT));
  equal(shouldCallNow({ issues: [high], now: NIGHT }).call, false);
});
test('only urgent or worth-your-time issues earn a call', () => {
  equal(shouldCallNow({ issues: [low], now: DAY }).call, false);
  equal(shouldCallNow({ issues: [], now: DAY }).call, false);
  equal(shouldCallNow({ issues: [med], now: DAY }).call, true);
});
test('it stops once he has answered, spaces retries, and gives up after a few', () => {
  const at = (mins) => new Date(DAY.getTime() - mins * 60000).toISOString();
  equal(shouldCallNow({ issues: [high], today: [{ status: 'answered', started_at: at(300) }], now: DAY }).call, false);
  equal(shouldCallNow({ issues: [high], today: [{ status: 'placed', started_at: at(10) }], now: DAY }).call, false);
  equal(shouldCallNow({ issues: [high], today: [{ status: 'placed', started_at: at(200) }], now: DAY }).call, true);
  const many = Array.from({ length: MAX_ATTEMPTS_PER_DAY }, (_, i) => ({ status: 'voicemail', started_at: at(1000 - i) }));
  equal(shouldCallNow({ issues: [high], today: many, now: DAY }).call, false);
});
test('the opening line raises one thing, like a person, with no counts', () => {
  const t = openingLine([low, med, high], { now: DAY });
  assert(t.includes('a thing') && /manager/.test(t), t);
  assert(!/\d+ (things|urgent|small)|snoozed/.test(t), t);
  assert(openingLine([], { now: DAY }).includes('on your mind'));
});
test('something he says is done stays gone until there is more of it', () => {
  const i = { key: 'x', severity: 'high', count: 3 };
  equal(applySnoozes([i], { x: { done: 3 } }).live.length, 0);
  equal(applySnoozes([{ ...i, count: 2 }], { x: { done: 3 } }).live.length, 0);
  equal(applySnoozes([{ ...i, count: 4 }], { x: { done: 3 } }).live.length, 1);
});
test('phone numbers become E.164, junk becomes null', () => {
  equal(toE164('(416) 555-0100'), '+14165550100'); equal(toE164('1-416-555-0100'), '+14165550100'); equal(toE164('12345'), null);
});
test('the scheduled run is expected by the health email, with room for the overnight gap', () => {
  assert(EXPECTED['manager-call'] >= 16 * 3600_000);
});

suite('manager call');
test('it rings the owner\'s number, and a call token is not transferable', async () => {
  const saved = process.env.MANAGER_CALL_TO;
  try {
    delete process.env.MANAGER_CALL_TO;
    equal(await managerTarget(), null, 'no number in the source: unset rings nobody');
    process.env.MANAGER_CALL_TO = '(416) 555-0100';
    equal(await managerTarget(), '+14165550100');
  } finally { if (saved) process.env.MANAGER_CALL_TO = saved; else delete process.env.MANAGER_CALL_TO; }
  assert(callTokenOk(5, callToken(5))); assert(!callTokenOk(6, callToken(5))); assert(!callTokenOk(5, ''));
});
test('it will not ring from a non-production deployment, or without Twilio', async () => {
  const keep = { ...process.env };
  try {
    delete process.env.TWILIO_ACCOUNT_SID;
    equal((await startManagerCall({ scan: { issues: [], hidden: [] } })).ok, false);
    Object.assign(process.env, { TWILIO_ACCOUNT_SID: 'x', TWILIO_AUTH_TOKEN: 'y', TWILIO_FROM: '+1', ANTHROPIC_API_KEY: 'k', VERCEL_ENV: 'preview', MANAGER_CALL_TO: '4165550100' });
    // (a number must exist for the preview gate to be what refuses: the source no longer carries a default)
    delete process.env.ALLOW_REAL_OUTBOUND;
    const r = await startManagerCall({ scan: { issues: [], hidden: [] } });
    equal(r.ok, false); assert(/preview/.test(r.reason));
    delete process.env.MANAGER_CALL_TO;
    const none = await startManagerCall({ scan: { issues: [], hidden: [] } });
    equal(none.ok, false); assert(/MANAGER_CALL_TO/.test(none.reason), 'no number configured is named, not silent');
  } finally { for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k]; Object.assign(process.env, keep); }
});

async function withDb(fn) {
  const db = new PGlite();
  const client = { query: async (sql, p) => (p && p.length ? db.query(sql, p) : (async () => { const r = await db.exec(sql); return Array.isArray(r) ? r[r.length - 1] || { rows: [] } : r; })()) };
  const m = await migrate({ client }); assert(m.ok, m.error);
  __useTestDatabase(client);
  try { await fn(client); } finally { __useTestDatabase(null); }   // a leaked test DB makes later suites think a database exists
}
const seed = (client, list) => client.query(`INSERT INTO manager_calls (to_number, issues) VALUES ('+14165550100', $1::jsonb) RETURNING id`, [JSON.stringify({ list, hidden: 0 })]).then((r) => r.rows[0].id);

test('a write only PROPOSES on its first turn and runs on the next turn\'s identical yes', async () => {
  await withDb(async (client) => {
    const id = await seed(client, []);
    const args = { model: 'MEX731CFS2', copy_from: 'ZZZNOPHOTO' };
    const first = await runTool(id, 'set_photo_from_model', args, { turn: 1 });
    assert(first.needs_confirmation && first.read_back.includes('MEX731CFS2'));
    // The model cannot confirm its own proposal in the same turn.
    const same = await runTool(id, 'set_photo_from_model', args, { turn: 1 });
    assert(same.needs_confirmation);
    // A different argument on a later turn is a NEW proposal, not a confirmation.
    const other = await runTool(id, 'set_photo_from_model', { ...args, model: 'OTHER' }, { turn: 2 });
    assert(other.needs_confirmation);
    // Identical arguments, later turn: it runs (and here refuses, because the model to copy from has no photo).
    await runTool(id, 'set_photo_from_model', args, { turn: 2 }).then((r) => { assert(r.needs_confirmation); });
    const ran = await runTool(id, 'set_photo_from_model', args, { turn: 3 });
    assert(!ran.needs_confirmation && /no photo to copy/.test(ran.error), JSON.stringify(ran));
    // What he confirmed is gone; only a different proposal put in the same breath may still be waiting.
    const left = (await getCall(id)).pending;
    assert(!left || left.args.model === 'OTHER', JSON.stringify(left));
  });
});
test('snooze, notes and issue detail work, and bad keys are refused', async () => {
  await withDb(async (client) => {
    const id = await seed(client, [{ key: 'photos-missing', severity: 'medium', title: 'T', detail: 'D', link: '/admin/photos' }]);
    const d = await runTool(id, 'issue_details', { key: 'photos-missing' }, { turn: 1 });
    equal(d.detail, 'D'); assert(d.link.endsWith('/admin/photos'));
    assert((await runTool(id, 'issue_details', { key: 'nope' }, { turn: 1 })).error);
    assert((await runTool(id, 'snooze_issue', { key: 'photos-missing', days: 99 }, { turn: 1 })).ok);
    const { rows } = await client.query(`SELECT value FROM settings WHERE key = 'manager_snoozes'`);
    const days = (Date.parse(rows[0].value['photos-missing']) - Date.now()) / 86400000;
    assert(days > 29 && days <= 30, 'snooze is capped at 30 days');
    assert((await runTool(id, 'add_note', { text: 'look into the LG ranges' }, { turn: 1 })).ok);
    assert((await runTool(id, 'mark_handled', { key: 'photos-missing' }, { turn: 1 })).ok);
    assert(/nothing on the list/i.test((await runTool(id, 'mark_handled', { key: 'photos-missing' }, { turn: 1 })).error));
    equal((await client.query('SELECT body FROM manager_notes')).rows[0].body, 'look into the LG ranges');
    assert((await runTool(id, 'end_call', {}, { turn: 1 })).done);
  });
});
test('the agent has no tool that can touch money, orders or customers', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../lib/manager-call.js', import.meta.url), 'utf8');
  const names = [...src.matchAll(/name: '([a-z_]+)',\n\s+description/g)].map((m) => m[1]).sort();
  equal(names, ['add_followup', 'add_note', 'assign_stop', 'business_snapshot', 'cda_status', 'close_stale_stops', 'email_details', 'end_call', 'find_overdue_invoice', 'giveaway_answers', 'issue_details', 'list_drivers', 'mark_handled', 'next_overdue_invoice', 'pull_meta_leads', 'pull_orders', 'remember_rule', 'request_code_change', 'resolve_invoice', 'run_backup_now', 'run_inventory_sync', 'set_photo_from_model', 'snooze_issue', 'stale_stops_preview', 'what_happened', 'what_i_did']);
  // giveaway_answers only reports: its one call, pendingAnswers, reads and never writes.
  const giveaway = (await import('node:fs')).readFileSync(new URL('../lib/twelve-days.js', import.meta.url), 'utf8').split('export async function pendingAnswers')[1].split('\nexport ')[0];
  assert(!/\b(INSERT|UPDATE|DELETE)\b|withTransaction|setSetting/.test(giveaway), 'pendingAnswers is read-only');
  // Whatever it is allowed to do on its own, it never touches money or a customer.
  // The ONE money action is recording that a payment already arrived (resolve_invoice) plus reading the late list.
  const allowedInvoiceTools = new Set(['find_overdue_invoice', 'next_overdue_invoice', 'resolve_invoice']);
  assert(!names.filter((n) => !allowedInvoiceTools.has(n)).some((n) => /refund|invoice|price|pay|charge|cost|customer|send_|email_customer|discount|void/.test(n)), 'no other money or customer-facing tool');
  const actions = (await import('node:fs')).readFileSync(new URL('../lib/manager-actions.js', import.meta.url), 'utf8');
  assert(!/from '\.\/(invoices|refunds|payments|store-credit|checkout|coupons|pricing)'/.test(actions), 'no static import of anything that moves money');
  // The only dynamic import of money code is lib/invoices, for recordInvoicePayment, and it is always silent.
  assert(!/import\('\.\/(refunds|payments|store-credit|checkout|coupons|pricing)'\)/.test(actions));
  assert(!/refundInvoice|voidInvoice|createAndSendInvoice|updateInvoice|setJobCharge|markInvoicePaid\(/.test(actions), 'no refund, void, create, edit or direct mark-paid');
  assert(/silent: true/.test(actions), 'a recorded payment never emails the customer');
  assert(!/from '\.\/(invoices|orders|refunds|payments|customers|jobs)'/.test(src.replace(/import \{ scanIssues[^\n]*/, '')));
});

suite('manager scan');
test('the scan finds missing photos and bad prices, and a check that throws becomes an issue', async () => {
  const { scanIssues } = await import('../lib/manager-issues.js');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('', { status: 503 });   // the site is "down"
  try {
    await withDb(async (client) => {
      await client.query(`INSERT INTO products (sku, make, model, category, title, price, compare_at, active)
        VALUES ('T-1','Acme','NOPHOTO-1','Washer','Acme NOPHOTO-1', 0, 500, true),
               ('T-2','Acme','NOPHOTO-1','Washer','Acme NOPHOTO-1', 900, 500, true)`);
      // Not looked for yet: that is the finder's job, not the owner's.
      assert(!(await scanIssues()).issues.some((i) => i.key === 'photos-missing'), 'raised before the finder tried');
      await client.query(`INSERT INTO settings (key, value) VALUES ('stock_photo_autotried_v4', $1)`,
        [JSON.stringify({ 'NOPHOTO-1': { at: Date.now(), n: 1, retry: false, why: 'Tried: AJ Madison: does not carry it.' } })]);
      const { issues } = await scanIssues();
      const keys = issues.map((i) => i.key);
      assert(keys.includes('photos-missing'), keys.join());
      assert(keys.includes('price-zero') && keys.includes('price-above-retail'));
      assert(keys.includes('site-shop-down') && keys.includes('site-feed-down'));
      equal(issues[0].severity, 'high');          // ranked: urgent first
      const photos = issues.find((i) => i.key === 'photos-missing');
      assert(photos.title.includes('1 model') && photos.title.includes('2 units'));
      assert(photos.detail.includes('does not carry it'), photos.detail);
      // A broken check is reported, never silently dropped.
      await client.query('DROP TABLE users CASCADE');
      const after = await scanIssues();
      assert(after.issues.some((i) => i.key === 'scan-applications'), after.issues.map((i) => i.key).join());
    });
  } finally { globalThis.fetch = realFetch; }
});

suite('manager fixes');
test('which stale stops are closed, cancelled or left alone', async () => {
  const { decideStop } = await import('../lib/manager-fixes.js');
  const base = { reported: 0, balanceDue: 0, hasSignature: false, photoCount: 0, timeIn: null };
  equal(decideStop(base, 'auto').act, 'cancel');
  equal(decideStop({ ...base, hasSignature: true }, 'auto').act, 'done');
  equal(decideStop({ ...base, timeIn: 'x' }, 'auto').act, 'done');
  equal(decideStop({ ...base, hasSignature: true }, 'cancel_all').act, 'cancel');
  equal(decideStop({ ...base, reported: 50, hasSignature: true }, 'cancel_all').act, 'skip');
  equal(decideStop({ ...base, balanceDue: 10 }, 'auto').act, 'skip');
});
test('closing stale stops needs a yes, closes the safe ones, and leaves money alone', async () => {
  await withDb(async (client) => {
    const { ensureJobSchema } = await import('../lib/jobs.js');
    await ensureJobSchema();
    await client.query(`INSERT INTO jobs (job_number, type, status, job_date, customer_name, address, signature_path)
      VALUES ('RS-T1','delivery','scheduled','2020-01-01','No trace','1 St',NULL),
             ('RS-T2','delivery','on_the_way','2020-01-02','Signed','2 St','sig/x.png'),
             ('RS-T3','delivery','scheduled','2020-01-03','Money','3 St',NULL),
             ('RS-T4','delivery','scheduled','2999-01-01','Future','4 St',NULL)`);
    const t3 = (await client.query("SELECT id FROM jobs WHERE job_number='RS-T3'")).rows[0].id;
    await client.query("INSERT INTO job_collections (job_id, amount, method, status) VALUES ($1, 100, 'cash', 'pending')", [t3]);
    const call = await startManagerCall({ trigger: 'manual', scan: { issues: [], hidden: 0 } }).catch(() => null);
    const id = call?.callId || (await client.query("INSERT INTO manager_calls (to_number, trigger, status, issues) VALUES ('x','manual','ringing','{}') RETURNING id")).rows[0].id;
    const first = await runTool(id, 'close_stale_stops', {}, { turn: 1 });
    assert(first.needs_confirmation, 'proposed, not run');
    equal((await client.query("SELECT count(*)::int n FROM jobs WHERE status='scheduled' OR status='on_the_way'")).rows[0].n, 4);
    const second = await runTool(id, 'close_stale_stops', {}, { turn: 2 });
    assert(second.ok, JSON.stringify(second));
    const st = Object.fromEntries((await client.query('SELECT job_number, status FROM jobs')).rows.map((r) => [r.job_number, r.status]));
    equal(st['RS-T1'], 'cancelled'); equal(st['RS-T2'], 'done');
    equal(st['RS-T3'], 'scheduled'); equal(st['RS-T4'], 'scheduled');   // owed money / not yet due: untouched
  });
});
test('a failing backup is explained, not blank', async () => {
  const { summariseBackupFailure } = await import('../lib/offsite-backup.js');
  assert(summariseBackupFailure({ ok: false, tracker: { error: 'Service Accounts do not have storage quota' }, blobs: { failed: 2, errors: ['a: boom'] } }).includes('storage quota'));
  assert(summariseBackupFailure({ ok: false }).length > 0);
});

suite('manager listening');
test('it waits 15 seconds for an answer, ends a turn on a 2-second pause, and a nudge waits longer', async () => {
  const { sayTwiml, LISTEN_SECONDS, LISTEN_AFTER_NUDGE_SECONDS, END_OF_SPEECH_SECONDS } = await import('../lib/import-call.js');
  assert(LISTEN_SECONDS >= 15 && LISTEN_AFTER_NUDGE_SECONDS > LISTEN_SECONDS && END_OF_SPEECH_SECONDS >= 2);
  const xml = await sayTwiml('Is it still open?', { gatherTo: 'https://x.test/api/manager/call?callId=1&t=abc' });
  assert(/<Gather[^>]* timeout="15"/.test(xml), xml);
  assert(/speechTimeout="2"/.test(xml), 'a flat pause, not "auto", which cut people off mid-sentence');
  const nudge = await sayTwiml('Take your time.', { gatherTo: 'https://x.test/a?b=1', timeout: LISTEN_AFTER_NUDGE_SECONDS });
  assert(/timeout="25"/.test(nudge));
  assert(!/<Gather/.test(await sayTwiml('Goodbye.', { hangUp: true })));
});
test('the silent branch nudges once without a question, then says goodbye', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../app/api/manager/call/route.js', import.meta.url), 'utf8');
  assert(!/Are you there\?/.test(src), 'no second question after silence');
  assert(/LISTEN_AFTER_NUDGE_SECONDS/.test(src));
});
