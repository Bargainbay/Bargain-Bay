-- Every text and email the system sent, so the Manager can answer "what was that
-- message?". Sign-in codes and private links are removed before anything is stored.
CREATE TABLE IF NOT EXISTS system_messages (
  id       bigserial PRIMARY KEY,
  at       timestamptz NOT NULL DEFAULT now(),
  channel  text NOT NULL CHECK (channel IN ('sms', 'email')),
  to_addr  text NOT NULL,
  subject  text,
  body     text,
  ok       boolean NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS idx_system_messages_at ON system_messages (at DESC);
