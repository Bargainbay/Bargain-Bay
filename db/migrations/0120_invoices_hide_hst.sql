-- Added at runtime only (lib/invoices.js), so a restore onto a migrated database failed on invoices.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS hide_hst_number boolean NOT NULL DEFAULT false;
