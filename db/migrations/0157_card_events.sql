-- Card payments that did not go through, so staff can see what happened.
CREATE TABLE IF NOT EXISTS card_events (
  id serial PRIMARY KEY, checkout_id integer, order_id integer, invoice_id integer, amount_cents integer,
  kind text NOT NULL, payment_id text, detail text, created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS idx_card_events_payment ON card_events (payment_id, kind) WHERE payment_id IS NOT NULL;
