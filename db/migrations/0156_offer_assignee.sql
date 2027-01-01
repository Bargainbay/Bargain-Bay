-- Which rep was asked to contact the person who made an offer.
DO $$ BEGIN
  IF to_regclass('member_offers') IS NOT NULL THEN
    ALTER TABLE member_offers ADD COLUMN IF NOT EXISTS assigned_to text;
    ALTER TABLE member_offers ADD COLUMN IF NOT EXISTS assigned_task_id integer;
  END IF;
END $$;
