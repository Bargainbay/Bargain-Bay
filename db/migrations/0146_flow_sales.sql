-- Sales and receptionist follow-through (ideas 301-340).

-- People the phone should recognise: suppliers, drivers, landlords, regular clients.
CREATE TABLE IF NOT EXISTS flow_sales_contacts (
  phone_key text PRIMARY KEY,
  name      text NOT NULL,
  kind      text NOT NULL CHECK (kind IN ('supplier', 'driver', 'landlord', 'client')),
  note      text,
  added_by  text,
  added_at  timestamptz NOT NULL DEFAULT now()
);

-- The price a caller was quoted when they showed interest, so a later drop is noticed.
CREATE TABLE IF NOT EXISTS flow_sales_watch (
  phone_key text NOT NULL,
  sku       text NOT NULL,
  price     numeric(10,2) NOT NULL,
  at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (phone_key, sku)
);

-- Why a phone lead was lost (hub leads keep their reason on the lead itself).
CREATE TABLE IF NOT EXISTS flow_sales_lost (
  id        serial PRIMARY KEY,
  task_id   int NOT NULL UNIQUE,
  phone_key text,
  reason    text NOT NULL,
  by_email  text,
  at        timestamptz NOT NULL DEFAULT now()
);
