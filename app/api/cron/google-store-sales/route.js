import { NextResponse } from 'next/server';
import { syncStoreSales } from '../../../../lib/google-store-sales';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// Daily: refresh the sheet of paid store sales that Google Ads imports.
async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  try {
    return NextResponse.json({ ok: true, ...(await syncStoreSales()) });
  } catch (e) {
    console.error('google store sales failed', e?.message || e);
    return NextResponse.json({ ok: false, error: e?.message || 'failed' }, { status: 502 });
  }
}
const beat = withHeartbeat('google-store-sales', run);
export const GET = beat;
export const POST = beat;
