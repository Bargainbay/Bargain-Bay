import { NextResponse } from 'next/server';
import { runSiteWatch, runRsOpsWatch } from '../../../../lib/site-watch';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 90;

async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  // Separately caught: one watcher failing must not silence the other.
  const failed = (e) => ({ ok: false, error: String(e?.message || e) });
  const [shop, rsops] = await Promise.all([runSiteWatch().catch(failed), runRsOpsWatch().catch(failed)]);
  const ok = shop.ok && rsops.ok;
  return NextResponse.json({ ...shop, ok, error: shop.error || rsops.error, rsops }, { status: ok ? 200 : 500 });
}

const beat = withHeartbeat('site-watch', run);
export const GET = beat;
export const POST = beat;
