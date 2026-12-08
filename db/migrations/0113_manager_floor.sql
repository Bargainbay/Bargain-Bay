-- The Manager on the floor (lib/manager-more-floor.js, which also creates these at
-- runtime). Intake notes said out loud (never a test result or a Condition), the
-- tools and supplies list, and which stops a customer has confirmed.
CREATE TABLE IF NOT EXISTS manager_intake_notes (
  id serial PRIMARY KEY,
  sku text NOT NULL,
  role text NOT NULL,           -- cleaner | tech
  answers jsonb NOT NULL,
  recorded_by text,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS manager_supplies (
  key text PRIMARY KEY,
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'consumable',   -- tool | consumable
  qty numeric(10,1),
  low_at numeric(10,1),
  flagged boolean NOT NULL DEFAULT false,
  note text,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS manager_stop_confirms (
  job_id int NOT NULL,
  job_date date NOT NULL,
  note text,
  confirmed_by text,
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, job_date)
);
