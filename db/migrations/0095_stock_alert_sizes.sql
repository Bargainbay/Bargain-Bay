-- Arrival alerts ask for exact widths (30, 36), not "up to" one. max_width stays for old alerts.
ALTER TABLE stock_alerts ADD COLUMN IF NOT EXISTS sizes int[] NOT NULL DEFAULT '{}';
