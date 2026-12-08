import { NextResponse } from 'next/server';
import { getSession } from '../../../../lib/auth';
import { hasDb } from '../../../../lib/db';
import { isDriver } from '../../../../lib/drivers';
import { startDriverCall } from '../../../../lib/delivery-calls';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req) {
  const s = await getSession();
  if (!s || !hasDb() || !(await isDriver(s))) return NextResponse.json({ error: 'Not a driver account.' }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  try {
    await startDriverCall({ jobId: body.jobId, userId: s.userId, end: body.end === 'pickup' ? 'pickup' : 'customer' });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'The call could not be started.' }, { status: 400 });
  }
}
