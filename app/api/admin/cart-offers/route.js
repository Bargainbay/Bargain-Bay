// Send the 30-minute abandoned-cart offer. Admin: it gives money off. Dry run unless told otherwise.
import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { sendCartOffers } from '../../../../lib/cart-offer';
import { audit } from '../../../../lib/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req) {
  const s = await getSession();
  if (!s || !isAdmin(s)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  try {
    const dryRun = body.dryRun !== false;
    const out = await sendCartOffers({ cartIds: body.cartIds, dryRun });
    if (!dryRun) {
      await audit(s, { action: 'cart_offer.send', entity: 'cart_offers', entityId: '-',
        summary: `Sent the extra 5% cart offer to ${out.sent.length} shopper(s)`, detail: { sent: out.sent } });
    }
    return NextResponse.json(out);
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
