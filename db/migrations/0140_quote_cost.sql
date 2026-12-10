-- What WE pay for one of each quote line. Never shown to the customer.
ALTER TABLE quote_items ADD COLUMN IF NOT EXISTS cost numeric(10,2);
