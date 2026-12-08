-- The stand-in's money records (lib/manager-vac-money.js). Nothing here pays anybody:
-- sign-offs, reminders sent, do-not-chase holds, agreed plans, spending yeses and
-- bank lines the owner said were expected. Mirrored by ensureVacMoneySchema().
CREATE TABLE IF NOT EXISTS manager_vy_runs (
  id serial PRIMARY KEY, week_of date NOT NULL, lines jsonb NOT NULL, total numeric NOT NULL,
  signed_by text NOT NULL, signed_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS manager_vy_reminders (
  id serial PRIMARY KEY, invoice_id integer NOT NULL, step integer NOT NULL, sent_to text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'claimed');
CREATE UNIQUE INDEX IF NOT EXISTS manager_vy_reminders_once ON manager_vy_reminders (invoice_id, step) WHERE status <> 'failed';
CREATE TABLE IF NOT EXISTS manager_vy_holds (
  id serial PRIMARY KEY, invoice_id integer NOT NULL, reason text NOT NULL, by_name text,
  at timestamptz NOT NULL DEFAULT now(), released_at timestamptz);
CREATE TABLE IF NOT EXISTS manager_vy_plans (
  id serial PRIMARY KEY, invoice_id integer NOT NULL, balance numeric NOT NULL, paid_before numeric NOT NULL,
  parts jsonb NOT NULL, agreed_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz);
CREATE TABLE IF NOT EXISTS manager_vy_spends (
  id serial PRIMARY KEY, amount numeric NOT NULL, what text NOT NULL, balance numeric, line numeric,
  by_name text, at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS manager_vy_bank_ok (
  key text PRIMARY KEY, note text, at timestamptz NOT NULL DEFAULT now());
