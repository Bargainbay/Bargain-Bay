-- The Manager's own workshop records. rssolutions.ca keeps the website's applicants and
-- payments in its own store, which this app cannot read, so the owner or office records here.
CREATE TABLE IF NOT EXISTS manager_hw_classes (
  id text PRIMARY KEY, start_date date, end_date date, days jsonb, price numeric(10,2), hours text, place text,
  join_note text, pay_how text, review_link text, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS manager_hw_students (
  id serial PRIMARY KEY, class_id text NOT NULL, name text NOT NULL, email text, phone text,
  cancelled boolean NOT NULL DEFAULT false, agreed_total numeric(10,2), cert_no text, cert_at timestamptz,
  hiring_answer text, hiring_note text, added_by text, added_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS manager_hw_payments (
  id serial PRIMARY KEY, student_id int NOT NULL, amount numeric(10,2) NOT NULL, method text, paid_on date NOT NULL,
  ref text, added_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS manager_hw_costs (
  id serial PRIMARY KEY, class_id text NOT NULL, kind text NOT NULL, amount numeric(10,2) NOT NULL, note text,
  spent_on date NOT NULL, added_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS manager_hw_attendance (
  student_id int NOT NULL, day date NOT NULL, present boolean NOT NULL, recorded_by text,
  recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (student_id, day));
CREATE TABLE IF NOT EXISTS manager_auto_sends (
  job text NOT NULL, ref text NOT NULL, at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'claimed',
  sent_to text, body text, reason text, PRIMARY KEY (job, ref));
