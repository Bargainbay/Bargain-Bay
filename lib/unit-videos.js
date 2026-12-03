// The walk-around video of one physical unit: the shopper sees every side and
// every dent before buying.
//
// Same reasoning as unit_photos: its own table keyed by SKU, joined on read, so a
// tracker sync can never wipe it. The file goes straight from the phone to the
// PRIVATE Blob store (a video is far bigger than a function's request limit);
// this row is written afterwards and is what makes it public.
import { del, head } from '@vercel/blob';
import { hasDb, query } from './db';
import { videoPrefix, videoType, MAX_VIDEO_BYTES } from './video-rules';

let _schema = null;
export function ensureUnitVideoSchema() {
  if (!hasDb()) return Promise.resolve();
  if (!_schema) {
    _schema = query(`
      CREATE TABLE IF NOT EXISTS unit_videos (
        id           serial PRIMARY KEY,
        sku          text NOT NULL UNIQUE,
        path         text NOT NULL,
        content_type text,
        size_bytes   bigint,
        created_by   text,
        created_at   timestamptz DEFAULT now()
      );
    `).catch((e) => { _schema = null; throw e; });
  }
  return _schema;
}

const publicUrl = (r) => `/api/video/${r.id}`;
const removeBlob = async (path, remove) => {
  try { if (path) await remove(path); } catch (e) { console.error('unit video blob delete failed', e?.message || e); }
};

// Record a finished upload. The browser only says where it put the file; the size
// and type are read back from the store, and the path must sit under this unit.
// A unit has ONE video: a new one replaces the old.
export async function saveUnitVideo(sku, pathname, { createdBy, inspect = head, remove = del } = {}) {
  if (!hasDb()) throw new Error('Database not configured (POSTGRES_URL).');
  const id = String(sku || '').trim();
  const path = String(pathname || '');
  if (!id) throw new Error('Missing SKU.');
  if (!path.startsWith(videoPrefix(id)) || path.includes('..')) throw new Error('That upload does not belong to this unit.');
  let meta;
  try { meta = await inspect(path); } catch { throw new Error('The upload did not finish. Please try again.'); }
  const type = videoType({ type: meta?.contentType, name: path });
  if (!meta?.size || meta.size > MAX_VIDEO_BYTES || !type) {
    await removeBlob(path, remove);
    throw new Error('That file is not a video we can use.');
  }
  await ensureUnitVideoSchema();
  const old = await query('DELETE FROM unit_videos WHERE sku = $1 RETURNING path', [id]);
  const { rows } = await query(
    `INSERT INTO unit_videos (sku, path, content_type, size_bytes, created_by)
     VALUES ($1,$2,$3,$4,$5) RETURNING id, sku, size_bytes, created_at`,
    [id, path, type, meta.size, createdBy || null]
  );
  for (const r of old.rows) if (r.path !== path) await removeBlob(r.path, remove);
  return { ...rows[0], url: publicUrl(rows[0]) };
}

export async function deleteUnitVideo(id, { remove = del } = {}) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensureUnitVideoSchema();
  const { rows } = await query('DELETE FROM unit_videos WHERE id = $1 RETURNING sku, path', [Number(id)]);
  if (!rows.length) return { deleted: 0 };
  await removeBlob(rows[0].path, remove);
  return { deleted: 1, sku: rows[0].sku };
}

// Read paths run no DDL and soft-fail to "no video": the storefront must render
// whether or not the table exists yet.
export async function videosBySku(skus = []) {
  const map = new Map();
  const list = [...new Set((skus || []).map((s) => String(s || '').trim()).filter(Boolean))];
  if (!hasDb() || !list.length) return map;
  try {
    const { rows } = await query('SELECT id, sku FROM unit_videos WHERE sku = ANY($1)', [list]);
    for (const r of rows) map.set(r.sku, { id: r.id, url: publicUrl(r) });
  } catch (e) {
    if (e?.code !== '42P01') console.error('unit videos read failed', e?.message || e); // no table until the first video
  }
  return map;
}

export async function unitVideo(sku) {
  return (await videosBySku([sku])).get(String(sku || '').trim()) || null;
}

export async function videoFile(id) {
  if (!hasDb() || !Number.isInteger(Number(id)) || Number(id) <= 0) return null;
  try {
    const { rows } = await query('SELECT path, content_type FROM unit_videos WHERE id = $1', [Number(id)]);
    return rows[0] || null;
  } catch { return null; }
}
