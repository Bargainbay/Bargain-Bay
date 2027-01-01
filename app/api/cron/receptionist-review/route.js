import { NextResponse } from 'next/server';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';
import { weeklyReview } from '../../../../lib/rx-review';
import { isProduction } from '../../../../lib/environment';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

// Mondays: the week's fumbled calls and the solved-on-the-call rate.
async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  if (!isProduction()) return NextResponse.json({ ok: true, skipped: 'not production' });
  try { return NextResponse.json({ ok: true, ...await weeklyReview() }); }
  catch (e) { return NextResponse.json({ ok: false, error: e.message }, { status: 500 }); }
}

const beat = withHeartbeat('receptionist-review', run);
export const GET = beat;
export const POST = beat;
