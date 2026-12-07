-- An incoming e-transfer can now be matched to a payment staff ALREADY recorded on an invoice (the usual case: the
-- rep marked it paid when the customer said they had sent it, and the bank line arrived days later). Matching
-- changes nothing on the invoice; it only says "this bank deposit is that payment", one to one.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'bank_deposits'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%matched_kind%'
  LOOP EXECUTE format('ALTER TABLE bank_deposits DROP CONSTRAINT %I', c); END LOOP;
END $$;
ALTER TABLE bank_deposits ADD CONSTRAINT bank_deposits_matched_kind_check
  CHECK (matched_kind IS NULL OR matched_kind IN ('order','invoice','payment'));
ALTER TABLE bank_deposits ADD COLUMN IF NOT EXISTS matched_payment_id bigint;
-- A payment can be backed by at most one deposit.
CREATE UNIQUE INDEX IF NOT EXISTS bank_deposits_one_per_payment ON bank_deposits (matched_payment_id) WHERE matched_payment_id IS NOT NULL;
