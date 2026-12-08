-- What the Manager may do alone while the owner is away, and what it did.
CREATE TABLE IF NOT EXISTS manager_mandates (
  id serial PRIMARY KEY, from_day date NOT NULL, to_day date NOT NULL,
  limits jsonb NOT NULL DEFAULT '{}'::jsonb, flags jsonb NOT NULL DEFAULT '{}'::jsonb,
  interrupt text, second_name text, covers jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz);
CREATE TABLE IF NOT EXISTS manager_alone (
  id serial PRIMARY KEY, mandate_id integer NOT NULL, at timestamptz NOT NULL DEFAULT now(), day date NOT NULL,
  area text NOT NULL, subject text NOT NULL, amount numeric NOT NULL DEFAULT 0, why text,
  status text NOT NULL CHECK (status IN ('done','held','reversed')), advice text, undo text,
  ref text NOT NULL, answer text, answered_at timestamptz);
CREATE UNIQUE INDEX IF NOT EXISTS manager_alone_ref ON manager_alone (ref);
