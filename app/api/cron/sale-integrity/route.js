import { NextResponse } from 'next/server';
import { runSaleIntegrity, delistGoneUnits } from '../../../../lib/sale-integrity';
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
  // Sold on the tracker by hand => off the website now, not at tonight's sync.
  const delist = await delistGoneUnits().catch((e) => ({ delisted: [], error: e?.message || 'failed' }));
  if (delist.error) console.error('delist sold units failed', delist.error);
  try {
    const r = await runSaleIntegrity();
    // Problems left over are a failed run, so the daily health email says so too.
    const bad = Boolean(r.problems?.length || saleEnd.error || delist.error);
    // Say what is wrong, or the heartbeat records a failure with no reason.
    const why = [...(r.problems || []).map((p) => p.text), saleEnd.error, delist.error].filter(Boolean);
    const error = bad ? `Ran, but ${why.length} thing${why.length === 1 ? '' : 's'} need you: ${why.join(' | ')}` : undefined;
    return NextResponse.json({ ok: !bad, ...r, saleEnd, delist, error }, { status: bad ? 502 : 200 });
  } catch (e) {
    console.error('sale integrity failed', e?.message || e);
    return NextResponse.json({ ok: false, error: e?.message || 'failed', saleEnd }, { status: 500 });
  }
}
const beat = withHeartbeat('sale-integrity', run);
export const GET = beat;
export const POST = beat;
