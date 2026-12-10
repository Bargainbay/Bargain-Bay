import { NextResponse } from 'next/server';
import { getMany } from '../../../lib/inventory';
import { resolvePrices } from '../../../lib/pricing';
import { getSession, normalizeEmail } from '../../../lib/auth';
import { bestBundleDiscount } from '../../../lib/bundles';
import { bestBuildDiscount } from '../../../lib/build-bundle';
import { pedestalDiscount } from '../../../lib/pedestals';
import { PEDESTAL_CODE, PEDESTAL_PCT } from '../../../lib/pedestal-rules';
import { validateCoupon, bestAutoCoupon, typedCodeUnits } from '../../../lib/coupons';
import { round2 } from '../../../lib/constants';
import { isMemberReferralCode } from '../../../lib/referral-partners';
import { getMembership } from '../../../lib/members';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// "What is this promo code worth on my cart?" — the shopper-facing check behind
// the Apply button at checkout.
//
// It prices the cart itself rather than believing a subtotal from the browser,
// so the figure shown here is the same one `/api/checkout` will apply. This
// endpoint reserves nothing and redeems nothing; the coupon is only ever booked
// against a real order, inside the checkout transaction.
export async function POST(req) {
  let body;
  try { body = await req.json(); } catch { body = {}; }

  const code = String(body.code || '').trim();
  const wantsAuto = body.auto === true;
  if (!code && !wantsAuto) return NextResponse.json({ ok: false, error: 'Enter a promo code.' }, { status: 400 });

  const skus = [...new Set((Array.isArray(body.skus) ? body.skus : []).filter((s) => typeof s === 'string'))].slice(0, 50);
  if (!skus.length) return NextResponse.json({ ok: false, error: 'Your cart is empty.' }, { status: 400 });

  // Promo codes never touch a marketplace seller's units: getMany() without the marketplace opt-in
  // returns only our own stock, which is exactly the part of the cart a code may discount.
  const items = await getMany(skus);
  if (!items.length) {
    const onlyVendor = skus.every((s) => /^MP-\d+-\d+$/.test(s));
    return NextResponse.json({ ok: false, error: onlyVendor ? 'Promo codes don’t apply to marketplace items.' : 'Your cart is empty.' }, { status: 400 });
  }

  const session = await getSession();
  const priced = await resolvePrices(items, session);
  const priceOf = (u) => Number(priced.get(u.id)?.price ?? u.price);
  const subtotal = round2(items.reduce((a, u) => a + priceOf(u), 0));
  const eligible = round2(items.filter((u) => !priced.get(u.id)?.onClearance).reduce((a, u) => a + priceOf(u), 0));

  const email = normalizeEmail(body.email || session?.email || '');

  // The pedestal saving sits on top of whichever single discount wins, as it does at checkout.
  const pedLabel = `${PEDESTAL_PCT}% off pedestal`;
  const withPedestal = async (d, bundled = []) => {
    const ped = await pedestalDiscount(items, priced, { exclude: bundled });
    return ped.discount ? { ...d, discount: round2(d.discount + ped.discount), label: `${d.label} + ${pedLabel}` } : d;
  };

  // "Is the cart worth an automatic promotion?" — what the checkout page shows
  // with no code typed. /api/checkout works it out again from scratch.
  if (!code) {
    const auto = await bestAutoCoupon(items, priced, { email });
    const pkg = await bestBundleDiscount(items, priced);
    const built = await bestBuildDiscount(items, priced);
    if (built && built.discount > Math.max(auto?.discount || 0, pkg?.discount || 0)) {
      return NextResponse.json(await withPedestal({ ok: true, auto: true, discount: built.discount, code: built.code, label: built.label }));
    }
    if (pkg && (!auto || pkg.discount > auto.discount)) {
      return NextResponse.json(await withPedestal({ ok: true, auto: true, discount: pkg.discount, capped: pkg.capped, code: pkg.code, label: 'Package price' }, pkg.bundle.skus));
    }
    if (!auto) {
      const ped = await pedestalDiscount(items, priced);
      return NextResponse.json(ped.discount ? { ok: true, auto: true, discount: ped.discount, code: PEDESTAL_CODE, label: pedLabel } : { ok: true, none: true });
    }
    return NextResponse.json(await withPedestal({
      ok: true, auto: true, discount: auto.discount, capped: auto.capped,
      code: auto.coupon.code,
      label: auto.coupon.kind === 'percent' ? `${auto.coupon.value}% off` : `$${auto.coupon.value.toFixed(2)} off`
    }));
  }

  if (session && await isMemberReferralCode(code) && (await getMembership(session.userId))?.member_status === 'approved') {
    return NextResponse.json({ ok: false, error: 'Client codes cannot be combined with reseller pricing.' }, { status: 200 });
  }

  const res = await validateCoupon(code, { subtotal, eligibleSubtotal: eligible, email, units: await typedCodeUnits(items, priced).catch(() => null) }).catch(() => null);
  if (!res) return NextResponse.json({ ok: false, error: 'Promo codes are briefly unavailable — your order is unaffected.' }, { status: 200 });
  if (!res.ok) return NextResponse.json({ ok: false, error: res.error }, { status: 200 });

  return NextResponse.json(await withPedestal({
    ok: true,
    code: res.coupon.code,
    discount: res.discount,
    // Enough for the summary line, and nothing about who the code belongs to.
    label: res.coupon.kind === 'percent' ? `${res.coupon.value}% off` : `$${res.coupon.value.toFixed(2)} off`,
    excludesClearance: res.coupon.excludeClearance
  }));
}
