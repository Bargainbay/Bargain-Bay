import { NextResponse } from 'next/server';
import { modelPhotoRows, warmModelPhotos } from '../../../../lib/model-photos';
import { handlePhotoGaps } from '../../../../lib/catalog-sync';
import { fillSpecs } from '../../../../lib/spec-finder';
import { fillRetail } from '../../../../lib/retail-finder';
import { getAvailable } from '../../../../lib/inventory';
import { fillGalleries } from '../../../../lib/gallery-finder';
import { isProduction } from '../../../../lib/environment';
import { cronAuthorized } from '../../../../lib/cron-auth';
import { withHeartbeat } from '../../../../lib/heartbeat';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300;

// Hourly: the Manager keeps an eye out for stock that has landed on the site
// without a stock photo and fixes it (lib/stock-photo-finder.js), so a new lot
// is never left on placeholder art until tomorrow night. The same pass runs at
// the end of every inventory sync; this one catches whatever got onto the site
// by any other road and retries models it could not find earlier (at most once
// a day each — handlePhotoGaps remembers). It reads the products table only:
// it does not touch the tracker and does not list or delist anything.
async function run(req) {
  if (!cronAuthorized(req)) return NextResponse.json({ error: 'Not authorized' }, { status: 401 });
  try {
    await warmModelPhotos(true);
    const rows = await modelPhotoRows();
    const missing = rows.filter((r) => r.source === 'missing');
    const r = missing.length ? await handlePhotoGaps(missing) : { fixed: [], remaining: [], told: 0 };
    // Then the extra pictures (sides, inside, close-ups) for a few newer models.
    // A refusal there is reported but is not a failed pass: the page still has its
    // lead photo, and it is asked again next hour.
    const extra = isProduction()
      ? await fillGalleries(rows.map((x) => x.model)).catch((e) => ({ filled: [], error: e?.message || 'failed' }))
      : { filled: [] };
    // Then descriptions and sizes for models that have none.
    const specs = isProduction()
      ? await fillSpecs(rows).catch((e) => ({ set: [], error: e?.message || 'failed' }))
      : { set: [] };
    // And market prices for units that have none, so no sticker goes out with an empty box.
    const retail = isProduction()
      ? await getAvailable().then((units) => fillRetail(units)).catch((e) => ({ set: [], error: e?.message || 'failed' }))
      : { set: [] };
    // A failed pass must not count as a success: the health check is what says
    // the finder has stopped (the Manager no longer lists what it has not tried).
    return NextResponse.json({ ok: !r.error, missing: missing.length, set: r.fixed.length, stillMissing: r.remaining.length, told: r.told, error: r.error, galleries: extra.filled.length, galleryError: extra.error || undefined, described: specs.set.length, specError: specs.error || undefined, priced: retail.set.length, retailError: retail.error || undefined }, { status: r.error ? 500 : 200 });
  } catch (e) {
    console.error('stock photo pass failed', e?.message || e);
    return NextResponse.json({ ok: false, error: e?.message || 'failed' }, { status: 500 });
  }
}
const beat = withHeartbeat('stock-photos', run);
export const GET = beat;
export const POST = beat;
