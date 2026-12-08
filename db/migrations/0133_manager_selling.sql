-- The Manager's selling desk (lib/manager-next40-selling.js). Mirrors
-- ensureSellingDeskSchema() there. manager_auto_sends already exists.
CREATE TABLE IF NOT EXISTS manager_hc_fb_posts (
  sku text PRIMARY KEY,
  posted_at timestamptz NOT NULL DEFAULT now(),
  taken_down_at timestamptz
);

CREATE TABLE IF NOT EXISTS manager_hc_descriptions (
  sku text PRIMARY KEY,
  body text NOT NULL,
  saved_by text,
  saved_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS manager_hc_reschedules (
  id serial PRIMARY KEY,
  job_id int NOT NULL,
  wanted_date date NOT NULL,
  window_start text,
  window_end text,
  note text,
  status text NOT NULL DEFAULT 'open',
  recorded_by text,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);

CREATE TABLE IF NOT EXISTS manager_hc_registrations (
  sku text PRIMARY KEY,
  invoice_number text,
  serial text,
  status text NOT NULL,
  reference text,
  recorded_by text,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS manager_auto_sends (
  job text NOT NULL,
  ref text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'claimed',
  sent_to text,
  body text,
  reason text,
  PRIMARY KEY (job, ref)
);
