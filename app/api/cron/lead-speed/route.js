import { NextResponse } from 'next/server';
import { leadSpeedPass, pulsePass } from '../../../../lib/elite';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 120;

// Every five minutes through the day: chase a lead nobody has answered, and (when its
// switch is on) ask yesterday's delivery customers for a rating.
async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  const one = (fn) => fn().catch((e) => ({ error: e?.message || 'failed' }));
  const leads = await one(leadSpeedPass);
  const pulse = await one(pulsePass);
  const failed = !!(leads.error || pulse.error);
  return NextResponse.json({ ok: !failed, leads, pulse }, { status: failed ? 500 : 200 });
}

const beat = withHeartbeat('lead-speed', run);
export const GET = beat;
export const POST = beat;
