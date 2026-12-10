// Pictures in the team chat: shrink, strip, store privately, read back.
//
// The picture is decoded and RE-ENCODED, never stored as uploaded, so a phone's
// GPS position does not travel round the crew with it. The blob is private; the
// only way to see one is /api/team?photo=<id>, behind the channel's own rights.
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { put, get } from '@vercel/blob';
import { query } from './db';

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_EDGE = 1600;

const blobStore = {
  async put(path, buffer) {
    if (!process.env.BLOB_READ_WRITE_TOKEN) throw new Error('Photo storage is not configured (BLOB_READ_WRITE_TOKEN).');
    const res = await put(path, buffer, { access: 'private', addRandomSuffix: false, contentType: 'image/jpeg' });
    return res.pathname;
  },
  async get(path) {
    const res = await get(path, { access: 'private' });
    return res && res.statusCode === 200 ? res.stream : null;
  }
};
let store = blobStore;
/** Tests only: swap the Blob store for something in memory. */
export const __useTestPhotoStore = (s) => { store = s || blobStore; };

// So a message can be saved before anybody has pressed "Run schema migration".
let _columns = null;
function ensureColumns() {
  if (!_columns) {
    _columns = query(`
      ALTER TABLE team_messages ADD COLUMN IF NOT EXISTS photo_path text;
      ALTER TABLE team_messages ADD COLUMN IF NOT EXISTS photo_w int;
      ALTER TABLE team_messages ADD COLUMN IF NOT EXISTS photo_h int;
    `).catch((e) => { _columns = null; throw e; });
  }
  return _columns;
}

/** file: a Blob/File from a form. -> { ok, path, width, height } or { ok: false, error } */
export async function saveTeamPhoto(file) {
  if (!file?.size) return { ok: false, error: 'That photo is empty.' };
  if (file.size > MAX_BYTES) return { ok: false, error: 'That photo is over 12 MB.' };
  let out;
  try {
    out = await sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 100_000_000 })
      .rotate()
      .resize({ width: MAX_EDGE, height: MAX_EDGE, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
  } catch {
    return { ok: false, error: 'That file is not a photo we can read.' };
  }
  try {
    await ensureColumns();
    const path = await store.put(`team/${randomUUID()}.jpg`, out.data);
    return { ok: true, path, width: out.info.width, height: out.info.height };
  } catch (e) {
    console.error('team photo upload failed', e?.message || e);
    return { ok: false, error: 'Could not save that photo. Try again.' };
  }
}

export const readTeamPhoto = (path) => store.get(path);
