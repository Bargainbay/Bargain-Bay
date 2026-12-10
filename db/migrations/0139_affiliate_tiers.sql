-- The middle tier of flat affiliate pay ($25 / $50 / $100). See 0138.
ALTER TABLE affiliates ADD COLUMN IF NOT EXISTS flat_mid numeric(10,2);
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS flat_mid numeric(10,2);
ALTER TABLE coupon_redemptions ADD COLUMN IF NOT EXISTS flat_mid numeric(10,2);
