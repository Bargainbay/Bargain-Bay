-- The CRM's intake: every enquiry from every source is written here once (external_key), and says what
-- became of it. It is also the "not a lead" list (outcome 'ignored').
CREATE TABLE IF NOT EXISTS lead_inbox (
  id           serial PRIMARY KEY,
  external_key text NOT NULL,
  channel      text NOT NULL,
  outcome      text NOT NULL DEFAULT 'claimed',
  lead_id      integer,
  name         text,
  phone_key    text,
  email        text,
  handle       text,
  message      text,
  by_email     text,
  received_at  timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lead_inbox_key   ON lead_inbox (external_key);
CREATE INDEX        IF NOT EXISTS idx_lead_inbox_lead  ON lead_inbox (lead_id);
CREATE INDEX        IF NOT EXISTS idx_lead_inbox_phone ON lead_inbox (phone_key);

-- handle: an account identity when there is no phone or email (instagram id). inbound_at: the last time THEY
-- reached out, so "waiting on us" is inbound_at later than the last thing we did.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS handle          text;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS inbound_at      timestamptz;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS inbound_channel text;
CREATE INDEX IF NOT EXISTS idx_leads_handle  ON leads (handle) WHERE handle IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leads_inbound ON leads (inbound_at DESC);
