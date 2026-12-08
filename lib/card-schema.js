// Its own module with only a db import: lib/reservations needs it and must not pull in invoices.
import { hasDb, query } from './db';

let ready = null;
export function ensureCardSchema() {
  if (!hasDb()) return Promise.resolve();
  if (!ready) {
    ready = query(`
      CREATE TABLE IF NOT EXISTS card_checkouts (
        id serial PRIMARY KEY, session_id text NOT NULL UNIQUE, order_id integer, invoice_id integer,
        amount_cents integer NOT NULL, status text NOT NULL DEFAULT 'open', payment_id text, note text,
        created_at timestamptz NOT NULL DEFAULT now(), paid_at timestamptz);
      CREATE INDEX IF NOT EXISTS idx_card_checkouts_order ON card_checkouts (order_id);
    `).catch((e) => { ready = null; throw e; });
  }
  return ready;
}
