// Send the 30-minute abandoned-cart offer. Staff may send it for carts they name; only an admin
// may send to every cart at once. Dry run unless told otherwise.
import { NextResponse } from 'next/server';
import { getSession, isAdmin, isStaff } from '../../../../lib/auth';
import { sendCartOffers } from '../../../../lib/cart-offer';
import { processOptOutReplies } from '../../../../lib/cart-offer-replies';
import { audit } from '../../../../lib/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req) {
  const s = await getSession();
  if (!s || !isStaff(s)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  // Admin: read the sales mailbox for opt-out replies now, and say whether it can be read.
  if (body.action === 'check_replies') {
    if (!isAdmin(s)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
    return NextResponse.json(await processOptOutReplies());
  }
  if (!isAdmin(s) && !(Array.isArray(body.cartIds) && body.cartIds.length === 1)) {
    return NextResponse.json({ error: 'Send one cart at a time.' }, { status: 403 });
  }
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
