-- Arrival alerts a shopper asked for, and the one review reminder an order may get.
CREATE TABLE IF NOT EXISTS stock_alerts (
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
);
CREATE INDEX IF NOT EXISTS idx_stock_alerts_live ON stock_alerts (channel, contact) WHERE cancelled_at IS NULL;

CREATE TABLE IF NOT EXISTS review_reminders (
  order_id int PRIMARY KEY,
  email text NOT NULL,
  status text NOT NULL DEFAULT 'claimed',
  claimed_at timestamptz NOT NULL DEFAULT now()
);
