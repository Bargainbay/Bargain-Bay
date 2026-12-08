-- What the Manager's operations questions need that nothing recorded: how to get
-- an appliance into a customer's home, and what fixed a fault last time.
-- Mirrored by ensureOpsSchema() in lib/manager-brain-ops.js.
CREATE TABLE IF NOT EXISTS stop_access (
  job_id      int PRIMARY KEY,
  stairs      int,                 -- number of steps; 0 = none; NULL = nobody asked
  door_width  numeric(5,1),        -- narrowest doorway, inches; NULL = nobody asked
  note        text,
  recorded_by text,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS appliance_fixes (
  id          serial PRIMARY KEY,
  model       text,
  appliance   text,
  symptom     text NOT NULL,
  fix         text NOT NULL,
  parts       text,
  ticket_id   int,
  recorded_by text,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
