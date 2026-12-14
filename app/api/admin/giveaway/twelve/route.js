import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../../lib/auth';
import { hasDb } from '../../../../../lib/db';
import { overview, addEntrant, addBuyer, setRule, removeEntrant, draw, resolveDraw } from '../../../../../lib/twelve-days';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Admin only, like the other giveaway screens: a draw decides who gets a prize.
async function admin() {
  const s = await getSession();
  return s && isAdmin(s) ? s : null;
}

export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return NextResponse.json({ error: 'Database not configured.' }, { status: 503 });
  return NextResponse.json(await overview());
}

export async function POST(req) {
  const s = await admin();
  if (!s) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return NextResponse.json({ error: 'Database not configured.' }, { status: 503 });
  const b = await req.json().catch(() => ({}));
  try {
    let result = {};
    if (b.action === 'add') result = await addEntrant(b.handle, s.email);
    else if (b.action === 'add_buyer') result = await addBuyer(b.name, b.date, s.email);
    else if (b.action === 'set') await setRule(b.id, b.field, b.date, s.email);
    else if (b.action === 'remove') await removeEntrant(b.id);
    else if (b.action === 'draw') result = await draw(String(b.day || ''), s.email);
    else if (b.action === 'resolve') await resolveDraw(b.id, b.outcome, s.email);
    else return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
    return NextResponse.json({ ok: true, ...result, ...(await overview()) });
  } catch (e) {
    return NextResponse.json({ error: e.message || 'Failed.' }, { status: 400 });
  }
}
