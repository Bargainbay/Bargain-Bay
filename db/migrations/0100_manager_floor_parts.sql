-- Which units the Manager has seen waiting for parts in RS Ops, so it can tell the
-- tech when one comes back to repair (lib/manager-auto-floor.js creates it too).
CREATE TABLE IF NOT EXISTS manager_floor_parts (
  unit_id       text PRIMARY KEY,
  waiting_since timestamptz NOT NULL,
  seen_at       timestamptz NOT NULL,
  left_at       timestamptz
);
