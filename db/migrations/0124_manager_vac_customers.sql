-- What the Manager keeps while standing in for the owner with customers and prices:
-- his rate / buying / promotion rules, complaint cases, replies waiting for his
-- approval and prices agreed with a buyer. Also created at runtime by
-- ensureVacCustomerSchema() in lib/manager-vac-customers.js.
CREATE TABLE IF NOT EXISTS manager_vc_rules (
  kind   text NOT NULL,
  key    text NOT NULL,
  data   jsonb NOT NULL DEFAULT '{}'::jsonb,
  set_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, key)
);

CREATE TABLE IF NOT EXISTS manager_vc_complaints (
  id            serial PRIMARY KEY,
  customer      text NOT NULL,
  phone         text,
  email         text,
  order_number  text,
  order_total   numeric(10,2),
  problem       text NOT NULL,
  status        text NOT NULL DEFAULT 'open',
  good_kind     text,
  good_amount   numeric(10,2),
  good_status   text,
  good_code     text,
  told_at       timestamptz,
  outcome       text,
  opened_at     timestamptz NOT NULL DEFAULT now(),
  closed_at     timestamptz
);

CREATE TABLE IF NOT EXISTS manager_vc_emails (
  id         serial PRIMARY KEY,
  mailbox    text NOT NULL,
  email_id   text NOT NULL,
  thread_id  text,
  message_id text,
  refs       text,
  to_addr    text NOT NULL,
  subject    text NOT NULL,
  body       text NOT NULL,
  why        text,
  held_at    timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz
);

CREATE TABLE IF NOT EXISTS manager_vc_deals (
  id     serial PRIMARY KEY,
  sku    text NOT NULL,
  buyer  text,
  listed numeric(10,2) NOT NULL,
  price  numeric(10,2) NOT NULL,
  status text NOT NULL,
  at     timestamptz NOT NULL DEFAULT now()
);
