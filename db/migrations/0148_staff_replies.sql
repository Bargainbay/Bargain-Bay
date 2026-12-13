-- What staff text back to the operations number. Read by the owner and the Manager.
CREATE TABLE IF NOT EXISTS staff_replies (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  name text NOT NULL,
  email text,
  phone text NOT NULL,
  body text NOT NULL,
  answering text,
  sid text UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_staff_replies_at ON staff_replies(at DESC);
