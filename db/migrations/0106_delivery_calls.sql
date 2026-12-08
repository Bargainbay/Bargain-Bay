-- Calls between the delivery crew and clients, placed through our own number so
-- they are recorded. Also created at runtime by ensureCallSchema() in
-- lib/delivery-calls.js.
CREATE TABLE IF NOT EXISTS delivery_calls (
  id serial PRIMARY KEY,
  job_id integer,
  driver_id integer,
  driver_name text,
  direction text NOT NULL DEFAULT 'out',
  customer_name text,
  customer_phone text NOT NULL,
  driver_phone text,
  call_sid text,
  recording_sid text,
  duration_sec integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_delivery_calls_phone ON delivery_calls (customer_phone, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_delivery_calls_job ON delivery_calls (job_id);
