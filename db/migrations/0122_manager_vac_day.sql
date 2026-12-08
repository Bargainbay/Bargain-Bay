-- The Manager standing in for the day (lib/manager-vac-day.js): incidents, truck
-- breakdowns and outages with their notes (notes are added, never edited), who to
-- ring when something breaks (only what HE says), and each day's close.
-- lib/manager-vac-day.js creates the same tables at runtime.

CREATE TABLE IF NOT EXISTS manager_vd_events (
  id          serial PRIMARY KEY,
  kind        text NOT NULL,                 -- injury | accident | breakdown | outage
  day         date NOT NULL,
  who         text,                          -- person, truck or system
  what        text NOT NULL,
  place       text,
  recorded_by text,
  opened_at   timestamptz NOT NULL DEFAULT now(),
  closed_at   timestamptz
);

CREATE TABLE IF NOT EXISTS manager_vd_notes (
  id       serial PRIMARY KEY,
  event_id integer NOT NULL REFERENCES manager_vd_events(id),
  note     text NOT NULL,
  by_name  text,
  at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS manager_vd_contacts (
  role    text PRIMARY KEY,                  -- rental | tow | mechanic | insurer | hosting | payments | phones
  name    text NOT NULL,
  detail  text,
  set_by  text,
  set_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS manager_vd_closes (
  day           date PRIMARY KEY,
  cash_counted  numeric(10,2),
  cash_reported numeric(10,2) NOT NULL DEFAULT 0,
  loose         jsonb NOT NULL DEFAULT '[]'::jsonb,
  owner_name    text,
  note          text,
  recorded_by   text,
  at            timestamptz NOT NULL DEFAULT now()
);
