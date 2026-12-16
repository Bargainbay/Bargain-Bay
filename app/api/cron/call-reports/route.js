import { NextResponse } from 'next/server';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';
import { reportCalls } from '../../../../lib/call-reports';
import { closeSettled } from '../../../../lib/happened';
import { sweepTeamCalls } from '../../../../lib/team-calls';
import { isProduction } from '../../../../lib/environment';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// Every minute: report each call the AI receptionist has finished.
async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  if (!isProduction()) return NextResponse.json({ ok: true, skipped: 'not production' });
  const r = await reportCalls().catch((e) => ({ error: e?.message || 'failed' }));
  // A RingCentral hiccup must not mark the reports as failed.
  const team = await sweepTeamCalls().catch((e) => { console.error('team calls', e.message); return { error: e.message }; });
  const settled = await closeSettled().catch((e) => { console.error('settled tasks', e.message); return { error: e.message }; });
  return NextResponse.json({ ok: !r.error, ...r, team, settled }, { status: r.error ? 500 : 200 });
}

const beat = withHeartbeat('call-reports', run);
export const GET = beat;
export const POST = beat;
