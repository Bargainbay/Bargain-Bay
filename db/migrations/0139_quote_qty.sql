-- Bulk quotes (builders): how many of each line. retail and amount stay PER UNIT.
ALTER TABLE quote_items ADD COLUMN IF NOT EXISTS qty int NOT NULL DEFAULT 1;
