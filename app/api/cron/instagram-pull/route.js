import { NextResponse } from 'next/server';
import { pullConversations } from '../../../../lib/instagram';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// Every 5 minutes: read the latest Instagram conversations from Meta and store them, so a giveaway
// winner's answer is on the site (and visible to the Manager) soon after they send it. It only
// stores; it never replies. A Meta refusal is recorded in the 'instagram_last_pull' setting and shown
// on the giveaway page rather than failing the run, because until App Review passes Meta may refuse.
async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  const r = await pullConversations();
  return NextResponse.json(r);
}

const beat = withHeartbeat('instagram-pull', run);
export const GET = beat;
export const POST = beat;
