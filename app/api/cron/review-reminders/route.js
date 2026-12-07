import { NextResponse } from 'next/server';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';
import { sendReviewReminders } from '../../../../lib/review-reminders';
import { hasDb } from '../../../../lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// Daily: the one follow-up review request (lib/review-reminders). Does nothing unless switched on.
async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  if (!hasDb()) return NextResponse.json({ ok: false, error: 'POSTGRES_URL is not set.' }, { status: 503 });
  try {
    return NextResponse.json({ ok: true, ...(await sendReviewReminders()) });
  } catch (e) {
    console.error('review reminders cron failed', e);
    return NextResponse.json({ ok: false, error: e.message }, { status: 500 });
  }
}
const beat = withHeartbeat('review-reminders', run);
export const GET = beat;
export const POST = beat;
