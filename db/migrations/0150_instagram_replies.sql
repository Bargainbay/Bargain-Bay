-- Instagram direct messages: what came in, what we drafted, what went out.
CREATE TABLE IF NOT EXISTS ig_threads (
  igsid        text PRIMARY KEY,
  username     text,
  name         text,
  needs_person text,          -- why a person has to answer; NULL = nothing waiting
  alerted_at   timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ig_messages (
  id     bigserial PRIMARY KEY,
  mid    text UNIQUE,
  igsid  text NOT NULL,
  -- customer = them; person = our team (or Meta's own automations); ai = sent by this system
  source text NOT NULL CHECK (source IN ('customer', 'person', 'ai')),
  body   text NOT NULL DEFAULT '',
  at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ig_messages_thread ON ig_messages (igsid, at);
CREATE TABLE IF NOT EXISTS ig_drafts (
  id         bigserial PRIMARY KEY,
  igsid      text NOT NULL,
  body       text NOT NULL,
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'dismissed', 'superseded')),
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
