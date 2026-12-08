-- The Manager's partner desk: scrap pickups, refrigerant removals and disposal
-- costs, as told to it. Also ensured at runtime by lib/manager-next40-partners.js.
CREATE TABLE IF NOT EXISTS manager_hp_scrap (
  id serial PRIMARY KEY,
  buyer text NOT NULL,
  buyer_email text,
  wanted date,
  what text,
  pieces int,
  sent_at timestamptz,
  left_on date,
  left_pieces int,
  left_kg numeric(10,2),
  paid numeric(10,2),
  paid_on date,
  paid_how text,
  cancelled_at timestamptz,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS manager_hp_refrigerant (
  id serial PRIMARY KEY,
  sku text NOT NULL,
  appliance text,
  done_by text NOT NULL,
  done_on date NOT NULL,
  certificate text,
  note text,
  recorded_by text,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sku, done_on)
);
CREATE TABLE IF NOT EXISTS manager_hp_disposal (
  id serial PRIMARY KEY,
  appliance text,
  pieces int NOT NULL CHECK (pieces > 0),
  amount numeric(10,2) NOT NULL CHECK (amount >= 0),
  paid_to text,
  incurred_on date NOT NULL,
  note text,
  recorded_by text,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
