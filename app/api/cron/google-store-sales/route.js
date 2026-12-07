import { NextResponse } from 'next/server';
import { syncStoreSales } from '../../../../lib/google-store-sales';
import { syncRsStoreSales } from '../../../../lib/google-rs-sales';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// Daily: refresh the sheets of in-person sales that Google Ads imports, one per business.
async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  // Each on its own: one business failing never holds up the other.
  const safe = (p) => p.catch((e) => {
    console.error('google store sales failed', e?.message || e);
    return { rows: 0, error: e?.message || 'failed' };
  });
  const shop = await safe(syncStoreSales());
  const rs = await safe(syncRsStoreSales());
  const error = shop.error || rs.error || null;
  return NextResponse.json({ ok: !error, ...shop, rs, ...(error ? { error } : {}) }, { status: error ? 502 : 200 });
}
const beat = withHeartbeat('google-store-sales', run);
export const GET = beat;
export const POST = beat;
