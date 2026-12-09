-- Lines off the client invoices he makes himself in Google Sheets, so a stop on
-- one of them is never billed a second time from here.
CREATE TABLE IF NOT EXISTS manager_fv_sheet_lines (
  sheet_no text NOT NULL, line_no int NOT NULL, ref text, customer text, client text,
  amount numeric(10,2), sheet_date date, added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sheet_no, line_no));
CREATE TABLE IF NOT EXISTS manager_auto_sends (
  job text NOT NULL, ref text NOT NULL, at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'claimed',
  sent_to text, body text, reason text, PRIMARY KEY (job, ref));
