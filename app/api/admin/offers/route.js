import { NextResponse } from 'next/server';
import { getSession, isAdmin, isStaff } from '../../../../lib/auth';
import { hasDb } from '../../../../lib/db';
import { listOffersAdmin, decideOffer, closeOffer, reactivateOffer, assignOffer, openOfferCount, offersForSales, getOfferModes, setOfferMode, OfferError } from '../../../../lib/member-offers';

export const dynamic = 'force-dynamic';

// Staff read the queue and ANSWER offers (accept / counter / decline; the floor is enforced in decideOffer). Cost and margin are
// stripped for sales. The per-unit override, reactivating a lapsed offer and giving an offer to a rep are ADMIN only.
async function gate(allowed = isAdmin) {
  const session = await getSession();
  if (!session) return { res: NextResponse.json({ error: 'Not signed in' }, { status: 401 }) };
  if (!allowed(session)) return { res: NextResponse.json({ error: 'Not authorized' }, { status: 403 }) };
  if (!hasDb()) return { res: NextResponse.json({ error: 'Database not configured' }, { status: 503 }) };
  return { session };
}

export async function GET(req) {
  const g = await gate(isStaff); if (g.res) return g.res;
  const admin = isAdmin(g.session);
  const sp = new URL(req.url).searchParams;
  if (sp.get('modes') && admin) return NextResponse.json({ modes: await getOfferModes() });
  if (sp.get('count')) return NextResponse.json({ pending: await openOfferCount() });
  const offers = await listOffersAdmin({ status: sp.get('status') || 'open' });
  return NextResponse.json({ offers: admin ? offers : offersForSales(offers) });
}

export async function POST(req) {
  const g = await gate(isStaff); if (g.res) return g.res;
  let b; try { b = await req.json(); } catch { b = {}; }
  if ((b.action === 'mode' || b.action === 'reactivate' || b.action === 'assign') && !isAdmin(g.session)) return NextResponse.json({ error: 'Only an admin can do that.' }, { status: 403 });
  if (b.action === 'mode') {
    try { return NextResponse.json(await setOfferMode(b.sku, b.mode || null, g.session)); }
    catch (e) { return NextResponse.json({ error: e.message || 'Could not save.' }, { status: 400 }); }
  }
  const id = Number(b.id);
  if (!Number.isInteger(id)) return NextResponse.json({ error: 'Which offer?' }, { status: 400 });
  try {
    if (b.action === 'reactivate') return NextResponse.json(await reactivateOffer(id, g.session));
    if (b.action === 'assign') return NextResponse.json(await assignOffer(id, b.rep, g.session));
    if (b.action === 'close') return NextResponse.json(await closeOffer(id, g.session));
    return NextResponse.json(await decideOffer(id, b.decision, { price: b.price, note: b.note }, g.session));
  } catch (e) {
    if (e instanceof OfferError) return NextResponse.json({ error: e.message, code: e.code }, { status: 409 });
    return NextResponse.json({ error: 'Could not save that decision.' }, { status: 500 });
  }
}
