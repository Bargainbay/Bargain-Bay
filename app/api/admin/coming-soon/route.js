import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { comingSoonSummary, markArrived } from '../../../../lib/coming-soon';
import { publishIncoming, setIncomingCondition } from '../../../../lib/coming-soon-publish';
import { audit } from '../../../../lib/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const denied = () => NextResponse.json({ error: 'Not authorized' }, { status: 403 });

export async function GET() {
  const s = await getSession();
  if (!s || !isAdmin(s)) return denied();
  return NextResponse.json({ ok: true, lots: await comingSoonSummary() });
}

// POST { action:'publish', lot, eta, condition?, skip?, dryRun? } — list a lot as Coming soon.
// POST { action:'condition', lot, condition, dryRun? } — regrade (and so reprice) a listed lot.
// POST { action:'arrived', lot?, skus? } — take the label off and allow ordering.
export async function POST(req) {
  const s = await getSession();
  if (!s || !isAdmin(s)) return denied();
  let body;
  try { body = await req.json(); } catch { body = {}; }
  try {
    if (body.action === 'publish') {
      const r = await publishIncoming(body);
      if (!r.dryRun) await audit(s, { action: 'coming_soon.publish', entity: 'lot', entityId: r.lot, summary: `Listed ${r.published.length} units as coming soon`, detail: { eta: body.eta, condition: body.condition || 'Refurbished' } });
      return NextResponse.json({ ok: true, ...r });
    }
    if (body.action === 'condition') {
      const r = await setIncomingCondition(body);
      if (!r.dryRun) await audit(s, { action: 'coming_soon.condition', entity: 'lot', entityId: r.lot, summary: `Set ${r.changed.length} coming-soon units to ${body.condition}` });
      return NextResponse.json({ ok: true, ...r });
    }
    if (body.action === 'arrived') {
      if (!body.lot && !Array.isArray(body.skus)) return NextResponse.json({ error: 'Which lot or units?' }, { status: 400 });
      const arrived = await markArrived({ lot: body.lot || null, skus: Array.isArray(body.skus) ? body.skus : null });
      await audit(s, { action: 'coming_soon.arrived', entity: 'lot', entityId: body.lot || (body.skus || []).join(','), summary: `Marked ${arrived} units as arrived` });
      return NextResponse.json({ ok: true, arrived });
    }
    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'That did not work.' }, { status: 400 });
  }
}
