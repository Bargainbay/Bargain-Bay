-- A client's text to the delivery line, and who it was passed on to. The unique
-- RingCentral id is the claim that stops one text being sent to a driver twice.
CREATE TABLE IF NOT EXISTS client_texts (
  id            serial PRIMARY KEY,
  rc_id         text NOT NULL UNIQUE,
  customer_phone text NOT NULL,
  body          text,
  job_id        integer,
  driver_names  text,
  received_at   timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
