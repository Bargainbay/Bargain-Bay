-- An order holding units that had not arrived when it was placed: the unpaid-order
-- hold counts from this date (lib/reservations.js).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS preorder_eta date;
