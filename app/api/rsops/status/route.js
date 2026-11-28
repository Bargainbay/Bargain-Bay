import { NextResponse } from 'next/server';
import { setTrackerStatus, setTrackerStatuses } from '../../../../lib/sheets';
import { markIntakeTested } from '../../../../lib/intake';
import { handleRsopsReport, handleRsopsBatch } from '../../../../lib/rsops-incoming';

// RS Ops reporting a unit's real condition back to the master tracker.
//
// The tracker owns the retail price and derives the list price from the
// condition; RS Ops is the only thing that actually knows what state the machine
// is in, because it is the one that tested, repaired and cleaned it. This is the
// return leg of the pipeline that starts at /api/admin/purchase-intake.
//
// Machine-to-machine, same shared secret as the outbound manifest.
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req) {
  const key = process.env.RSOPS_INTAKE_KEY;
  if (!key) return NextResponse.json({ error: 'RSOPS_INTAKE_KEY not set' }, { status: 503 });
  const sent = req.headers.get('x-rsops-key') || '';
  if (sent.length !== key.length || sent !== key) {
    return NextResponse.json({ error: 'Bad or missing key' }, { status: 401 });
  }

  let body;
  try { body = await req.json(); } catch { body = {}; }

  // Batch form: RS Ops stamping a whole invoice's worth of units at once. One
  // sheet read for the lot instead of one per unit, which is the difference
  // between a 60-line invoice working and timing out.
  if (Array.isArray(body.units)) {
    const list = body.units.filter((u) => u && u.sku);
    if (!list.length) return NextResponse.json({ error: 'units is empty' }, { status: 400 });
    if (list.some((u) => /^tested working$/i.test(String(u.status || '')))) {
      return NextResponse.json({ error: 'Publish one unit at a time — going on sale has to wait for the price formulas.' }, { status: 400 });
    }
    try {
      const res = await handleRsopsBatch(list, (rest) => setTrackerStatuses(rest));
      return NextResponse.json({ ok: true, ...res });
    } catch (e) {
      return NextResponse.json({ error: e?.message || 'Tracker write failed' }, { status: 502 });
    }
  }

  const sku = String(body.sku || '').trim();
  const status = String(body.status || '').trim();
  const condition = body.condition ? String(body.condition).trim() : undefined;
  if (!sku || !status) return NextResponse.json({ error: 'sku and status are required' }, { status: 400 });

  // Going ON SALE is the one that needs the careful path: the Condition% and
  // Suggested-price cells are FORMULAS that recalc a beat after the condition
  // lands, and syncing too early reads a blank price and silently skips the
  // unit. markIntakeTested waits, syncs, and verifies it actually went live.
  const publishing = /^tested working$/i.test(status);
  if (publishing && !condition) {
    return NextResponse.json({ error: 'A unit cannot go on sale without a condition — that is what prices it.' }, { status: 400 });
  }

  try {
    const out = await handleRsopsReport({ sku, status }, {
      publishing,
      write: async () => {
        if (publishing) {
          const r = await markIntakeTested(sku, { condition });
          return { ok: true, sku, status, condition, live: r.live };
        }
        // Every other status is written as it stands. Any "Tested Working - …"
        // variant is sellable too (lib/csv.js isSellableStatus) but only if the row
        // already has a Condition, i.e. a price — they carry none from here, so they
        // never race the price formulas the way publishing with a new condition
        // does. The exact-match test above is about that race, not about what
        // publishes: it is the path that WRITES a condition and must wait for the
        // formulas, so widening it would put RS Ops' cleaning/QA updates through a
        // sync they do not need.
        await setTrackerStatus(sku, { status, condition, clearCondition: Boolean(body.clearCondition) });
        return { ok: true, sku, status, condition: condition || null, live: false };
      }
    });
    return NextResponse.json(out);
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Tracker write failed' }, { status: 502 });
  }
}
