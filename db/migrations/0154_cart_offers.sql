-- One-off "extra 5% if you check out within 30 minutes" offers emailed for abandoned carts.
CREATE TABLE IF NOT EXISTS cart_offers (
  id            serial PRIMARY KEY,
  cart_id       int,
  email         text NOT NULL,
  skus          text[] NOT NULL,
  pct           numeric(5,2) NOT NULL,
  claim_by      timestamptz NOT NULL,
  sent_at       timestamptz,
  claimed_at    timestamptz,
  expires_at    timestamptz,
  used_order_id int,
  used_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cart_offers_email ON cart_offers(email);
