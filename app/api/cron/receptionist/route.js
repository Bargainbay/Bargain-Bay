import { NextResponse } from 'next/server';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';
import { chaseUncalled, sendReports } from '../../../../lib/receptionist-ops';
import { isProduction } from '../../../../lib/environment';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// Every ten minutes: chase a phone lead nobody has called; at 8pm, send the report.
async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  if (!isProduction()) return NextResponse.json({ ok: true, skipped: 'not production' });
  const one = (fn) => fn().catch((e) => ({ error: e?.message || 'failed' }));
  const chase = await one(chaseUncalled);
  const report = await one(sendReports);
  const failed = !!(chase.error || report.error);
  return NextResponse.json({ ok: !failed, chase, report }, { status: failed ? 500 : 200 });
}

const beat = withHeartbeat('receptionist', run);
export const GET = beat;
export const POST = beat;
