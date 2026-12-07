// The finance team's door (lib/finance-team.js). Admin only. GET reads the
// figures; POST files the team's report for Jarvis. Neither touches the books.
import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { financePack, saveFinanceBrief, financeBrief } from '../../../../lib/finance-team';
import { audit } from '../../../../lib/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 120;

async function admin() { const s = await getSession(); return s && isAdmin(s) ? s : null; }
const denied = () => NextResponse.json({ error: 'Not authorized' }, { status: 403 });

export async function GET(req) {
  if (!(await admin())) return denied();
  try {
    if (new URL(req.url).searchParams.get('brief')) return NextResponse.json({ brief: await financeBrief() });
    return NextResponse.json(await financePack());
  } catch (e) { return NextResponse.json({ error: e?.message || 'Could not read the figures.' }, { status: 500 }); }
}

export async function POST(req) {
  const s = await admin();
  if (!s) return denied();
  let b = {};
  try { b = await req.json(); } catch { /* empty */ }
  try {
    const r = await saveFinanceBrief(b);
    if (r.error) return NextResponse.json(r, { status: 400 });
    await audit(s, { action: 'finance_team.brief', entity: 'manager', summary: 'Finance team report filed for Jarvis' });
    return NextResponse.json(r);
  } catch (e) { return NextResponse.json({ error: e?.message || 'Failed.' }, { status: 500 }); }
}
