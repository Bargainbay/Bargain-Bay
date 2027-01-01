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
      CREATE TABLE IF NOT EXISTS card_events (
        id serial PRIMARY KEY, checkout_id integer, order_id integer, invoice_id integer, amount_cents integer,
        kind text NOT NULL, payment_id text, detail text, created_at timestamptz NOT NULL DEFAULT now());
      CREATE UNIQUE INDEX IF NOT EXISTS idx_card_events_payment ON card_events (payment_id, kind) WHERE payment_id IS NOT NULL;
    `).catch((e) => { ready = null; throw e; });
  }
  return ready;
}
