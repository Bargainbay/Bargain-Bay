-- What a customer read, ticked and signed in the store, per invoice.
-- Append-only in practice: signing again adds a row; the newest one is shown.
-- No foreign key on purpose: deleting an invoice must not delete the proof.
CREATE TABLE IF NOT EXISTS invoice_signoffs (
  id             serial PRIMARY KEY,
  invoice_id     integer NOT NULL,
  invoice_number text NOT NULL,
  signed_name    text NOT NULL,
  signature      text NOT NULL,
  statements     jsonb NOT NULL,
  fingerprint    text NOT NULL,
  staff_email    text,
  staff_name     text,
  signed_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_invoice_signoffs_invoice ON invoice_signoffs (invoice_id, id);
