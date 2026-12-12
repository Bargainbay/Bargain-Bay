// The one table the 100-ideas commands share (migration 0144). Also created here
// so a deploy works before anybody presses "Run schema migration".
import { query } from './db';

export async function ensureStore() {
  await query(`CREATE TABLE IF NOT EXISTS manager_hundred (
    kind text NOT NULL, ref text NOT NULL, data jsonb NOT NULL DEFAULT '{}'::jsonb,
    by_name text, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (kind, ref))`);
}

export async function keep(kind, ref, data = {}, by = null) {
  await ensureStore();
  await query(`INSERT INTO manager_hundred (kind, ref, data, by_name) VALUES ($1,$2,$3,$4)
    ON CONFLICT (kind, ref) DO UPDATE SET data = EXCLUDED.data, by_name = EXCLUDED.by_name, at = now()`,
  [kind, String(ref), JSON.stringify(data), by]);
}

export async function kept(kind) {
  await ensureStore();
  const { rows } = await query('SELECT ref, data, by_name, at FROM manager_hundred WHERE kind = $1 ORDER BY at DESC LIMIT 500', [kind]);
  return rows;
}

export async function forget(kind, ref) {
  await ensureStore();
  await query('DELETE FROM manager_hundred WHERE kind = $1 AND ref = $2', [kind, String(ref)]);
}
