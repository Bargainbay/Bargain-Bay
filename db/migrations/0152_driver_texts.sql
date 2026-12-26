-- Texts a driver sends a delivery client from a stop (lib/driver-texts.js).
CREATE TABLE IF NOT EXISTS driver_texts (
  id             serial PRIMARY KEY,
  job_id         integer NOT NULL,
  driver_id      integer NOT NULL,
  customer_phone text NOT NULL,
  body           text NOT NULL,
  via            text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_driver_texts_phone ON driver_texts (customer_phone, created_at DESC);
