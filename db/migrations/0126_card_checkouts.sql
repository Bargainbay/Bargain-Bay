-- One row per Clover hosted-checkout session we opened. The webhook is matched on session_id;
-- amount_cents is what we asked for, so a payment for any other amount is never accepted.
CREATE TABLE IF NOT EXISTS card_checkouts (
  id           serial PRIMARY KEY,
  session_id   text NOT NULL UNIQUE,
  order_id     integer,
  invoice_id   integer,
  amount_cents integer NOT NULL,
  status       text NOT NULL DEFAULT 'open',
  payment_id   text,
  note         text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  paid_at      timestamptz
);
CREATE INDEX IF NOT EXISTS idx_card_checkouts_order ON card_checkouts (order_id);
