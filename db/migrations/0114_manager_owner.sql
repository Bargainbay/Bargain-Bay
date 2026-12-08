-- The owner's desk: the company journal and who covers what while he is away.
-- The same statements run at first use (lib/manager-more-owner.js).
-- A handover is a NOTE. It grants nobody any access.
CREATE TABLE IF NOT EXISTS manager_journal (
  id serial PRIMARY KEY, on_date date NOT NULL, entry text NOT NULL,
  recorded_by text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS manager_handovers (
  id serial PRIMARY KEY, starts_on date NOT NULL, ends_on date NOT NULL,
  covers jsonb NOT NULL DEFAULT '[]'::jsonb, note text, recorded_by text,
  created_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz
);
