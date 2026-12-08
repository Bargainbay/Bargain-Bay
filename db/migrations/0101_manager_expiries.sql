-- Insurance, plate and driver licence expiry dates, told to the Manager by voice
-- (lib/manager-tools-m.js). Nothing else here records them, so nothing can warn
-- until a date is in this table. No rows are seeded.
CREATE TABLE IF NOT EXISTS manager_expiries (
  id          serial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('insurance','plate','licence')),
  subject     text NOT NULL,
  subject_key text NOT NULL,
  expires_on  date NOT NULL,
  set_by      text,
  set_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, subject_key)
);
