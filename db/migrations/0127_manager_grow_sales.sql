-- What the Manager keeps to grow sales: why a delivery prospect may be emailed and
-- what they answered, tenders somebody sent us, and the prepared reseller price
-- list. Also created at runtime by ensureGrowSalesSchema() in
-- lib/manager-grow-sales.js.
CREATE TABLE IF NOT EXISTS manager_gs_prospects (
  lead_id     int PRIMARY KEY,
  basis       text,
  basis_note  text,
  answer      text,
  answer_note text,
  answered_at timestamptz
);

CREATE TABLE IF NOT EXISTS manager_gs_tenders (
  id       serial PRIMARY KEY,
  title    text NOT NULL,
  buyer    text,
  closes   date,
  source   text,
  status   text NOT NULL DEFAULT 'open',
  added_at timestamptz NOT NULL DEFAULT now(),
  done_at  timestamptz
);

CREATE TABLE IF NOT EXISTS manager_gs_price_lists (
  month       text PRIMARY KEY,
  items       jsonb NOT NULL,
  prepared_at timestamptz NOT NULL DEFAULT now()
);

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
