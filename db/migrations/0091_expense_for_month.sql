-- Which month a paid bill belongs to, when it is not the month it was paid in
-- (the Monthly P&L). Kept apart from expenses so the bank's date is never changed.
CREATE TABLE IF NOT EXISTS expense_for_month (
  expense_id integer PRIMARY KEY, for_month date NOT NULL, set_by text, set_at timestamptz NOT NULL DEFAULT now());
