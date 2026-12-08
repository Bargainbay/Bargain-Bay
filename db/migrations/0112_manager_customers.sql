-- The Manager and customers: kitchen sizes and style, flash sales it marked down
-- (so they can be put back), questions that lose sales and the saved answers.
-- Mirrors ensureSalesHelpSchema() in lib/manager-more-customers.js.
CREATE TABLE IF NOT EXISTS manager_kitchen_profiles (
  id               serial PRIMARY KEY,
  name             text,
  email            text,
  phone_key        text,
  fridge_width     numeric(5,2),
  fridge_height    numeric(5,2),
  range_width      numeric(5,2),
  dishwasher_width numeric(5,2),
  finish           text,
  fuel             text,
  notes            text,
  updated_by       text,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS manager_flash_sales (
  id         serial PRIMARY KEY,
  sku        text NOT NULL,
  price      numeric(10,2) NOT NULL CHECK (price > 0),
  previous   jsonb,
  ends_on    date,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at   timestamptz
);

CREATE TABLE IF NOT EXISTS manager_sales_questions (
  id          serial PRIMARY KEY,
  question    text NOT NULL,
  topic       text NOT NULL,
  lost        boolean NOT NULL DEFAULT false,
  recorded_by text,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS manager_sales_answers (
  topic      text PRIMARY KEY,
  answer     text NOT NULL,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
