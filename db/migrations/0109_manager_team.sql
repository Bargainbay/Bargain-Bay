-- The Manager's team records (lib/manager-next-team.js): sick calls, the owner's
-- own interview notes, truck checks, auctions to watch, and which units have
-- already been offered as new-arrival posts. Mirrors ensureTeamSchema().
CREATE TABLE IF NOT EXISTS manager_absences (
  id serial PRIMARY KEY, who text NOT NULL, who_email text, day date NOT NULL,
  recorded_by text, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (who, day)
);
CREATE TABLE IF NOT EXISTS manager_hiring_notes (
  id serial PRIMARY KEY, applicant text NOT NULL, role text, note text NOT NULL,
  recorded_by text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS manager_truck_checks (
  id serial PRIMARY KEY, vehicle text NOT NULL, vehicle_id int, driver text, day date NOT NULL,
  defects text[] NOT NULL DEFAULT '{}', recorded_by text, created_at timestamptz NOT NULL DEFAULT now(),
  fixed_at timestamptz, fixed_note text
);
CREATE TABLE IF NOT EXISTS manager_auctions (
  id serial PRIMARY KEY, name text NOT NULL, on_date date NOT NULL, note text,
  status text NOT NULL DEFAULT 'watching', recorded_by text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS manager_arrivals_seen (
  sku text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now()
);
