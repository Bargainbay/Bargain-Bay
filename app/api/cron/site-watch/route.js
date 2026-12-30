import { NextResponse } from 'next/server';
import { runSiteWatch } from '../../../../lib/site-watch';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 90;

async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  const result = await runSiteWatch();
  return NextResponse.json(result, { status: result.ok ? 200 : 500 });
}

const beat = withHeartbeat('site-watch', run);
export const GET = beat;
export const POST = beat;
