import { NextResponse } from 'next/server';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';
import { sendStockAlerts } from '../../../../lib/stock-alerts';
import { hasDb } from '../../../../lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// Hourly: tell shoppers about arrivals they asked to hear about (lib/stock-alerts).
async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  if (!hasDb()) return NextResponse.json({ ok: false, error: 'POSTGRES_URL is not set.' }, { status: 503 });
  try {
    return NextResponse.json({ ok: true, ...(await sendStockAlerts()) });
  } catch (e) {
    console.error('stock alerts cron failed', e);
    return NextResponse.json({ ok: false, error: e.message }, { status: 500 });
  }
}
const beat = withHeartbeat('stock-alerts', run);
export const GET = beat;
export const POST = beat;
