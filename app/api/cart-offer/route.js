// The shopper's side of the cart offer: claim (starts the clock) and quote (a preview;
// /api/checkout works the figure out again). The signed link is the authorisation.
import { NextResponse } from 'next/server';
import { cartOfferState, claimCartOffer, cartOfferDiscount } from '../../../lib/cart-offer';
import { getMany } from '../../../lib/inventory';
import { resolvePrices } from '../../../lib/pricing';
import { getSession } from '../../../lib/auth';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const ref = { id: body.id, t: body.t };
  try {
    const offer = body.action === 'claim' ? await claimCartOffer(ref) : await cartOfferState(ref);
    if (!offer) return NextResponse.json({ ok: false }, { status: 200 });
    const left = offer.expiresAt ? Math.max(0, new Date(offer.expiresAt).getTime() - Date.now()) : 0;
    let discount = 0;
    const skus = Array.isArray(body.skus) ? body.skus.filter((x) => typeof x === 'string').slice(0, 50) : [];
    if (offer.state === 'running' && skus.length) {
      const items = await getMany(skus);
      const priced = await resolvePrices(items, await getSession());
      discount = await cartOfferDiscount(offer, items, priced, { otherDiscount: Number(body.otherDiscount) || 0 });
    }
    // msLeft, not a timestamp: the shopper's own clock may be wrong.
    return NextResponse.json({ ok: true, state: offer.state, skus: offer.skus, msLeft: left, discount });
  } catch (e) {
    console.error('cart offer failed', e.message);
    return NextResponse.json({ ok: false }, { status: 200 });
  }
}
