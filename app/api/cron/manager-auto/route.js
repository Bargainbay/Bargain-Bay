import { NextResponse } from 'next/server';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';
import { runManagerAuto } from '../../../../lib/manager-auto';
import { handOffOverdue } from '../../../../lib/overdue-handoff';
import { hasDb } from '../../../../lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 120;

// Every ten minutes. Each job decides its own hours, switch and "already sent"
// (lib/manager-auto.js). `?dry=1` lists what every job would send, and sends nothing.
async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  if (!hasDb()) return NextResponse.json({ ok: false, error: 'POSTGRES_URL is not set.' }, { status: 503 });
  const dry = new URL(req.url).searchParams.get('dry') === '1';
  try {
    const r = await runManagerAuto({ dry });
    const overdue = dry ? null : await handOffOverdue().catch((e) => ({ error: e?.message || 'failed' }));
    if (overdue?.error) console.error('overdue hand-off failed', overdue.error);
    const ok = r.ok && !overdue?.error;
    return NextResponse.json({ ...r, ok, overdue, error: overdue?.error ? `Overdue hand-off: ${overdue.error}` : r.error }, { status: ok ? 200 : 500 });
  } catch (e) {
    console.error('manager-auto cron failed', e?.message || e);
    return NextResponse.json({ ok: false, error: e?.message || 'failed' }, { status: 500 });
  }
}
const beat = withHeartbeat('manager-auto', run);
export const GET = beat;
export const POST = beat;
