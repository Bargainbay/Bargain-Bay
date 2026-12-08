-- What lets him trust the Manager (lib/manager-more-trust.js): what can be
-- undone, slow answers, mistakes, corrections, the voice PIN's tries, the last
-- good figures and the phone line self-test. Mirrors ensureTrustSchema().
CREATE TABLE IF NOT EXISTS manager_undo (
  id serial PRIMARY KEY, call_id int, caller text NOT NULL DEFAULT 'Owner', tool text NOT NULL,
  summary text NOT NULL, undo jsonb, why_not text,
  at timestamptz NOT NULL DEFAULT now(), undone_at timestamptz
);
CREATE TABLE IF NOT EXISTS manager_turn_times (
  id serial PRIMARY KEY, call_id int, ms int NOT NULL DEFAULT 0, failed boolean NOT NULL DEFAULT false,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS manager_tool_misses (
  id serial PRIMARY KEY, call_id int, tool text NOT NULL, why text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS manager_corrections (
  id serial PRIMARY KEY, call_id int, words text NOT NULL, saved boolean NOT NULL DEFAULT false,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS manager_pin_tries (
  id serial PRIMARY KEY, call_id int, ok boolean NOT NULL, at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS manager_pin_calls (
  call_id int PRIMARY KEY, asked_at timestamptz, verified_at timestamptz
);
CREATE TABLE IF NOT EXISTS manager_last_known (
  key text PRIMARY KEY, tool text NOT NULL, result jsonb NOT NULL, at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS manager_line_tests (
  day date PRIMARY KEY, call_sid text, status text NOT NULL, detail text, reached_at timestamptz,
  at timestamptz NOT NULL DEFAULT now()
);
