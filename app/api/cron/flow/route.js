// Every five minutes: the callback clock, delivery messages, follow-ups and cases.
import { NextResponse } from 'next/server';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';
import { isProduction } from '../../../../lib/environment';
import { flowCronTick } from '../../../../lib/flow-registry';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  if (!isProduction()) return NextResponse.json({ ok: true, skipped: 'not production' });
  const r = await flowCronTick();
  return NextResponse.json({ ok: !r.error, ...r }, { status: r.error ? 500 : 200 });
}

const beat = withHeartbeat('flow', run);
export const GET = beat;
export const POST = beat;
