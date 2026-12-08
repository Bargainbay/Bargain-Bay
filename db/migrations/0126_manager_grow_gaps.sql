-- The Manager's gap-filling abilities (lib/manager-grow-gaps.js also creates these at runtime).
CREATE TABLE IF NOT EXISTS manager_gg_photos (
  id serial PRIMARY KEY, call_id integer, kind text NOT NULL, caption text, result text NOT NULL,
  at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS manager_gg_messages (
  id serial PRIMARY KEY, call_sid text UNIQUE, from_number text, body text,
  told boolean NOT NULL DEFAULT false, at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS manager_gg_requests (
  id serial PRIMARY KEY, kind text NOT NULL, subject text NOT NULL, body text,
  by_name text, at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS manager_gg_settings (
  key text PRIMARY KEY, value jsonb NOT NULL, set_by text, set_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS manager_gg_note_calls (
  call_id integer PRIMARY KEY, with_whom text, started_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz);
CREATE TABLE IF NOT EXISTS manager_gg_note_lines (
  id serial PRIMARY KEY, call_id integer NOT NULL, line text NOT NULL, at timestamptz NOT NULL DEFAULT now());
