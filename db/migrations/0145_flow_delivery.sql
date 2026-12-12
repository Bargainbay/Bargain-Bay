-- Delivery follow-through (ideas 251-300). One row per stop per day for what the
-- client and crew said, and a ledger of every message. The unique ref is the
-- claim that stops a message going twice. Also created at runtime by
-- ensureFlowDeliverySchema() in lib/flow-delivery.js.
CREATE TABLE IF NOT EXISTS flow_delivery_stops (
  job_id      integer NOT NULL,
  day         date NOT NULL,
  asked_at    timestamptz,
  confirmed_at timestamptz,
  change_at   timestamptz,
  bad_number  boolean NOT NULL DEFAULT false,
  offered     jsonb,
  picked      text,
  not_home_at timestamptz,
  reason      text,
  reason_at   timestamptz,
  apology_at  timestamptz,
  apology_done_at timestamptz,
  apology     text,
  PRIMARY KEY (job_id, day)
);
CREATE TABLE IF NOT EXISTS flow_delivery_msgs (
  id        serial PRIMARY KEY,
  ref       text UNIQUE,
  job_id    integer,
  day       date,
  direction text NOT NULL DEFAULT 'out',
  kind      text NOT NULL,
  phone     text,
  body      text,
  eta       timestamptz,
  status    text NOT NULL DEFAULT 'claimed',
  by_name   text,
  at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_flow_delivery_msgs_job ON flow_delivery_msgs (job_id, at);
CREATE INDEX IF NOT EXISTS idx_flow_delivery_msgs_phone ON flow_delivery_msgs (phone, at);
