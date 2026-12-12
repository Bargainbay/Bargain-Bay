-- The phone receptionist's own log: calls in, questions it could not answer,
-- and once-only claims (an alert or report that must not be sent twice).
CREATE TABLE IF NOT EXISTS receptionist_events (
  id        serial PRIMARY KEY,
  at        timestamptz NOT NULL DEFAULT now(),
  kind      text NOT NULL,
  ref       text,
  phone_key text,
  detail    text
);
CREATE INDEX IF NOT EXISTS idx_receptionist_events_kind ON receptionist_events (kind, at);
CREATE INDEX IF NOT EXISTS idx_receptionist_events_phone ON receptionist_events (phone_key, at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_receptionist_events_claim ON receptionist_events (kind, ref) WHERE ref IS NOT NULL;
