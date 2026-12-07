// The flat sales plan. Staff see ONLY their own figures (the viewer is the
// session, never a parameter). Who is on the plan is the owner's to change.
import { NextResponse } from 'next/server';
import { getSession, isAdmin, isStaff } from '../../../../lib/auth';
import { flatCommission } from '../../../../lib/flat-commission';
import { enrolRep, removeRep, FlatPlanError } from '../../../../lib/flat-plan';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req) {
  const s = await getSession();
  if (!(s && isStaff(s))) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  try {
    const data = await flatCommission({ name: s.name, email: s.email },
      { all: isAdmin(s), month: new URL(req.url).searchParams.get('month') || '' });
    if (!data) return NextResponse.json({ error: 'Database not configured.' }, { status: 503 });
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Could not load.' }, { status: 400 });
  }
}

export async function POST(req) {
  const s = await getSession();
  if (!(s && isAdmin(s))) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  try {
    if (b.action === 'add') return NextResponse.json({ rep: await enrolRep(b, s.email) });
    if (b.action === 'remove') return NextResponse.json(await removeRep(b.name, s.email));
    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Could not save.' }, { status: e instanceof FlatPlanError ? 400 : 500 });
  }
}
