-- Promises the Manager was told about: "X will do Y by this day", from anyone
-- (staff, a supplier, a client). Chased internally only. Also created at runtime by
-- ensureCompanySchema() in lib/manager-brain-company.js.
CREATE TABLE IF NOT EXISTS manager_promises (
  id serial PRIMARY KEY,
  who text NOT NULL,
  who_email text,                      -- set only when `who` is exactly one staff member
  what text NOT NULL,
  due_on date NOT NULL,
  status text NOT NULL DEFAULT 'open', -- open | kept | broken | dropped
  note text,
  recorded_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_manager_promises_open ON manager_promises (due_on) WHERE status = 'open';
