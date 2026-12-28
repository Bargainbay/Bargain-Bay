-- Held while a client invoice is being raised, so two clicks cannot bill the same stops twice.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS billing_claim timestamptz;
