-- The Manager's records: contracts out for signature, privacy requests, and which
-- emailed receipt has already been filed. Mirrors ensureRecordsSchema in
-- lib/manager-next40-records.js.
CREATE TABLE IF NOT EXISTS manager_hr_contracts (
  id serial PRIMARY KEY, party text NOT NULL, title text NOT NULL, sent_on date NOT NULL, chase_on date, note text,
  status text NOT NULL DEFAULT 'waiting', done_on date, added_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS manager_hr_privacy (
  id serial PRIMARY KEY, name text, email text, phone text, kind text NOT NULL, received_on date NOT NULL, due_on date NOT NULL,
  note text, exported_at timestamptz, status text NOT NULL DEFAULT 'open', closed_on date, closed_note text,
  added_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS manager_hr_receipts (
  source_ref text PRIMARY KEY, receipt_id int, at timestamptz NOT NULL DEFAULT now());
