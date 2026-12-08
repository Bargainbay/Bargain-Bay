// The Manager's records: month-end package, receipts, contracts, privacy,
// licences and the off-site database copy. No network: Gmail, Drive and mail are
// passed in.
import { gunzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { PGlite } from '@electric-sql/pglite';
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { migrate } from '../lib/migrate.js';
import { dumpGzip, countGzip, restore } from '../lib/backup.js';
import { runDatabaseBackup, DB_KEEP } from '../lib/offsite-backup.js';
import { grantAccountant } from '../lib/accountants.js';
import { ensureFinanceSchema } from '../lib/finance.js';
import {
  TOOLS_HR, NAMES_HR, GATED_HR, JOBS_HR, PLANS_HR, runToolHR, readBackHR, precheckHR
} from '../lib/manager-next40-records.js';

suite('manager — records');

const now = new Date('2026-12-08T15:00:00Z');
const mails = [];
const sent = [];
const mail = async (m) => { mails.push(m); return { ok: true }; };
const gmail = {
  gmailConfigured: () => true, inboxes: () => ['desk@example.com'],
  listAttachmentEmails: async () => ({ emails: [{ id: 'm1', from: 'shop@example.com', subject: 'Your receipt', attachments: [{ attachmentId: 'a1', filename: 'r.jpg', mimeType: 'image/jpeg' }] }] }),
  getAttachment: async () => ({ base64: Buffer.from('x').toString('base64') }),
  sendEmail: async (from, m) => { sent.push(m); return { ok: true }; }
};
const noMail = { gmailConfigured: () => false };
const owner = (extra = {}) => ({ caller: 'Owner', now, gmail: noMail, mail, callId: 1, dept: 'gm', ...extra });
const ask = (report, input = {}, ctx = owner()) => runToolHR('records', { report, ...input }, ctx);
const act = (action, input = {}, ctx = owner()) => runToolHR('records_do', { action, ...input }, ctx);
const count = async (table, where = 'true') => Number((await query(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`)).rows[0].n);

async function db(fn, env = {}) {
  const keys = ['VERCEL_ENV', 'BACKUP_DRIVE_FOLDER_ID', ...Object.keys(env)];
  const keep = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  const { client, done } = await withTestDb();
  try { mails.length = 0; sent.length = 0; await fn(client); } finally {
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    done();
  }
}

// A Drive that behaves like the parts used.
function fakeDrive({ driveId = 'shared', corrupt = false, permissions = [] } = {}) {
  const files = [];
  let n = 0;
  const read = async (stream) => { const c = []; for await (const x of stream) c.push(Buffer.from(x)); return Buffer.concat(c); };
  return {
    all: files,
    permissions: { list: async () => ({ data: { permissions } }) },
    files: {
      get: async ({ fileId, alt }) => {
        if (alt !== 'media') return { data: { id: fileId, driveId, capabilities: { canAddChildren: true } } };
        const body = files.find((f) => f.id === fileId).body;
        return { data: Readable.from([corrupt ? body.subarray(0, body.length - 10) : body]) };
      },
      list: async ({ q }) => {
        const parent = /^'([^']+)' in parents/.exec(q)[1];
        const name = /name = '([^']+)'/.exec(q)?.[1];
        return { data: { files: files.filter((f) => f.parent === parent && !f.trashed && (!name || f.name === name)) } };
      },
      create: async ({ requestBody, media }) => {
        const f = { id: `f${++n}`, name: requestBody.name, parent: requestBody.parents[0], appProperties: requestBody.appProperties, body: media ? await read(media.body) : null };
        files.push(f);
        return { data: { id: f.id } };
      },
      update: async ({ fileId, requestBody }) => { Object.assign(files.find((f) => f.id === fileId), requestBody); return { data: {} }; }
    }
  };
}

test('shape: two tools, one gated, jobs all off, owner only', () => db(async () => {
  equal([...NAMES_HR], ['records', 'records_do']);
  assert(GATED_HR.has('records_do') && TOOLS_HR.every((t) => t.description.length < 220));
  equal(Object.keys(JOBS_HR), Object.keys(PLANS_HR));
  assert(Object.values(JOBS_HR).every((j) => j.defaultOn === false));
  const staff = owner({ caller: 'Ravi' });
  assert((await ask('contracts', {}, staff)).error.includes('owner'));
  assert((await precheckHR('records_do', { action: 'db_backup_on' }, staff)).error.includes('owner'));
}));

test('month end goes only to a listed or stated address, and not when dry', () => db(async () => {
  assert((await act('month_end_send')).error.includes('accountant access list'));
  assert((await act('month_end_send', { email: 'x@example.com' })).error.includes('could not open'), 'unlisted needs attachments');
  await grantAccountant({ email: 'books@example.com' });
  const verb = await readBackHR('records_do', { action: 'month_end_send' }, owner());
  assert(verb.includes('books@example.com'), verb);
  assert((await act('month_end_send', {}, owner({ dry: true }))).said.startsWith('I would'));
  equal(mails.length, 0);
  assert((await act('month_end_send')).ok);
  equal(mails[0].to, 'books@example.com');
  assert((await act('month_end_send')).error.includes('already went'));
  const stated = await act('month_end_send', { email: 'other@example.com' }, owner({ gmail }));
  assert(stated.ok, stated.error);
  assert(sent[0].attachments.length >= 5 && sent[0].to === 'other@example.com');
  assert((await ask('month_end')).headline.includes('missing'));
}));

test('a receipt is booked once and tax is never filled in', () => db(async () => {
  await ensureFinanceSchema();
  const r = { vendor: 'Home Depot', total: 56.5, date: '2026-12-05', paid_with: 'cash' };
  assert((await act('receipt_file', r, owner({ dry: true }))).ok);
  equal(await count('expenses'), 0);
  assert((await act('receipt_file', r)).ok);
  equal(await count('expenses', 'tax IS NULL'), 1);
  assert((await act('receipt_file', r)).error.includes('same one'));
  equal(await count('receipts'), 1);
  await query(`INSERT INTO expenses (incurred_on, vendor, amount, source) VALUES ('2026-12-04','ESSO',80,'plaid')`);
  const gas = { vendor: 'Esso', total: 80, date: '2026-12-04', paid_with: 'cash' };
  assert((await act('receipt_file', gas)).error.includes('already have'));
  assert((await act('receipt_file', { ...gas, paid_with: 'bank' })).ok);
  equal(await count('expenses'), 2);
}));

test('an emailed receipt is read first, and filed only once', () => db(async () => {
  const ctx = owner({ gmail, readReceipt: async () => ({ vendor: 'Shop', total: 11.3, date: '2026-12-01', tax: 1.3 }) });
  const read = await ask('receipts', { find: 'receipt' }, ctx);
  equal(read.message_id, 'm1');
  equal(await count('receipts'), 0);
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  try {
    const r = await act('receipt_file', { vendor: 'Shop', total: 11.3, date: '2026-12-01', paid_with: 'bank', message_id: 'm1', filename: 'r.jpg' }, ctx);
    assert(r.error.includes('NOT filed'), 'no photo storage means nothing half-made');
    equal(await count('receipts'), 0);
    equal(await count('manager_hr_receipts'), 0);
  } finally { if (token !== undefined) process.env.BLOB_READ_WRITE_TOKEN = token; }
}));

test('contracts wait until signed', () => db(async () => {
  assert((await act('contract_add', { party: 'Acme', title: 'Delivery agreement', date: '2026-11-20' })).ok);
  assert((await ask('contracts')).headline.startsWith('1 contract'));
  equal((await PLANS_HR.hr_contracts({ now })).length, 1);
  assert((await act('contract_done', { id: 1, outcome: 'signed' })).ok);
  equal((await PLANS_HR.hr_contracts({ now })).length, 0);
}));

test('privacy: finds, exports to the owner, deletes nothing', () => db(async () => {
  await query(`INSERT INTO users (email, name, phone, password_hash) VALUES ('pat@example.com','Pat','4165550100','SECRETHASH')`);
  await query(`INSERT INTO orders (order_number, email, name, phone, status, subtotal, hst, total, delivery_method)
    VALUES ('BB-1','Pat@example.com','Pat','(416) 555-0100','delivered',100,13,113,'pickup')`);
  await query(`INSERT INTO order_items (order_id, title, price) SELECT id, 'Fridge', 100 FROM orders`);
  const held = await ask('privacy', { who: 'pat@example.com' });
  assert(held.rows.some((r) => r.startsWith('order items')), JSON.stringify(held));
  assert((await act('privacy_log', { who: 'pat@example.com', request: 'deletion' })).said.includes('2027-01-07'));
  assert((await act('privacy_export', { id: 1 })).ok);
  equal(mails.length, 1);
  assert(mails[0].to !== 'pat@example.com' && mails[0].html.includes('Fridge') && !mails[0].html.includes('SECRETHASH'));
  assert((await act('privacy_close', { id: 1, note: 'sent' })).ok);
  equal(await count('users'), 1);
  equal(await count('orders'), 1);
}));

test('licences use the existing registers', () => db(async () => {
  assert((await act('licence_set', { kind: 'wsib', subject: 'RS', expires_on: '2027-01-01' })).ok);
  assert((await act('licence_set', { kind: 'insurance', subject: 'Fleet', expires_on: '2026-12-20' })).ok);
  equal(await count('manager_renewals'), 1);
  equal(await count('manager_expiries'), 1);
  assert((await ask('licences')).headline.startsWith('2 dates'));
}));

test('the gzipped dump counts, and restores, bytes included', () => db(async (client) => {
  await query(`INSERT INTO users (email, name, password_hash) VALUES ('a@example.com','A "quoted"\nname','x')`);
  await query(`INSERT INTO sarah_audio (id, bytes) VALUES ('k', decode('00ff10', 'hex'))`);
  const made = await dumpGzip();
  const got = await countGzip(made.buffer);
  equal(got.rowCount, made.rowCount);
  equal(got.counts.users, 1);
  const parsed = JSON.parse(gunzipSync(made.buffer).toString());
  const target = new PGlite();
  const adapt = { query: async (s, p) => (p?.length ? target.query(s, p) : (async () => { const r = await target.exec(s); return r[r.length - 1] || { rows: [] }; })()) };
  assert((await migrate({ client: adapt })).ok);
  equal((await restore(parsed, { client: adapt, truncate: true })).rowCount, made.rowCount);
  equal((await adapt.query(`SELECT encode(bytes, 'hex') AS h FROM sarah_audio`)).rows[0].h, '00ff10');
  let cut = false;
  await countGzip(made.buffer.subarray(0, made.buffer.length - 20)).catch(() => { cut = true; });
  assert(cut, 'a cut-off file is refused');
  let slow = false;
  await dumpGzip({ deadline: 0 }).catch((e) => { slow = e.message.includes('nothing was written'); });
  assert(slow);
}));

test('database copy: off until a yes, production only, checked, keeps 14', () => db(async () => {
  await query(`INSERT INTO users (email, name, password_hash) VALUES ('a@example.com','A','x')`);
  const drive = fakeDrive();
  equal(await runDatabaseBackup({ drive, now }), { off: true });
  const mine = fakeDrive({ driveId: null });
  assert((await act('db_backup_on', {}, owner({ drive: mine }))).error.includes('cannot own files'));
  const open = fakeDrive({ permissions: [{ type: 'anyone' }] });
  assert((await act('db_backup_on', {}, owner({ drive: open }))).error.includes('shared by link'));
  assert((await readBackHR('records_do', { action: 'db_backup_on' }, owner({ drive }))).includes('ALL customer data'));
  assert((await act('db_backup_on', {}, owner({ drive, dry: true }))).ok);
  equal(await runDatabaseBackup({ drive, now }), { off: true });
  assert((await act('db_backup_on', {}, owner({ drive }))).ok);
  process.env.VERCEL_ENV = 'preview';
  assert((await runDatabaseBackup({ drive, now })).dormant);
  process.env.VERCEL_ENV = 'production';

  const bad = fakeDrive({ corrupt: true });
  assert((await runDatabaseBackup({ drive: bad, now })).error.includes('did not check out'));
  assert(bad.all.filter((f) => f.body).every((f) => f.trashed));

  const first = await runDatabaseBackup({ drive, now });
  equal(first.copied, 'db-2026-12-08.json.gz');
  assert((await runDatabaseBackup({ drive, now })).already);
  const dir = drive.all.find((f) => f.name === 'database').id;
  drive.all.push({ id: 'theirs', name: 'db-2000-01-01.json.gz', parent: dir });
  drive.all.push({ id: 'note', name: 'keep me.txt', parent: dir });
  for (let d = 9; d < 9 + DB_KEEP; d++) await runDatabaseBackup({ drive, now: new Date(`2026-12-${String(d).padStart(2, '0')}T15:00:00Z`) });
  equal(drive.all.filter((f) => f.appProperties?.bb && !f.trashed).length, DB_KEEP);
  assert(!drive.all.find((f) => f.id === 'theirs').trashed && !drive.all.find((f) => f.id === 'note').trashed);
  equal((await PLANS_HR.hr_db_backup({ now: new Date('2027-01-01T15:00:00Z') })).length, 1);
}, { VERCEL_ENV: 'production', BACKUP_DRIVE_FOLDER_ID: 'folder' }));
