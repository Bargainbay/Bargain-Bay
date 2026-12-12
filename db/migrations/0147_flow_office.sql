-- Customer service cases, tomorrow's lock, close of day and office warnings (ideas 341-400).
CREATE TABLE IF NOT EXISTS flow_cases (
  id serial PRIMARY KEY,
  kind text NOT NULL DEFAULT 'other',
  detail text NOT NULL DEFAULT '',
  name text, phone text, phone_key text, email text,
  address text, address_key text,
  order_id int, order_number text, sku text, ticket_id int, job_id int,
  is_client boolean NOT NULL DEFAULT false,
  angry boolean NOT NULL DEFAULT false,
  owner_email text,
  next_date date,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'open',
  checks jsonb NOT NULL DEFAULT '{}'::jsonb,
  part text, part_eta date,
  decision_ask text, decision text, decision_note text, decided_at timestamptz,
  goodwill text,
  resolved_at timestamptz, client_confirmed_at timestamptz, closed_at timestamptz, closed_note text,
  last_client_at timestamptz,
  source text NOT NULL DEFAULT 'manual',
  source_ref text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_flow_cases_open ON flow_cases (next_date) WHERE status <> 'closed';
CREATE INDEX IF NOT EXISTS idx_flow_cases_phone ON flow_cases (phone_key);

CREATE TABLE IF NOT EXISTS flow_case_events (
  id serial PRIMARY KEY,
  case_id int NOT NULL REFERENCES flow_cases(id) ON DELETE CASCADE,
  by_name text, note text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);

-- One row per message, claimed before it goes, so it can never go twice.
CREATE TABLE IF NOT EXISTS flow_office_sends (
  key text PRIMARY KEY,
  switch_key text NOT NULL,
  case_id int, job_id int,
  to_phone text, to_email text, body text,
  status text NOT NULL DEFAULT 'claimed',
  at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS flow_office_locks (
  day date PRIMARY KEY,
  snapshot jsonb NOT NULL,
  locked_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS flow_office_changes (
  id serial PRIMARY KEY,
  day date NOT NULL, job_id int NOT NULL, change text NOT NULL,
  reason text, reason_by text,
  at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (day, job_id, change)
);
CREATE TABLE IF NOT EXISTS flow_office_closes (
  day date PRIMARY KEY,
  closed_by text, reason text,
  open_items jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS flow_office_warnings (
  id serial PRIMARY KEY,
  who text NOT NULL, standard text NOT NULL, week date NOT NULL,
  detail text,
  decision text, decided_by text, decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (who, standard, week)
);
