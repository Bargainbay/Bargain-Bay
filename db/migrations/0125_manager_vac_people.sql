-- The Manager's people stand-in records (lib/manager-vac-people.js). Mirrors ensureVacPeopleSchema().
CREATE TABLE IF NOT EXISTS manager_vp_staff_notes (
  id serial PRIMARY KEY, person text NOT NULL, person_email text,
  kind text NOT NULL CHECK (kind IN ('feedback','warning')), note text NOT NULL, happened_on date NOT NULL,
  review text CHECK (review IN ('keep','set_aside')), review_note text, reviewed_at timestamptz,
  recorded_by text, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS manager_vp_applicants (
  id serial PRIMARY KEY, name text NOT NULL, role text, email text, licence text, experience_years numeric,
  days text[] NOT NULL DEFAULT '{}', certificates text[] NOT NULL DEFAULT '{}', start_on date, notes text,
  interview_on date, interview_time text, interview_where text, invite_subject text, invite_body text,
  invite_sent_at timestamptz, recorded_by text, created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS manager_vp_applicants_name ON manager_vp_applicants (lower(name));
CREATE TABLE IF NOT EXISTS manager_vp_criteria (
  role text PRIMARY KEY, criteria jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS manager_vp_training (
  id serial PRIMARY KEY, person text NOT NULL, person_email text, role text NOT NULL, started_on date NOT NULL,
  plan jsonb NOT NULL, done jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS manager_vp_training_person ON manager_vp_training (lower(person), role);
CREATE TABLE IF NOT EXISTS manager_vp_rules (
  topic text PRIMARY KEY, method text NOT NULL, names text[] NOT NULL DEFAULT '{}', note text,
  updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS manager_vp_disputes (
  id serial PRIMARY KEY, topic text NOT NULL, about text NOT NULL, people text[] NOT NULL,
  status text NOT NULL CHECK (status IN ('ruled','held','closed')), winner text, why text,
  created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz);
