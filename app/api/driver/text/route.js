import { NextResponse } from 'next/server';
import { getSession } from '../../../../lib/auth';
import { hasDb } from '../../../../lib/db';
import { isDriver } from '../../../../lib/drivers';
import { sendDriverText } from '../../../../lib/driver-texts';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req) {
  const s = await getSession();
  if (!s || !hasDb() || !(await isDriver(s))) return NextResponse.json({ error: 'Not a driver account.' }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  try {
    const sent = await sendDriverText({ jobId: body.jobId, userId: s.userId, end: body.end === 'pickup' ? 'pickup' : 'customer', message: body.message });
    return NextResponse.json({ ok: true, ...sent });
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'The text could not be sent.' }, { status: 400 });
  }
}
