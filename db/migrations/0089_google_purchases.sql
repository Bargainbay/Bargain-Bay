-- Website orders waiting to be reported to Google Analytics as a purchase, which happens only once they are PAID.
-- A row is written at online checkout when the shopper's browser carried Google's cookie, so the sale can be tied
-- back to the visit (and the ad) that made it. No row means never report.
CREATE TABLE IF NOT EXISTS google_purchases (
  order_id   integer PRIMARY KEY,
  client_id  text NOT NULL,
  session_id text,
  claimed_at timestamptz,
  sent_at    timestamptz,
  attempts   integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
