-- A Manager call that broke, and the ONE call back it earned. The primary key is
-- what makes "never more than once per dropped call" true. Also created at
-- runtime by ensurePhoneSchema() in lib/manager-next-phone.js.
CREATE TABLE IF NOT EXISTS manager_call_drops (
  call_id          int PRIMARY KEY,
  fault            text,          -- why it broke, as far as we know
  claimed_at       timestamptz,   -- set once, before ringing back
  callback_call_id int,
  created_at       timestamptz NOT NULL DEFAULT now()
);
