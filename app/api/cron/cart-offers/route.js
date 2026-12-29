import { NextResponse } from 'next/server';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { sendAutoCartOffers } from '../../../../lib/cart-offer';
import { processOptOutReplies } from '../../../../lib/cart-offer-replies';
import { withHeartbeat } from '../../../../lib/heartbeat';
import { hasDb } from '../../../../lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// Every 5 minutes: email the extra-5% offer for carts left about an hour ago.
async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  if (!hasDb()) return NextResponse.json({ ok: false, error: 'POSTGRES_URL is not set.' }, { status: 503 });
  try {
    // Opt-outs first, so a reply is honoured before anything else goes out.
    const replies = await processOptOutReplies();
    const out = await sendAutoCartOffers();
    return NextResponse.json({ ok: true, sent: out.sent.length, skipped: out.skipped.length, reason: out.reason || null, optedOut: replies.optedOut.length, replyError: replies.error });
  } catch (e) {
    console.error('cart-offers cron failed', e);
    return NextResponse.json({ ok: false, error: e.message }, { status: 500 });
  }
}
const beat = withHeartbeat('cart-offers', run);
export async function GET(req) { return beat(req); }
export async function POST(req) { return beat(req); }
