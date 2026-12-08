-- The Manager's automatic jobs: one row per message, claimed before it is sent,
-- so nothing goes twice (lib/manager-auto.js creates it at runtime too).
CREATE TABLE IF NOT EXISTS manager_auto_sends (
  job     text NOT NULL,
  ref     text NOT NULL,
  at      timestamptz NOT NULL DEFAULT now(),
  status  text NOT NULL DEFAULT 'claimed',
  sent_to text,
  body    text,
  reason  text,
  PRIMARY KEY (job, ref)
);
