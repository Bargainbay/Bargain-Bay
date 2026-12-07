import { NextResponse } from 'next/server';
import { audit } from '../../../../lib/audit';
import { getSession, isAdmin } from '../../../../lib/auth';
import { hasDb } from '../../../../lib/db';
import { previewHstBackout, applyHstBackout } from '../../../../lib/hst-backout';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

async function admin() {
  const s = await getSession();
  return s && isAdmin(s) ? s : null;
}

// Read-only: what the back-out would do to every invoice, and which it would skip.
export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  try { return NextResponse.json(await previewHstBackout()); }
  catch (e) { return NextResponse.json({ error: e?.message || 'Preview failed' }, { status: 500 }); }
}

// Applies it. The caller must send the number of invoices they were shown, so a stale screen cannot apply a
// different set than the one it displayed.
export async function POST(req) {
  const session = await admin();
  if (!session) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  let body; try { body = await req.json(); } catch { body = {}; }
  try {
    const prev = await previewHstBackout();
    if (Number(body.expect) !== prev.summary.invoices) {
      return NextResponse.json({ error: `You confirmed ${body.expect} invoices but ${prev.summary.invoices} would change. Reload and check.` }, { status: 409 });
    }
    const r = await applyHstBackout({ by: session.email });
    await audit(session, { action: 'hst.backout', entity: 'invoice', entityId: 'INV-1001..1145', summary: `HST backed out of ${r.done} invoices, ${r.hstAdded} HST now stated`, detail: r });
    return NextResponse.json({ ok: true, ...r });
  } catch (e) { return NextResponse.json({ error: e?.message || 'Apply failed' }, { status: 500 }); }
}
