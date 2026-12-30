import { NextResponse } from 'next/server';
import { runBalanceWatch } from '../../../../lib/balance-watch';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 90;

async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  const result = await runBalanceWatch();
  return NextResponse.json(result, { status: result.ok ? 200 : 500 });
}

const beat = withHeartbeat('balance-watch', run);
export const GET = beat;
export const POST = beat;
