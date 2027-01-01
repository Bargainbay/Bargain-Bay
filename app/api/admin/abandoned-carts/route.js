// Staff, not admin: this is what a rep does with a customer on the phone.
// Nothing here is cost-derived. Sending the 5% offer is separate (/api/admin/cart-offers).
// GET lists the carts; POST clears ones that have been dealt with, or (ADMIN) puts one on a rep's to-do list.
import { NextResponse } from 'next/server';
import { getSession, isStaff, isAdmin } from '../../../../lib/auth';
import { recentCartOffers } from '../../../../lib/cart-offer';
import { assignableReps } from '../../../../lib/lead-log';
import { audit } from '../../../../lib/audit';
import { abandonedCarts, raiseAbandonedCartTasks, clearAbandonedCarts, assignAbandonedCart, DEFAULT_QUIET_HOURS } from '../../../../lib/abandoned-carts';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req) {
  const s = await getSession();
  if (!s || !isStaff(s)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const hours = Number(new URL(req.url).searchParams.get('hours')) || DEFAULT_QUIET_HOURS;
  // Raising is idempotent, so the first rep to open the dashboard after a cart
  // goes quiet is what puts it on everyone's list — no waiting for the nightly.
  await raiseAbandonedCartTasks({ hours }).catch(() => {});
  const carts = await abandonedCarts({ hours });
  // The list still shows if the offer history cannot be read; the send itself re-checks.
  const offers = await recentCartOffers(carts.map((c) => c.email)).catch(() => new Map());
  return NextResponse.json({
    hours,
    canSendOffer: true,
    // Only an admin hands carts out, so only an admin is sent the list of reps.
    reps: isAdmin(s) ? await assignableReps({ email: s.email, admin: true }).catch(() => []) : [],
    carts: carts.map((c) => ({ ...c, offer: offers.get(String(c.email || '').toLowerCase()) || null }))
  });
}

// "Spoken to": { action: 'clear', ids: [cart id, ...] }. Who cleared it comes from the session.
export async function POST(req) {
  const s = await getSession();
  if (!s || !isStaff(s)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  if (body?.action === 'assign') {
    if (!isAdmin(s)) return NextResponse.json({ error: 'Only an admin can do that.' }, { status: 403 });
    try {
      const out = await assignAbandonedCart({ id: body.id, rep: body.rep, by: s.email });
      await audit(s, { action: 'cart.assign', entity: 'cart_sessions', entityId: String(body.id), summary: `Gave an abandoned cart to ${out.assignedTo}` });
      return NextResponse.json({ ok: true, ...out });
    } catch (e) {
      console.error('assigning an abandoned cart failed:', e.message);
      return NextResponse.json({ error: e.message }, { status: 409 });
    }
  }
  if (body?.action !== 'clear') return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  try {
    return NextResponse.json({ ok: true, ...(await clearAbandonedCarts({ ids: body.ids, by: s.email })) });
  } catch (e) {
    console.error('clearing abandoned carts failed:', e.message);
    return NextResponse.json({ error: 'Could not clear. Try again.' }, { status: 500 });
  }
}
