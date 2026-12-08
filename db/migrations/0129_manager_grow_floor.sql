-- The Manager on the floor and fleet (lib/manager-grow-floor.js): how many units a
-- spot holds (only what HE says), oil change and lease dates, tickets and tolls
-- (no link to pay), and training records. The library creates the same tables at
-- runtime.

CREATE TABLE IF NOT EXISTS manager_gf_capacity (
  code   text PRIMARY KEY,
  holds  int NOT NULL CHECK (holds > 0),
  set_by text,
  set_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS manager_gf_truck_dates (
  kind        text NOT NULL,                 -- oil_change | lease
  subject_key text NOT NULL,
  subject     text NOT NULL,
  vehicle_id  int,
  done_on     date,
  due_on      date,
  due_km      int,
  set_by      text,
  set_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, subject_key)
);

CREATE TABLE IF NOT EXISTS manager_gf_fines (
  id          serial PRIMARY KEY,
  kind        text NOT NULL,                 -- ticket | toll
  vehicle_id  int,
  vehicle     text NOT NULL,
  at          timestamptz NOT NULL,
  amount      numeric(10,2),
  reference   text,
  driver_id   int,
  driver      text,
  note        text,
  recorded_by text,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS manager_gf_training (
  person_key   text NOT NULL,
  course_key   text NOT NULL,
  person       text NOT NULL,
  course       text NOT NULL,
  completed_on date,
  expires_on   date,
  note         text,
  set_by       text,
  set_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (person_key, course_key)
);
