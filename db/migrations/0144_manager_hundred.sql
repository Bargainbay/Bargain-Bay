-- One small store for what the Manager's "100 ideas" commands need to remember
-- (a reason given, a snooze, a rating). Keyed by (kind, ref); data is free-form.
CREATE TABLE IF NOT EXISTS manager_hundred (
  kind text NOT NULL,
  ref  text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  by_name text,
  at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, ref)
);
