-- The two things the Manager's buying analysis has to write down: who is waiting
-- for what, and a two-price test. Neither changes a price or messages anybody.
-- Mirrored by ensureBuyingSchema() in lib/manager-brain-buying.js.
CREATE TABLE IF NOT EXISTS manager_wishlist (
  id         serial PRIMARY KEY,
  who        text NOT NULL,
  contact    text,
  wants      text NOT NULL,
  max_price  numeric(10,2),
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at  timestamptz
);

CREATE TABLE IF NOT EXISTS manager_price_tests (
  id         serial PRIMARY KEY,
  sku_a      text NOT NULL,
  price_a    numeric(10,2) NOT NULL,
  sku_b      text NOT NULL,
  price_b    numeric(10,2) NOT NULL,
  created_by text,
  started_at timestamptz NOT NULL DEFAULT now(),
  closed_at  timestamptz
);
