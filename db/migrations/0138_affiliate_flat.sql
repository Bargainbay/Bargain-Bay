-- Flat affiliate pay ($100 / $25) as an alternative to a percentage. NULL = on a percentage.
-- coupon_redemptions keeps the amounts in force WHEN the code was used, like commission_pct.
ALTER TABLE affiliates ADD COLUMN IF NOT EXISTS flat_big numeric(10,2);
ALTER TABLE affiliates ADD COLUMN IF NOT EXISTS flat_small numeric(10,2);
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS flat_big numeric(10,2);
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS flat_small numeric(10,2);
ALTER TABLE coupon_redemptions ADD COLUMN IF NOT EXISTS flat_big numeric(10,2);
ALTER TABLE coupon_redemptions ADD COLUMN IF NOT EXISTS flat_small numeric(10,2);
