import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../../lib/auth';
import { hasDb } from '../../../../../lib/db';
import { setSetting } from '../../../../../lib/settings';
import { audit } from '../../../../../lib/audit';

export const dynamic = 'force-dynamic';

// Load Vesta's wholesale price list. Admin only: it is what we pay, and it lives in the database, never in the repo.
export async function POST(req) {
  const session = await getSession();
  if (!session || !isAdmin(session)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return NextResponse.json({ error: 'Database not configured' }, { status: 503 });
  let b; try { b = await req.json(); } catch { b = {}; }
  const models = Object.fromEntries(Object.entries(b.models || {})
    .filter(([m, c]) => /^V[A-Z]{2}-[A-Z0-9]+-[0-9A-Z]+$/.test(m) && Number(c) > 0)
    .map(([m, c]) => [m, Number(c)]));
  const count = Object.keys(models).length;
  if (!count) return NextResponse.json({ error: 'No usable prices in that list.' }, { status: 400 });
  await setSetting('vesta_costs', { listDated: String(b.listDated || '').slice(0, 10), models });
  await audit(session, { action: 'vesta.costs', entity: 'settings', entityId: 'vesta_costs', summary: `Loaded ${count} Vesta wholesale prices` });
  return NextResponse.json({ ok: true, count });
}
