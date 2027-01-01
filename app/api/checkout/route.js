import { NextResponse } from 'next/server';
import { earnsCommission } from '../../../lib/commission-rules';
import { getMany } from '../../../lib/inventory';
import { hasDb, query, withTransaction } from '../../../lib/db';
import { preorderDate, preorderTitle, preorderHoldMinutes } from '../../../lib/coming-soon-rules';
import { unavailableSkus, reserveWithClient, expireReservations, RESERVATION_MINUTES, CHECKOUT_HOLD_MINUTES } from '../../../lib/reservations';
import { ensureOrderLineKind } from '../../../lib/orders';
import { cardPaymentsOn, createHostedCheckout } from '../../../lib/clover';
import { rememberCardCheckout, releaseCardAttempt, recordCardEvent } from '../../../lib/card-pay';
import { linkToken, verifyLinkToken } from '../../../lib/links';
import {
  getSession, hashPassword, createSessionToken,
  sessionCookieOptions, SESSION_COOKIE, normalizeEmail, validEmail
} from '../../../lib/auth';
import { contactPhoneProblem, round2, money, HST_RATE, DELIVERY_FEE, SERVICE_EMAIL, torontoToday, CARD_MAX_ONLINE } from '../../../lib/constants';
import { priceAddons } from '../../../lib/addons';
import { loadAddonOverrides } from '../../../lib/addon-prices';
import { quoteDelivery } from '../../../lib/delivery-fee';
import { deliveryTotal, freeDeliveryApplies } from '../../../lib/delivery-zones';
import { shipmentCount, planVendorOrders } from '../../../lib/marketplace-rules';
import { createVendorOrdersTx } from '../../../lib/vendor-orders';
import { resolvePrices } from '../../../lib/pricing';
import { sendOrderEmails, sendEmail } from '../../../lib/email';
import { readAttribution, ensureAttributionColumns } from '../../../lib/attribution';
import { createAndSendInvoice, recordInvoicePayment } from '../../../lib/invoices';
import { getStoreCredit, spendStoreCredit, normalizeCreditCode } from '../../../lib/store-credit';
import { missingPartners } from '../../../lib/set-only';
import { bestBundleDiscount } from '../../../lib/bundles';
import { bestBuildDiscount } from '../../../lib/build-bundle';
import { pedestalDiscount } from '../../../lib/pedestals';
import { PEDESTAL_CODE, PEDESTAL_PCT } from '../../../lib/pedestal-rules';
import { validateCoupon, bestAutoCoupon, typedCodeUnits, redeemCouponWithClient, ensureCouponSchema } from '../../../lib/coupons';
import { cartOfferState, cartOfferDiscount, cartOfferCode, useCartOfferWithClient } from '../../../lib/cart-offer';
import { upsertCustomer } from '../../../lib/customers';
import { attachPartnerForOrder, isMemberReferralCode } from '../../../lib/referral-partners';
import { getMembership } from '../../../lib/members';
import { grantConsent } from '../../../lib/consent';
import { recordWebOrderForMeta } from '../../../lib/meta-purchases';
import { recordWebOrderForGoogle } from '../../../lib/google-purchases';
import { subscribeToTexts } from '../../../lib/sms-subscribe';
import {
  clientIp, userAgent, honeypotTripped, isDisposableEmail, isBlocked,
  checkOrderRate, unpaidUnitsHeld, ensureAbuseSchema, MAX_UNPAID_UNITS
} from '../../../lib/antifraud';
import { newVerifyToken, sendOrderVerifyEmail } from '../../../lib/order-verify';
import { isFinalSale } from '../../../lib/return-rules';

export const dynamic = 'force-dynamic';

function siteUrl() {
  return (process.env.SITE_URL || process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000').replace(/\/$/, '');
}

export async function POST(req) {
  let body;
  try { body = await req.json(); } catch { body = {}; }

  const skus = [...new Set((Array.isArray(body.skus) ? body.skus : []).filter((s) => typeof s === 'string'))];
  const email = normalizeEmail(body.email);
  const name = String(body.name || '').trim();
  const phone = String(body.phone || '').trim();
  const deliveryMethod = body.deliveryMethod === 'delivery' ? 'delivery' : 'pickup';
  const address = String(body.address || '').trim();
  const city = String(body.city || '').trim();
  const postal = String(body.postal || '').trim();
  const password = String(body.password || '');
  // Card (Clover) is one choice beside e-transfer and pay-in-person, only while it is switched on.
  const cardOnline = body.paymentMethod === 'card' && cardPaymentsOn();
  if (body.paymentMethod === 'card' && !cardOnline) {
    return NextResponse.json({ error: 'Card payment is not available right now. Please choose another way to pay.' }, { status: 400 });
  }
  const paymentMethod = cardOnline ? 'card' : body.paymentMethod === 'in_person' ? 'in_person' : 'etransfer';
  const couponCode = String(body.couponCode || '').trim();
  const storeCreditRaw = String(body.storeCreditCode || '').trim();

  // ---- validation ----
  if (!skus.length) return NextResponse.json({ error: 'Your cart is empty.' }, { status: 400 });
  if (!validEmail(email)) return NextResponse.json({ error: 'Please enter a valid email address.' }, { status: 400 });
  if (!name) return NextResponse.json({ error: 'Please enter your name.' }, { status: 400 });
  if (contactPhoneProblem(phone)) return NextResponse.json({ error: contactPhoneProblem(phone) }, { status: 400 });
  if (deliveryMethod === 'delivery' && (!address || !city || !postal)) {
    return NextResponse.json({ error: 'Delivery requires a street address, city, and postal code.' }, { status: 400 });
  }
  if (!hasDb()) {
    return NextResponse.json({ error: 'Online ordering is briefly offline — email sales@bargainbay.ca and we will hold the unit for you.' }, { status: 503 });
  }

  // ---- abuse gate -----------------------------------------------------------
  // Card payments are off, so nothing downstream proves a real person is behind
  // this order — but the reservation below takes a one-of-a-kind unit off the
  // storefront regardless. These checks stand in for the missing payment step.
  // Each one degrades open (see lib/antifraud.js): a false negative costs us a
  // junk order the owner can cancel, a false positive costs a real sale.
  const ip = clientIp(req);
  await ensureAbuseSchema().catch((e) => console.error('abuse schema', e.message));

  if (honeypotTripped(body)) {
    // A field no human sees was filled in. Log the source so the owner can see
    // the scale of it, and give a vague, recoverable error rather than naming
    // the trap (a bot author reading the message would just skip the field).
    console.warn('checkout honeypot tripped', { ip, email, ua: userAgent(req) });
    return NextResponse.json(
      { error: "We couldn't process that submission. If you're a real customer, please email sales@bargainbay.ca and we'll place the order for you." },
      { status: 400 }
    );
  }

  if (await isBlocked({ email, ip, phone })) {
    console.warn('checkout blocked by blocklist', { ip, email });
    return NextResponse.json(
      { error: 'We are unable to accept this order online. Please contact sales@bargainbay.ca.' },
      { status: 403 }
    );
  }

  if (isDisposableEmail(email)) {
    return NextResponse.json(
      { error: 'Please use a permanent email address — we need to reach you to arrange payment and pickup.' },
      { status: 400 }
    );
  }

  const rate = await checkOrderRate({ ip, email });
  if (!rate.ok) {
    console.warn('checkout rate limited', { ip, email, reason: rate.reason });
    return NextResponse.json(
      { error: "That's a lot of orders in a short time. Please wait an hour, or email sales@bargainbay.ca and we'll help you directly." },
      { status: 429 }
    );
  }

  // Backing out of the card page and trying again: release their own earlier attempt first.
  const retry = body.cardRetry;
  if (retry?.order && verifyLinkToken('cardretry', String(retry.order), retry.token)) {
    await releaseCardAttempt(String(retry.order)).catch((e) => console.error('card retry release failed', e.message));
  }

  // Cap on units held unpaid at once — the highest-damage case is one actor
  // reserving a pile of stock they never intend to pay for.
  const alreadyHeld = await unpaidUnitsHeld({ email, phone });
  if (alreadyHeld + skus.length > MAX_UNPAID_UNITS) {
    return NextResponse.json(
      { error: `You already have ${alreadyHeld} unit${alreadyHeld === 1 ? '' : 's'} on hold awaiting payment. We can hold up to ${MAX_UNPAID_UNITS} at a time — please complete those first, or email sales@bargainbay.ca for a larger order.` },
      { status: 409 }
    );
  }

  // Opportunistic housekeeping: clear expired holds / stale unpaid orders so
  // a unit abandoned mid-checkout is purchasable again without waiting for cron.
  expireReservations().catch((e) => console.error('opportunistic expiry failed', e.message));

  // { marketplace: true } is how a vendor's unit reaches checkout — and only while ordering is open.
  const items = await getMany(skus, { marketplace: true });
  if (items.length !== skus.length) {
    const found = new Set(items.map((u) => u.id));
    return NextResponse.json(
      { error: 'Some items are no longer in the catalogue.', unavailable: skus.filter((s) => !found.has(s)) },
      { status: 409 }
    );
  }

  // Set-only units (lib/set-only.js): never sold without their partner.
  if (missingPartners(skus).length) {
    return NextResponse.json({ error: 'This washer and dryer are only sold as a set. Please add both to your cart.' }, { status: 409 });
  }

  // Fast pre-check (the transaction below is the authoritative race-safe gate).
  const blocked = await unavailableSkus(skus);
  // A unit held for THIS member's accepted offer is theirs to buy: not blocked for them.
  const offers = await import('../../../lib/member-offers');
  const offerScope = blocked.size ? await offers.offerScope(await getSession(), email) : null;
  if (offerScope) {
    for (const k of await offers.ownOfferSkus(offerScope)) { for (const b of [...blocked]) if (b.toUpperCase() === k) blocked.delete(b); }
  }
  if (blocked.size) {
    return NextResponse.json(
      { error: 'One or more items just sold or are held by another checkout.', unavailable: [...blocked] },
      { status: 409 }
    );
  }

  // A seller's unit that is not in our building cannot be picked up at the warehouse.
  const pickable = planVendorOrders(items, { deliveryMethod, feeCents: 0 });
  if (pickable.errors.length) return NextResponse.json({ error: pickable.errors[0] }, { status: 400 });

  // ---- authoritative pricing (clearance + member tier; never trust the client) ----
  const session = await getSession();
  const priced = await resolvePrices(items, session, { offerEmail: email });
  const priceOf = (u) => Number(priced.get(u.id)?.price ?? u.price);

  // ---- promo code (authoritative — the browser's figure is never used) ----
  // Re-checked here against the prices just resolved, so a code edited, expired
  // or exhausted between the Apply button and this request can't get through.
  // A code that no longer holds is dropped and the order proceeds at full price
  // rather than failing: losing the sale over a promo is the worse outcome, and
  // the response says which happened.
  let coupon = null;
  let discount = 0;
  let couponError = null;
  // A reseller already buys at reseller prices: a member's client code (their own or another's) does not stack on top.
  const memberCodeRefused = !!(couponCode && session && await isMemberReferralCode(couponCode)
    && (await getMembership(session.userId))?.member_status === 'approved');
  if (memberCodeRefused) couponError = 'Client codes cannot be combined with reseller pricing.';
  if (couponCode && !memberCodeRefused) {
    try {
      // A seller's units are never discounted by our codes: only our own stock counts.
      const own = items.filter((u) => !u.marketplace);
      const goods = round2(own.reduce((a, u) => a + priceOf(u), 0));
      const eligible = round2(own.filter((u) => !priced.get(u.id)?.onClearance).reduce((a, u) => a + priceOf(u), 0));
      const check = await validateCoupon(couponCode, { subtotal: goods, eligibleSubtotal: eligible, email, units: await typedCodeUnits(own, priced) });
      if (check.ok) { coupon = check.coupon; discount = check.discount; }
      else couponError = check.error;
    } catch (e) {
      console.error('coupon check failed (continuing at full price)', e.message);
      couponError = 'We couldn’t apply that promo code.';
    }
  }

  // ---- automatic promotions ----
  // A cart can qualify for a promotion with no code typed (tiers like 10% off
  // $1,000+). It competes with a typed code on the same terms: the shopper gets
  // whichever is worth more, never both. The discount is capped per unit at the
  // unit's floor (cost; cost + 20% for consigned stock), so it can never be the
  // reason something sells at a loss. Worked out here from scratch: what the
  // cart page showed is only a preview.
  // An affiliate's code earns them commission even when an automatic promotion is worth more to the
  // shopper and wins the discount: the attribution is kept as a second, zero-discount redemption so
  // the person who sent the customer is not cut out by the shopper getting the better deal.
  let attributeTo = null;
  try {
    const auto = await bestAutoCoupon(items.filter((u) => !u.marketplace), priced, { email });
    if (auto && auto.discount > discount) {
      if (earnsCommission(coupon)) attributeTo = coupon;
      coupon = auto.coupon; discount = auto.discount; couponError = null;
    }
  } catch (e) {
    console.error('automatic promotion check failed (continuing without)', e.message);
  }
  // A package price (washer + dryer, a whole kitchen) is one more thing competing for the
  // same single discount. It wins only when it is worth more than the code or promotion above.
  let bundleCodeUsed = null;
  let bundledSkus = [];
  try {
    const pkg = await bestBundleDiscount(items.filter((u) => !u.marketplace), priced);
    if (pkg && pkg.discount > discount) {
      if (earnsCommission(coupon)) attributeTo = coupon;
      coupon = null; discount = pkg.discount; couponError = null;
      bundleCodeUsed = pkg.code; bundledSkus = pkg.bundle.skus;
    }
  } catch (e) {
    console.error('bundle check failed (continuing without)', e.message);
  }
  // The shopper's own package (different appliances bought together) competes on the same terms.
  let buildLabel = '';
  try {
    const built = await bestBuildDiscount(items.filter((u) => !u.marketplace), priced);
    if (built && built.discount > discount) {
      if (earnsCommission(coupon)) attributeTo = coupon;
      coupon = null; discount = built.discount; couponError = null;
      bundleCodeUsed = built.code; buildLabel = built.label; bundledSkus = [];
    }
  } catch (e) {
    console.error('build-package check failed (continuing without)', e.message);
  }
  // 10% off a pedestal bought with a washer or dryer it fits, on top of the one discount above.
  const mainDiscount = discount;
  const pedestal = await pedestalDiscount(items.filter((u) => !u.marketplace), priced, { exclude: bundledSkus });
  discount = round2(discount + pedestal.discount);
  // The 30-minute abandoned-cart offer, on top of the rest. Only while its server-side clock runs.
  let cartOffer = null;
  let offerOff = 0;
  if (body.cartOffer) {
    try {
      const o = await cartOfferState(body.cartOffer);
      if (o && o.state === 'running') {
        offerOff = await cartOfferDiscount(o, items, priced, { otherDiscount: discount });
        if (offerOff > 0) { cartOffer = o; discount = round2(discount + offerOff); }
      }
    } catch (e) {
      console.error('cart offer check failed (continuing without)', e.message);
    }
  }
  // What the order and invoice record as the code: a real coupon's, or the package's.
  const appliedCode = coupon ? coupon.code : bundleCodeUsed || (pedestal.discount ? PEDESTAL_CODE : cartOffer ? cartOfferCode(cartOffer.id) : null);
  const promoLabel = bundleCodeUsed
    ? (buildLabel || 'Package price')
    : coupon
      ? (coupon.autoApply ? `Automatic discount (${coupon.code})` : `Promo code ${coupon.code}`)
      : '';

  // ---- totals (the discount comes off the goods; HST applies to what's left,
  //      plus delivery — a third-party cost we pass through undiscounted) ----
  let subtotal = round2(items.reduce((a, u) => a + priceOf(u), 0));
  // One fee per shipment: everything we move is one delivery, and each self-shipping seller is another.
  const shipments = Math.max(1, shipmentCount(items));
  // Our shipment is priced by driving distance from Pickering (the zone fees in the service price
  // catalog); a seller's own shipment stays the flat fee. Recomputed here from the address — the
  // browser's preview is never used. An address we cannot measure is charged Zone A and flagged.
  let deliveryQuote = null;
  let deliveryFee = 0;
  if (deliveryMethod === 'delivery') {
    deliveryQuote = await quoteDelivery({ address, city, postal });
    const ship = deliveryTotal(items, deliveryQuote.fee, DELIVERY_FEE, { free: freeDeliveryApplies(round2(Math.max(0, subtotal - discount)), deliveryQuote) });
    deliveryFee = ship.total;
    // Free delivery puts no line on the invoice and changes no appliance price (owner, 2026-12-08).
  }
  const discounted = round2(Math.max(0, subtotal - discount));
  // Installation and haul-away add-ons: priced HERE from the cart and the catalog, never from
  // the browser. Delivery orders and our own units only; anything that doesn't hold is dropped.
  // They are services, so they carry HST, are not discounted by a promo, and ride INSIDE the
  // order's subtotal (as order_items of kind 'service') — the delivery fee is inferred everywhere
  // as total − subtotal − hst, so leaving them out of the subtotal would turn every add-on into
  // an inflated "delivery fee".
  let addonLines = [];
  if (deliveryMethod === 'delivery' && Array.isArray(body.addons) && body.addons.length) {
    try {
      addonLines = priceAddons(body.addons, items, { deliveryMethod, priceOverrides: await loadAddonOverrides() }).lines;
    } catch (e) {
      console.error('add-on pricing failed (continuing without add-ons)', e.message);
    }
  }
  const addonsTotal = round2(addonLines.reduce((a, l) => a + l.amount, 0));
  const orderSubtotal = round2(subtotal + addonsTotal);
  const hst = round2((discounted + addonsTotal + deliveryFee) * HST_RATE);
  const total = round2(discounted + addonsTotal + deliveryFee + hst);

  if (cardOnline && total > CARD_MAX_ONLINE) {
    return NextResponse.json({ error: `Card payment online is for orders up to $${CARD_MAX_ONLINE.toLocaleString('en-CA')}. Please choose e-transfer for this one.` }, { status: 400 });
  }

  // ---- store credit (authoritative; the browser's figure is never used) ----
  // A transferable code, no expiry. Unlike a promo it is REFUSED rather than
  // dropped when it doesn't hold: the customer is counting on it to pay.
  let creditCode = null;
  let creditToUse = 0;
  if (storeCreditRaw) {
    if (cardOnline) {
      return NextResponse.json({ error: 'Store credit can’t be combined with card payment yet — please remove the code or contact sales@bargainbay.ca.' }, { status: 400 });
    }
    const credit = await getStoreCredit(storeCreditRaw).catch(() => null);
    if (!credit) return NextResponse.json({ error: 'That store credit code wasn’t found. Check it and try again.' }, { status: 400 });
    if (credit.balance <= 0.004) return NextResponse.json({ error: 'That store credit has no balance left.' }, { status: 400 });
    creditCode = credit.code;
    creditToUse = round2(Math.min(credit.balance, total));
  }

  // ---- optional account creation ----
  let userId = session?.userId || null;
  let newSessionToken = null;
  if (!session && password) {
    if (password.length < 8) {
      return NextResponse.json({ error: 'Account password must be at least 8 characters (or leave it blank for guest checkout).' }, { status: 400 });
    }
    try {
      const hash = await hashPassword(password);
      const { rows } = await query(
        `INSERT INTO users (email, name, phone, password_hash)
         VALUES ($1, $2, $3, $4) ON CONFLICT (email) DO NOTHING
         RETURNING id, email, name`,
        [email, name, phone || null, hash]
      );
      if (rows.length) {
        userId = rows[0].id;
        newSessionToken = await createSessionToken(rows[0]);
      }
      // If the email already has an account, continue as guest — we can't
      // attach the order to an account that wasn't authenticated.
    } catch (e) {
      console.error('account creation during checkout failed (continuing as guest)', e);
    }
  }

  // ---- create order + items + reservations atomically ----
  // First-touch marketing attribution from the bb_attr cookie (best-effort).
  // ensureAttributionColumns also provisions lead_source, which this insert
  // stamps as 'website' — a storefront checkout IS a website lead, and stamping
  // it here means the lead report needs no inference at read time and every
  // sale carries its own answer. `source` beside it stays the AD channel (Meta,
  // Google, Direct …), so an ad-driven order is both, and neither is lost.
  const attr = readAttribution(req);
  try { await ensureAttributionColumns(); } catch (e) { console.error('attribution columns', e.message); }
  // Unconditional: the INSERT below names coupon_code/discount whether or not a
  // code was entered, so a database that hasn't run the migration would fail
  // EVERY checkout, not just the ones with a promo.
  try { await ensureCouponSchema(); } catch (e) { console.error('coupon columns', e.message); }
  try { await ensureOrderLineKind(); } catch (e) { console.error('order line kind column', e.message); }
  if (creditCode) {
    try { await query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS store_credit numeric(10,2) NOT NULL DEFAULT 0'); } catch (e) { console.error('store credit column', e.message); }
  }
  // A signed-in customer already proved they hold this mailbox when they set a
  // password on the account, so their order skips the confirm-your-email step
  // entirely and is stamped verified on creation. Guests get a token.
  const preVerified = !!session?.userId;
  const verifyToken = (!cardOnline && !preVerified) ? newVerifyToken() : null;

  // Units still on the way are sold as a pre-order: every line says so, and an
  // unpaid order's hold is counted from the arrival date rather than from today.
  const today = torontoToday();
  const preorderEta = preorderDate(items, today);
  const lineTitle = (u) => {
    const t = u.title || `${u.make} ${u.model}`;
    return u.comingSoon ? preorderTitle(t, u.comingSoon.eta) : t;
  };
  const offlineHold = preorderEta ? preorderHoldMinutes(preorderEta, today, CHECKOUT_HOLD_MINUTES) : CHECKOUT_HOLD_MINUTES;

  let order;
  try {
    order = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO orders (user_id, email, name, phone, delivery_method, address, city, postal,
                             status, subtotal, hst, total, payment_method, source, utm_campaign, referrer,
                             coupon_code, discount, ip, user_agent, verify_token, verified_at, lead_source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending_payment',$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,'website')
         RETURNING id`,
        [userId, email, name, phone || null, deliveryMethod,
         address || null, city || null, postal || null, orderSubtotal, hst, total,
         paymentMethod, attr.source, attr.campaign, attr.referrer,
         appliedCode, discount,
         ip, userAgent(req), verifyToken, preVerified ? new Date() : null]
      );
      const orderId = rows[0].id;
      const { rows: numbered } = await client.query(
        `UPDATE orders SET order_number = 'BB-' || (1000 + id) WHERE id = $1 RETURNING order_number`,
        [orderId]
      );
      // Card checkout holds the unit for 30 min (pay-now window); offline orders
      // hold it long-term until the owner confirms payment or cancels a no-show.
      await offers.consumeOffers(client, await offers.offerScope(session, email), skus, orderId);
      await reserveWithClient(client, skus, orderId, cardOnline ? RESERVATION_MINUTES : offlineHold);
      if (preorderEta) await client.query('UPDATE orders SET preorder_eta = $2 WHERE id = $1', [orderId, preorderEta]);
      for (const u of items) {
        await client.query(
          "INSERT INTO order_items (order_id, sku, title, price, kind) VALUES ($1,$2,$3,$4,'unit')",
          [orderId, u.id, lineTitle(u), priceOf(u)]
        );
      }
      // The add-ons a customer chose, as service lines on the order: that is what puts an
      // installation / haul-away on the dispatch stop and on the packing slip.
      for (const l of addonLines) {
        await client.query(
          "INSERT INTO order_items (order_id, sku, title, price, kind) VALUES ($1,NULL,$2,$3,'service')",
          [orderId, l.description, l.amount]
        );
      }
      // Book the redemption in the same transaction as the order it belongs to —
      // a coupon must never be counted against an order that failed to be created.
      if (creditCode && creditToUse > 0) {
        // Taken inside the order's own transaction: a credit can never be spent on an order that failed to be created.
        await spendStoreCredit(client, creditCode, creditToUse, { orderId, ref: numbered[0].order_number, exact: true });
        await client.query('UPDATE orders SET store_credit = $2 WHERE id = $1', [orderId, creditToUse]);
      }
      if (coupon) await redeemCouponWithClient(client, coupon, { orderId, email, subtotal, discount: mainDiscount });
      if (attributeTo) await redeemCouponWithClient(client, attributeTo, { orderId, email, subtotal, discount: 0 });
      if (cartOffer) await useCartOfferWithClient(client, cartOffer.id, orderId);
      // A seller's units: re-verify they are still on sale, then write each seller's part of the order.
      await createVendorOrdersTx(client, {
        orderId, orderNumber: numbered[0].order_number, units: items, deliveryMethod,
        feeCents: Math.round(DELIVERY_FEE * 100), hstCharged: hst > 0
      });
      return { id: orderId, orderNumber: numbered[0].order_number };
    });
  } catch (e) {
    if (e.code === 'SKU_HELD') {
      return NextResponse.json(
        { error: 'Someone else just started checking out with one of your items. It may free up in ~30 minutes.', unavailable: [e.sku] },
        { status: 409 }
      );
    }
    if (e.code === 'OFFER_GONE') return NextResponse.json({ error: `${e.message} Press Place order again to continue at the regular price.`, offerGone: true }, { status: 409 });
    if (e.code === 'NOT_PICKABLE') return NextResponse.json({ error: e.message }, { status: 400 });
    if (creditCode && /store credit/i.test(e.message || '')) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error('checkout transaction failed', e);
    return NextResponse.json({ error: 'Could not create your order. Please try again.' }, { status: 500 });
  }

  // Fold this buyer into the client database (guests included). Best-effort —
  // the CRM must never block a sale.
  // A buyer who used a referral partner's code or link is put under that partner (never moved if already under one).
  upsertCustomer({ email, name, phone, address, city, postal, userId })
    .then(() => attachPartnerForOrder({ couponCode: appliedCode, typedCode: memberCodeRefused ? null : couponCode, email, name, phone, userId }))
    .catch((e) => console.error('customer upsert failed', e.message));

  // Express consent, if they ticked the box. Best-effort and AFTER the order is
  // safely created — same rule as the CRM write above: a consent record must
  // never cost us a sale. Note that buying at all gives us implied consent for
  // 24 months under CASL's existing-business-relationship rule (see
  // lib/consent), so an untouched box is not the same as being unreachable —
  // it just isn't an express yes, and it is not recorded as one.
  if (body.marketingOptIn === true) {
    grantConsent({
      channel: 'email', email, source: 'checkout', ip,
      evidence: String(body.marketingOptInText || '').slice(0, 500) || 'Ticked the marketing box at checkout'
    }).catch((e) => console.error('consent record failed', e.message));
  }

  // The separate, unticked text-message box. Same rule: never costs a sale. The customer is saved above.
  if (body.smsOptIn === true) {
    await subscribeToTexts({ phone, name, source: 'checkout', ip, where: 'the checkout page', ensureCustomer: false })
      .catch((e) => console.error('sms consent record failed', e.message));
  }

  // Meta hears about this sale only once it is paid (lib/meta-purchases). Keep the
  // shopper's pixel cookies now. Awaited (Vercel freeze), never costs the sale.
  await recordWebOrderForMeta(order.id, req)
    .catch((e) => console.error('meta purchase record failed', e.message));
  // The same for Google Analytics, which passes the paid sale on to Google Ads.
  await recordWebOrderForGoogle(order.id, req)
    .catch((e) => console.error('google purchase record failed', e.message));

  // Give the web sale an INV- number and a row in the invoice ledger, so every
  // sale carries the same paperwork whether it came from the storefront or from
  // a rep. It ATTACHES to the order just created rather than raising a new one,
  // and it is not emailed — the order confirmation below already carries the same
  // itemisation and e-transfer instructions, so a second email would just confuse
  // the customer. The order remains the source of truth; the invoice mirrors it.
  // Best-effort: paperwork must never cost us the sale.
  let webInvoice = null;
  try {
    webInvoice = await createAndSendInvoice({
      name, email, phone,
      items: [
        ...items.map((u) => ({ description: lineTitle(u), amount: priceOf(u), sku: u.id })),
        ...(deliveryFee ? [{ description: shipments > 1 ? `Delivery (${shipments} shipments)` : `Delivery — ${deliveryQuote.label}`, amount: deliveryFee, kind: 'service' }] : []),
        ...addonLines.map((l) => ({ description: l.description, amount: l.amount, kind: 'service' })),
        // The discount rides as a negative service line, so the invoice totals
        // what the customer actually pays and the code is on the paperwork.
        ...(mainDiscount ? [{ description: promoLabel, amount: -mainDiscount, kind: 'discount' }] : []),
        ...(offerOff ? [{ description: 'Extra 5% off (30-minute cart offer)', amount: -offerOff, kind: 'discount' }] : []),
        ...(pedestal.discount ? [{ description: `${PEDESTAL_PCT}% off matching pedestal`, amount: -pedestal.discount, kind: 'discount' }] : [])
      ],
      addHst: hst > 0,
      // The order it attaches to was already stamped 'website' at insert; saying
      // it on the invoice too keeps the invoice list readable. stampLead uses
      // COALESCE on an attach, so this can never overwrite the order's own answer.
      leadSource: 'website',
      deliveryMethod, address, city, postal,
      memo: `Online order ${order.orderNumber}.${deliveryQuote && !deliveryQuote.verified ? ' DELIVERY DISTANCE NOT VERIFIED — charged Zone A; check the address and correct the fee if it is farther.' : ''}`,
      sendEmail: false,
      channel: 'web',
      attachToOrderId: order.id,
      createdBy: { email: 'website@bargainbay.ca', name: 'Website' }
    });
  } catch (e) {
    console.error('web order invoice creation failed', order.orderNumber, e.message);
  }
  // The credit pays the invoice as a tender, so a credit that covers the whole
  // sale settles it (and confirms the order) exactly as a payment would.
  let creditSettled = false;
  if (creditCode && creditToUse > 0 && webInvoice?.id) {
    try {
      const paid = await recordInvoicePayment(webInvoice.id, { amount: creditToUse, method: 'credit', note: `Store credit ${creditCode}` });
      creditSettled = !!paid.fullyPaid;
    } catch (e) {
      console.error('store credit payment record failed', order.orderNumber, e.message);
    }
  }

  const trackUrl = `/order/${order.orderNumber}` + (userId ? '' : `?email=${encodeURIComponent(email)}`);

  let payload;
  if (cardOnline) {
    // ---- hosted payment via Clover ----
    try {
      const amountCents = Math.round(total * 100);
      const orderPage = `${siteUrl()}/order/${order.orderNumber}?t=${linkToken('order', order.orderNumber)}`;
      if (!webInvoice?.id) throw new Error('no invoice to record the payment on');
      const { url, sessionId } = await createHostedCheckout({
        amountCents, reference: `order ${order.orderNumber}`,
        details: items.map((u) => `${u.make} ${u.model}`).join(', '),
        name, email, phone,
        successUrl: `${orderPage}&status=success`,
        failureUrl: `${siteUrl()}/checkout?status=failed`
      });
      await rememberCardCheckout({ sessionId, orderId: order.id, invoiceId: webInvoice.id, amountCents });
      payload = {
        url, orderNumber: order.orderNumber, total, discount, couponCode: appliedCode, couponError,
        cardRetry: { order: order.orderNumber, token: linkToken('cardretry', order.orderNumber) }
      };
    } catch (e) {
      console.error('Clover checkout failed — cancelling order', e);
      await recordCardEvent({ kind: 'no_page', orderId: order.id, invoiceId: webInvoice?.id || null, amountCents: Math.round(total * 100), detail: e.message });
      await releaseCardAttempt(order.orderNumber).catch((err) => console.error('card release failed', err.message));
      return NextResponse.json({ error: 'Card payment is unavailable right now. Please try again, or choose e-transfer.' }, { status: 502 });
    }
  } else {
    // ---- offline payment: order placed, awaiting e-transfer or pay-on-pickup ----
    // Stays 'pending_payment' (its label "Pending payment" fits) until the owner
    // marks it Confirmed once the money lands. The long reservation holds the unit.
    // Customer receipt + owner alert (fire-and-forget; never blocks the order).
    sendOrderEmails(
      { orderNumber: order.orderNumber, name, email, deliveryMethod, address, city, postal,
        subtotal: orderSubtotal, unitCount: items.length, hst, total, paymentMethod, discount, couponCode: appliedCode, storeCredit: creditToUse },
      [...items.map((u) => ({
        title: lineTitle(u), price: priceOf(u),
        finalSale: isFinalSale(priceOf(u) * (subtotal > 0 ? (subtotal - discount) / subtotal : 1), u.compareAt, u.id)
      })),
       ...addonLines.map((l) => ({ title: l.description, price: l.amount }))]
    ).catch((e) => console.error('order emails failed', e.message));
    // Confirm-it's-really-you link. The unit is ALREADY held at this point, so a
    // genuine buyer never races anyone while they go find the email; not clicking
    // is what releases it (see expireReservations).
    //
    // AWAITED, unlike the receipt above it, and the difference is what happens
    // when the send is lost. A dropped receipt is a customer who doesn't get a
    // copy of something they can already see on their order page. A dropped
    // VERIFY email is a customer who is never asked to confirm, cannot confirm,
    // and has the appliance they just bought cancelled out from under them
    // twelve hours later by the sweep above. Fired and forgotten, that was a
    // real possibility: this function is frozen the moment the response goes
    // out, and a send still in flight is abandoned (see the driver completion
    // emails, PR #211, for the same bug caught in production).
    if (verifyToken) {
      await sendOrderVerifyEmail({
        to: email, name, orderNumber: order.orderNumber, token: verifyToken,
        items: items.map((u) => ({ title: lineTitle(u) }))
      }).catch((e) => console.error('order verify email failed', e.message));
    }
    payload = {
      orderUrl: trackUrl, orderNumber: order.orderNumber, total,
      discount, couponCode: appliedCode, couponError,
      storeCredit: creditToUse, storeCreditCode: creditCode, paidByCredit: creditSettled,
      verifyEmailSent: !!verifyToken
    };
  }

  // ---- told, not discovered: goods sold for less than they cost ----
  // The automatic promotions are floored per unit and cannot do this; a typed
  // code, a member price or a below-cost clearance markdown still can, and the
  // owner wants to hear about it the day it happens rather than find it in the
  // books. A missing cost is unknown, never zero, so nothing is flagged on a
  // guess. Awaited (this function is frozen once the response goes out) and
  // best-effort: it never touches the order.
  try {
    const known = items.filter((u) => Number(u.cost) > 0);
    const cost = round2(known.reduce((a, u) => a + Number(u.cost), 0));
    const goodsNet = round2(known.reduce((a, u) => a + priceOf(u), 0) - (known.length === items.length ? discount : 0));
    if (known.length && cost > 0 && goodsNet < cost) {
      await sendEmail({
        to: SERVICE_EMAIL,
        subject: `Below-cost order ${order.orderNumber}: ${money(cost - goodsNet)} under cost`,
        html: `<p>Order <b>${order.orderNumber}</b> sells goods for ${money(goodsNet)} against a cost of ${money(cost)} (${money(cost - goodsNet)} under).</p>`
          + `<p>${discount ? `Discount applied: ${money(discount)} (${appliedCode || ''}).` : 'No discount was applied, so the price itself is under cost (member or clearance price).'}</p>`
          + `<p>${items.map((u) => `${u.id} ${u.make || ''} ${u.model || ''}: price ${money(priceOf(u))}, cost ${money(Number(u.cost) || 0)}`).join('<br>')}</p>`
      });
    }
  } catch (e) {
    console.error('below-cost alert failed', e.message);
  }

  const res = NextResponse.json(payload);
  if (newSessionToken) res.cookies.set(SESSION_COOKIE, newSessionToken, sessionCookieOptions());
  return res;
}
