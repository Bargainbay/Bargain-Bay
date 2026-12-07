// Creates the tables of migration 0091 on first use, so the features work before anyone presses
// "Run schema migration". The migration is the definition; keep the two the same.
import { query } from './db';

let ensured = null;
export function ensureGrowthSchema() {
  if (ensured) return ensured;
  ensured = (async () => {
    await query(`CREATE TABLE IF NOT EXISTS stock_alerts (
      id serial PRIMARY KEY,
      channel text NOT NULL CHECK (channel IN ('email','sms')),
      contact text NOT NULL,
      collection text NOT NULL,
      max_price int,
      max_width int,
      seen_skus text[] NOT NULL DEFAULT '{}',
      evidence text NOT NULL,
      ip text,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      last_sent_at timestamptz,
      sent_count int NOT NULL DEFAULT 0,
      cancelled_at timestamptz
    )`);
    await query(`ALTER TABLE stock_alerts ADD COLUMN IF NOT EXISTS sizes int[] NOT NULL DEFAULT '{}'`);
    await query('CREATE INDEX IF NOT EXISTS idx_stock_alerts_live ON stock_alerts (channel, contact) WHERE cancelled_at IS NULL');
    await query(`CREATE TABLE IF NOT EXISTS review_reminders (
      order_id int PRIMARY KEY,
      email text NOT NULL,
      status text NOT NULL DEFAULT 'claimed',
      claimed_at timestamptz NOT NULL DEFAULT now()
    )`);
  })().catch((e) => { ensured = null; throw e; });
  return ensured;
}
// A different database (tests) has none of it yet.
export const resetGrowthSchema = () => { ensured = null; };
