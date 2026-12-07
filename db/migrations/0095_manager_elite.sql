-- The Manager's habits: decision log, weekly test, causes of failures, customer ratings, lead pings.
CREATE TABLE IF NOT EXISTS manager_decisions (
  id serial PRIMARY KEY, decision text NOT NULL, expect text, check_on date NOT NULL,
  status text NOT NULL DEFAULT 'open', outcome text, created_by text,
  created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz
);
CREATE TABLE IF NOT EXISTS manager_experiments (
  id serial PRIMARY KEY, title text NOT NULL, metric text NOT NULL, baseline numeric(12,2),
  starts_on date NOT NULL, ends_on date NOT NULL, status text NOT NULL DEFAULT 'running',
  result numeric(12,2), note text, created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_manager_experiment_running ON manager_experiments (status) WHERE status = 'running';
CREATE TABLE IF NOT EXISTS manager_postmortems (
  kind text NOT NULL, ref int NOT NULL, cause text NOT NULL, fix text, created_by text,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (kind, ref)
);
CREATE TABLE IF NOT EXISTS customer_pulse (
  id serial PRIMARY KEY, job_id int NOT NULL UNIQUE, phone text NOT NULL, name text,
  sent_at timestamptz NOT NULL DEFAULT now(), score int, comment text, replied_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_customer_pulse_phone ON customer_pulse (phone, sent_at DESC);
CREATE TABLE IF NOT EXISTS manager_lead_pings (
  lead_id int NOT NULL, level int NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (lead_id, level)
);
ALTER TABLE manager_calls ADD COLUMN IF NOT EXISTS realtime_seconds int;
ALTER TABLE manager_calls ADD COLUMN IF NOT EXISTS realtime_n int;
ALTER TABLE manager_calls ADD COLUMN IF NOT EXISTS realtime_text text;
ALTER TABLE manager_calls ADD COLUMN IF NOT EXISTS realtime_said text;
