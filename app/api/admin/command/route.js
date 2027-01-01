// Save the work board's monthly target, goals and to-dos. ADMIN only.
import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { setTarget, setPlan } from '../../../../lib/work-board';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req) {
  const s = await getSession();
  if (!(s && isAdmin(s))) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  let body;
  try { body = await req.json(); } catch { body = {}; }
  try {
    if (body.plan) return NextResponse.json({ ok: true, plan: await setPlan(body.plan) });
    return NextResponse.json({ ok: true, month: await setTarget(body.month) });
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Could not save.' }, { status: 400 });
  }
}
