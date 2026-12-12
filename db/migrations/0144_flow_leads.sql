-- The call queue (lib/flow-leads.js): one row per person who is waiting to be called, the
-- 10-minute callback clock on it, and what happened. Ideas 201-250.
CREATE TABLE IF NOT EXISTS flow_lead_items (
  id               serial PRIMARY KEY,
  kind             text NOT NULL CHECK (kind IN ('lead', 'task')),
  ref              integer NOT NULL,           -- leads.id or customer_tasks.id
  phone_key        text,
  name             text,
  source           text,
  state            text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'calling', 'retry', 'done')),
  assigned_to      text,
  version          integer NOT NULL DEFAULT 0, -- every change checks it, so two runs cannot both pass a lead
  clock_at         timestamptz,
  attempts         integer NOT NULL DEFAULT 0,
  retry_at         timestamptz,
  misses           integer NOT NULL DEFAULT 0,
  missed_by        text[] NOT NULL DEFAULT '{}',
  hot              boolean NOT NULL DEFAULT false,
  value            numeric(12,2),
  tapped_at        timestamptz,
  result           text,
  result_at        timestamptz,
  seen_activity_id integer NOT NULL DEFAULT 0,
  lead_created_at  timestamptz NOT NULL,
  enrolled_at      timestamptz NOT NULL DEFAULT now(),
  promised_by      timestamptz,
  owner_alerted_at timestamptz,
  team_posted_at   timestamptz,
  closed_at        timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_flow_lead_items_ref ON flow_lead_items (kind, ref);
CREATE UNIQUE INDEX IF NOT EXISTS uq_flow_lead_items_phone ON flow_lead_items (phone_key) WHERE closed_at IS NULL AND phone_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_flow_lead_items_open ON flow_lead_items (state, assigned_to) WHERE closed_at IS NULL;

CREATE TABLE IF NOT EXISTS flow_lead_events (
  id      serial PRIMARY KEY,
  item_id integer,
  rep     text,
  type    text NOT NULL,   -- assigned | missed | tapped | result | clockout_reason
  detail  text,
  minutes numeric(10,1),
  at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_flow_lead_events_at ON flow_lead_events (at, type);

CREATE TABLE IF NOT EXISTS flow_lead_reps (
  email     text PRIMARY KEY,
  status    text NOT NULL DEFAULT 'available',
  status_at timestamptz NOT NULL DEFAULT now()
);

-- Claimed before anything is sent, so nothing can go twice. item_id 0 = not about one lead.
CREATE TABLE IF NOT EXISTS flow_lead_texts (
  item_id integer NOT NULL,
  kind    text NOT NULL,
  status  text NOT NULL DEFAULT 'claimed',
  body    text,
  at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, kind)
);

CREATE TABLE IF NOT EXISTS flow_lead_asks (
  id       serial PRIMARY KEY,
  item_id  integer NOT NULL,
  kind     text NOT NULL CHECK (kind IN ('photos', 'question')),
  question text,
  answer   text,
  asked_by text,
  asked_at timestamptz NOT NULL DEFAULT now(),
  done_by  text,
  done_at  timestamptz
);
