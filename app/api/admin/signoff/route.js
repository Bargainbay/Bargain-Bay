import { NextResponse } from 'next/server';
import { getSession, isStaff } from '../../../../lib/auth';
import { recordSignoff } from '../../../../lib/signoff';
import { audit } from '../../../../lib/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req) {
  const session = await getSession();
  if (!session || !isStaff(session)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  try {
    const row = await recordSignoff(body, session);
    await audit(session, { action: 'invoice.signed', entity: 'invoice', entityId: body.number, summary: `Signed by ${String(body.name).trim()}` });
    return NextResponse.json({ ok: true, signedAt: row.signed_at });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 400 });
  }
}
