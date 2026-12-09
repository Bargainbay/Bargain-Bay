-- What the Manager did quietly today, and what it held back, so the daily limit and the weekly review have a record.
CREATE TABLE IF NOT EXISTS manager_perm_use (
  day date NOT NULL, tool text NOT NULL, n int NOT NULL DEFAULT 0, PRIMARY KEY (day, tool));
CREATE TABLE IF NOT EXISTS manager_perm_refusals (
  id serial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), tool text NOT NULL, caller text, why text NOT NULL);
