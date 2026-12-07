-- An expense date a person changed (a weekend e-transfer the bank posted on Monday)
-- is kept when the bank feed sends the line again.
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS date_set boolean NOT NULL DEFAULT false;
