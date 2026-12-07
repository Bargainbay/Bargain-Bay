import { NextResponse } from 'next/server';
import { runSaleIntegrity } from '../../../../lib/sale-integrity';
import { endCyberMondaySale } from '../../../../lib/sale-end';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// Every 20 minutes: anything with money paid is Sold on the tracker, and every
// sold unit has a cost. Fixes what it can, proves it, and tells the owner the rest.
async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  // The Cyber Monday prices come off here once Nov 30 is over; it is a no-op before and after. A failure is retried
  // in 20 minutes and fails this run so the health email names it.
  const saleEnd = await endCyberMondaySale().catch((e) => ({ error: e?.message || 'failed' }));
  if (saleEnd.error) console.error('sale end failed', saleEnd.error);
  try {
    const r = await runSaleIntegrity();
    // Problems left over are a failed run, so the daily health email says so too.
    const bad = Boolean(r.problems?.length || saleEnd.error);
    return NextResponse.json({ ok: !bad, ...r, saleEnd }, { status: bad ? 502 : 200 });
  } catch (e) {
    console.error('sale integrity failed', e?.message || e);
    return NextResponse.json({ ok: false, error: e?.message || 'failed', saleEnd }, { status: 500 });
  }
}
const beat = withHeartbeat('sale-integrity', run);
export const GET = beat;
export const POST = beat;
