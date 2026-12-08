-- The owner's time (lib/manager-next40-time.js): time he wants kept, bookings he
-- told the Manager about (there is no calendar access), heard promises already
-- answered, and weekly review notes. The library creates the same tables at
-- runtime.

CREATE TABLE IF NOT EXISTS manager_ht_blocks (
  id         serial PRIMARY KEY,
  label      text NOT NULL,
  on_day     date,
  weekdays   text,
  start_min  int NOT NULL,
  end_min    int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);

CREATE TABLE IF NOT EXISTS manager_ht_bookings (
  id         serial PRIMARY KEY,
  with_whom  text NOT NULL,
  on_day     date NOT NULL,
  start_min  int NOT NULL,
  end_min    int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);

CREATE TABLE IF NOT EXISTS manager_ht_heard (
  key  text PRIMARY KEY,
  kept boolean NOT NULL,
  at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS manager_ht_reviews (
  id      serial PRIMARY KEY,
  on_day  date NOT NULL,
  note    text NOT NULL,
  at      timestamptz NOT NULL DEFAULT now()
);
