// The Monthly P&L's figures, and saying which month a paid bill belongs to.
// Admin only: everything here is built from costs and wages.
import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { audit } from '../../../../lib/audit';
import { monthlyPnl, setLineMonth } from '../../../../lib/monthly-pnl';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function who() {
  const s = await getSession();
  return s && isAdmin(s) ? s : null;
}

export async function GET(req) {
  if (!(await who())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  try {
    const data = await monthlyPnl(new URL(req.url).searchParams.get('month'));
    if (!data) return NextResponse.json({ error: 'Database not configured.' }, { status: 503 });
    return NextResponse.json(data);
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Could not load.' }, { status: 400 });
  }
}

export async function POST(req) {
  const session = await who();
  if (!session) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  let b; try { b = await req.json(); } catch { b = {}; }
  try {
    const r = await setLineMonth(b.id, b.forMonth || null, session.email || null);
    await audit(session, { action: 'expense.for_month', entity: 'expense', entityId: String(r.id), summary: `${r.category || 'Expense'} $${r.paid.toFixed(2)} paid ${r.paidMonth} counts in ${r.forMonth}` });
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Could not save.' }, { status: 400 });
  }
}
