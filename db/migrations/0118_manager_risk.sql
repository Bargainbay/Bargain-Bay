-- The Manager's risk checks (lib/manager-third-risk.js). Also ensured at runtime.
-- manager_renewals: renewals manager_expiries cannot hold (its CHECK allows only
-- insurance, plate and licence). manager_access_seen: when someone with access
-- was last signed in; empty until lib/auth.js calls noteAccessSeen. No rows seeded.
CREATE TABLE IF NOT EXISTS manager_renewals (
  id          serial PRIMARY KEY,
  kind        text NOT NULL,
  subject     text NOT NULL,
  subject_key text NOT NULL,
  expires_on  date NOT NULL,
  set_by      text,
  set_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, subject_key)
);
CREATE TABLE IF NOT EXISTS manager_access_seen (
  email      text PRIMARY KEY,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen  timestamptz NOT NULL DEFAULT now()
);
