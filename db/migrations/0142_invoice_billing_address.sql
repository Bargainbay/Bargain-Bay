-- Card billing address, separate from the shipping address. lib/invoices.js also adds these at
-- runtime; a database built from migrations alone was missing them (and 27 tests failed).
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS billing_address text;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS billing_city text;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS billing_postal text;
