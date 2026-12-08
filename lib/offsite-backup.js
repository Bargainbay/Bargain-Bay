// Off-site copies of the two stores nothing else backs up (docs/BACKUP.md).
//
//   · the master tracker — copied whole into a Drive folder, once a day.
//   · Vercel Blob — proof-of-delivery signatures and photos, unit photos, fuel
//     receipts. Postgres holds only their PATHS, so a database restore alone
//     gives rows pointing at pictures that are gone. New objects are copied to
//     the same Drive folder; `offsite_backup_blobs` remembers what is done, so
//     each hourly pass uploads only what is new and a first run catches up over
//     a few passes rather than trying to do everything inside one function.
//
// DORMANT WITHOUT `BACKUP_DRIVE_FOLDER_ID`, like every integration here. It uses
// the Google service account the tracker sync already holds, so the only setup
// is a Drive folder shared with that account as Editor.
//
// The tracker and Blob halves only ever ADD. Nothing here deletes from Blob: a
// backup job that can delete is one bug away from being the thing that lost the
// data.
//
//   · Postgres — a gzipped dump a day in `database/`. OFF until the owner turns
//     it on (setting `db_offsite_backup`), production only. THE FILE HOLDS EVERY
//     CUSTOMER'S DATA. The one thing ever removed from Drive: this job's OWN
//     dated dumps past the newest 14 (to the bin), and a copy of its own that
//     failed the row-count check.
import { Readable } from 'node:stream';
import { google } from 'googleapis';
import { list, get } from '@vercel/blob';
import { query, hasDb } from './db';
import { isProduction } from './environment';
import { dumpGzip, countGzip, tableSizes } from './backup';
import { getSettingStrict, setSetting } from './settings';

const FOLDER = () => (process.env.BACKUP_DRIVE_FOLDER_ID || '').trim();
const TRACKER_ID = () => process.env.DRIVE_FILE_ID || process.env.SHEET_ID || process.env.GOOGLE_SHEETS_ID;
// Every outside call is capped and NAMED. A Drive or Blob call that never answers
// used to hang the whole pass until the platform killed it at the route limit,
// which records no reason at all: the hourly job "failed" 625 times and said
// nothing. Now the pass fails fast and says which step stalled.
export function withTimeout(label, ms, promise) {
  let t;
  const timer = new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${label} did not answer within ${Math.round(ms / 1000)}s`)), ms); });
  return Promise.race([promise, timer]).finally(() => clearTimeout(t));
}
const BLOB_BUDGET_MS = 30_000;   // stay well inside the route's time limit
const MAX_BLOB_BYTES = 40 * 1024 * 1024;

export function offsiteConfigured() {
  return !!(FOLDER() && (process.env.GOOGLE_CREDENTIALS || process.env.GOOGLE_SERVICE_ACCOUNT_JSON));
}

function driveClient() {
  const raw = process.env.GOOGLE_CREDENTIALS || process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  const creds = JSON.parse(raw.trim());
  const auth = new google.auth.GoogleAuth({ credentials: creds, scopes: ['https://www.googleapis.com/auth/drive'] });
  return google.drive({ version: 'v3', auth });
}

// Drive filenames are flat; Blob pathnames are not.
export const flatName = (pathname, uploadedAt) =>
  `${Math.floor(new Date(uploadedAt).getTime() / 1000)}__${String(pathname).replace(/[\\/]+/g, '__')}`;

// What of `blobs` is not yet recorded. Keyed on pathname AND upload time, so an
// object overwritten under the same name is backed up again rather than skipped.
export function newBlobs(blobs, done) {
  const have = new Set(done.map((d) => `${d.pathname}|${new Date(d.uploaded_at).getTime()}`));
  return blobs.filter((b) => !have.has(`${b.pathname}|${new Date(b.uploadedAt).getTime()}`));
}

async function subfolder(drive, name) {
  const q = `'${FOLDER()}' in parents and name = '${name}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const found = await drive.files.list({ q, fields: 'files(id)', pageSize: 1, supportsAllDrives: true, includeItemsFromAllDrives: true });
  if (found.data.files?.length) return found.data.files[0].id;
  const made = await drive.files.create({
    requestBody: { name, mimeType: 'application/vnd.google-apps.folder', parents: [FOLDER()] },
    fields: 'id', supportsAllDrives: true
  });
  return made.data.id;
}

// Daily copy of the tracker. Re-running on the same day does nothing.
export async function backupTracker(drive, now = new Date()) {
  const id = TRACKER_ID();
  if (!id) return { skipped: 'no tracker file id' };
  const day = now.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
  const name = `tracker-${day}`;
  const dir = await subfolder(drive, 'tracker');
  const existing = await drive.files.list({
    q: `'${dir}' in parents and name = '${name}' and trashed = false`,
    fields: 'files(id)', pageSize: 1, supportsAllDrives: true, includeItemsFromAllDrives: true
  });
  if (existing.data.files?.length) return { already: name };
  const copy = await drive.files.copy({
    fileId: id, requestBody: { name, parents: [dir] }, fields: 'id,size', supportsAllDrives: true
  });
  return { copied: name, id: copy.data.id };
}

export async function backupBlobs(drive, { budgetMs = BLOB_BUDGET_MS } = {}) {
  const started = Date.now();
  const dir = await subfolder(drive, 'blobs');
  let cursor; const all = [];
  do {
    const page = await withTimeout('listing Blob files', 15_000, list({ cursor, limit: 1000 }));
    // Unit videos are left out: too big for this pass, and re-filmable while the unit is here.
    all.push(...page.blobs.filter((b) => !String(b.pathname).startsWith('videos/')));
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);

  const { rows: done } = await query('SELECT pathname, uploaded_at FROM offsite_backup_blobs');
  const todo = newBlobs(all, done);
  const out = { total: all.length, pending: todo.length, copied: 0, failed: 0, skippedLarge: 0, errors: [] };

  for (const b of todo) {
    if (Date.now() - started > budgetMs) break;
    if (b.size > MAX_BLOB_BYTES) { out.skippedLarge++; continue; }
    try {
      const res = await withTimeout(`reading ${b.pathname} from Blob`, 15_000, get(b.pathname, { access: 'private' }));
      if (!res || res.statusCode !== 200 || !res.stream) throw new Error('could not read from Blob');
      const file = await withTimeout(`uploading ${b.pathname} to Drive`, 20_000, drive.files.create({
        requestBody: { name: flatName(b.pathname, b.uploadedAt), parents: [dir], appProperties: { pathname: b.pathname } },
        media: { mimeType: res.blob?.contentType || 'application/octet-stream', body: Readable.fromWeb(res.stream) },
        fields: 'id', supportsAllDrives: true
      }));
      await query(
        `INSERT INTO offsite_backup_blobs (pathname, uploaded_at, size_bytes, drive_id) VALUES ($1,$2,$3,$4)
         ON CONFLICT DO NOTHING`,
        [b.pathname, new Date(b.uploadedAt).toISOString(), b.size, file.data.id]
      );
      out.copied++;
    } catch (e) {
      out.failed++;
      if (out.errors.length < 5) out.errors.push(`${b.pathname}: ${e?.message || e}`);
    }
  }
  out.pending = todo.length - out.copied - out.skippedLarge;
  return out;
}

// One sentence for why a pass failed. The route used to answer 500 with the
// reasons nested under `tracker` / `blobs` and no top-level `error`, so the
// heartbeat stored nothing and "has run 625x and never succeeded" came with no
// cause attached. Google's "Service Accounts do not have storage quota" lands
// here too: a service account cannot own files in a person's My Drive, only in
// a shared drive.
export function summariseBackupFailure(r) {
  const parts = [];
  if (r?.error) parts.push(r.error);
  if (r?.tracker?.error) parts.push(`tracker copy: ${r.tracker.error}`);
  if (r?.blobs?.error) parts.push(`file copy: ${r.blobs.error}`);
  if (r?.database?.error) parts.push(`database copy: ${r.database.error}`);
  if (r?.blobs?.failed) parts.push(`${r.blobs.failed} file(s) failed${r.blobs.errors?.[0] ? ` (e.g. ${r.blobs.errors[0]})` : ''}`);
  return parts.join('; ').slice(0, 280) || 'unknown failure';
}

export async function runOffsiteBackup() {
  if (!offsiteConfigured()) return { ok: true, dormant: true, note: 'BACKUP_DRIVE_FOLDER_ID is not set' };
  if (!isProduction()) return { ok: true, dormant: true, note: 'only production backs up' };
  if (!hasDb()) return { ok: false, error: 'no database' };
  const drive = driveClient();
  const tracker = await withTimeout('copying the tracker to Drive', 20_000, backupTracker(drive)).catch((e) => ({ error: e?.message || String(e) }));
  const blobs = await withTimeout('copying files to Drive', 32_000, backupBlobs(drive)).catch((e) => ({ error: e?.message || String(e) }));
  const ok = !tracker.error && !blobs.error && !blobs.failed;
  return { ok, tracker, blobs };
}

// ── The database ────────────────────────────────────────────────────────────
export const DB_ON_KEY = 'db_offsite_backup';
export const DB_LAST_KEY = 'db_offsite_last';
export const DB_KEEP = 14;
export const DB_MAX_TABLE_BYTES = 600 * 1024 * 1024; // on disk, before compression
const DB_BUDGET_MS = 120_000;
const DB_NAME = /^db-\d{4}-\d{2}-\d{2}\.json\.gz$/;
const DB_MARK = 'database';
const SHARED = { supportsAllDrives: true, includeItemsFromAllDrives: true };

export const driveForBackup = () => driveClient();

/** Why a database copy cannot go in the backup folder, or null. Reads only. */
export async function dbFolderProblem(drive) {
  if (!FOLDER()) return 'BACKUP_DRIVE_FOLDER_ID is not set, so there is no backup folder.';
  let f;
  try {
    f = (await withTimeout('opening the backup folder', 15_000, drive.files.get({ fileId: FOLDER(), fields: 'id,name,driveId,capabilities(canAddChildren)', supportsAllDrives: true }))).data;
  } catch (e) { return `I cannot open the backup folder (${e?.message || e}).`; }
  if (!f.driveId) return 'The backup folder is in a personal My Drive. The website signs in as a service account, which has no storage there and cannot own files. Put the folder in a Shared drive and add the service account as Content manager.';
  if (f.capabilities && f.capabilities.canAddChildren === false) return 'The service account is not allowed to add files to the backup folder.';
  try {
    const p = await withTimeout('reading who can see the folder', 15_000, drive.permissions.list({ fileId: FOLDER(), fields: 'permissions(type)', supportsAllDrives: true }));
    if ((p.data.permissions || []).some((x) => x.type === 'anyone' || x.type === 'domain')) {
      return 'The backup folder is shared by link or with a whole domain. A database copy holds all customer data, so share it with named people only.';
    }
  } catch { /* some roles cannot list permissions */ }
  return null;
}

export async function backupDatabase(drive, { now = new Date(), budgetMs = DB_BUDGET_MS, maxTableBytes = DB_MAX_TABLE_BYTES } = {}) {
  const day = now.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
  const name = `db-${day}.json.gz`;
  const problem = await dbFolderProblem(drive);
  if (problem) throw new Error(problem);
  const dir = await withTimeout('opening the database folder', 20_000, subfolder(drive, 'database'));
  const inDir = async () => (await withTimeout('listing database copies', 20_000, drive.files.list({
    q: `'${dir}' in parents and trashed = false`, fields: 'files(id,name,appProperties)', pageSize: 1000, ...SHARED
  }))).data.files || [];
  if ((await inDir()).some((f) => f.name === name)) return { already: name };

  const { total, tables } = await tableSizes({ query });
  if (total > maxTableBytes) {
    throw new Error(`the database is ${Math.round(total / 1048576)} MB (largest table ${tables[0]?.name}), too big to copy from the website. Nothing was written; run npm run backup on a computer.`);
  }
  const made = await dumpGzip({ deadline: Date.now() + budgetMs });
  if (!made.rowCount) throw new Error('the dump holds no rows, so it was not uploaded');

  // Uploaded under a working name: only a checked copy ever carries the real one.
  const file = (await withTimeout('uploading the database copy', 60_000, drive.files.create({
    requestBody: { name: `${name}.unchecked`, parents: [dir], appProperties: { bb: DB_MARK, rows: String(made.rowCount) } },
    media: { mimeType: 'application/gzip', body: Readable.from([made.buffer]) },
    fields: 'id', supportsAllDrives: true
  }))).data;
  try {
    const check = async () => {
      const res = await drive.files.get({ fileId: file.id, alt: 'media', supportsAllDrives: true }, { responseType: 'stream' });
      return countGzip(res.data);
    };
    const got = await withTimeout('reading the uploaded copy back', 60_000, check());
    const off = Object.keys(made.counts).filter((t) => got.counts[t] !== made.counts[t]);
    if (off.length || got.rowCount !== made.rowCount) throw new Error(`row counts differ (${off.slice(0, 3).join(', ') || 'total'})`);
  } catch (e) {
    await drive.files.update({ fileId: file.id, requestBody: { trashed: true }, supportsAllDrives: true }).catch(() => {});
    throw new Error(`the uploaded copy did not check out: ${e?.message || e}`);
  }
  await drive.files.update({ fileId: file.id, requestBody: { name }, supportsAllDrives: true });

  // Only this job's own dated dumps are ever binned.
  const mine = (await inDir()).filter((f) => DB_NAME.test(f.name) && f.appProperties?.bb === DB_MARK)
    .sort((a, b) => b.name.localeCompare(a.name));
  let removed = 0, notRemoved = 0;
  for (const old of mine.slice(DB_KEEP)) {
    try { await drive.files.update({ fileId: old.id, requestBody: { trashed: true }, supportsAllDrives: true }); removed += 1; }
    catch { notRemoved += 1; }
  }
  return { copied: name, rows: made.rowCount, tables: Object.keys(made.counts).length, bytes: made.buffer.length, removed, notRemoved };
}

/** The scheduled pass. Does nothing unless the owner has switched it on. */
export async function runDatabaseBackup({ drive = null, now = new Date() } = {}) {
  if (!hasDb()) return { off: true };
  let setting;
  try { setting = await getSettingStrict(DB_ON_KEY, null); } catch (e) { return { error: `could not read whether it is switched on (${e?.message || e})` }; }
  if (setting?.on !== true) return { off: true };
  if (!isProduction()) return { dormant: 'only production backs up' };
  if (!drive && !offsiteConfigured()) return { error: 'switched on, but the backup folder or Google credentials are not set' };
  let r;
  try { r = await backupDatabase(drive || driveClient(), { now }); } catch (e) { r = { error: e?.message || String(e) }; }
  if (!r.already) {
    // The last GOOD copy is kept when a later one fails.
    const last = await getSettingStrict(DB_LAST_KEY, {}).catch(() => ({}));
    await setSetting(DB_LAST_KEY, r.error
      ? { ...last, error: String(r.error).slice(0, 300), errorAt: now.toISOString() }
      : { at: now.toISOString(), name: r.copied, rows: r.rows, tables: r.tables, bytes: r.bytes }).catch(() => {});
  }
  return r;
}

// For the health email: how stale is each half?
export async function offsiteStatus() {
  try {
    const { rows } = await query(
      `SELECT count(*)::int AS copied, max(backed_up_at) AS last_blob FROM offsite_backup_blobs`);
    return rows[0];
  } catch { return null; }
}
