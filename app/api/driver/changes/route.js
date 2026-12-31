import { NextResponse } from 'next/server';
import { getSession } from '../../../../lib/auth';
import { hasDb } from '../../../../lib/db';
import { isDriver } from '../../../../lib/drivers';
import { changesFor } from '../../../../lib/day-changes';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// The driver app asks "anything new?" with what it last saw.
export async function POST(req) {
  const s = await getSession();
  if (!s || !hasDb() || !(await isDriver(s))) return NextResponse.json({ error: 'Not a driver account.' }, { status: 403 });
  const owner = req.headers.get('x-driver-id');
  if (owner && Number(owner) !== Number(s.userId)) {
    return NextResponse.json({ code: 'OTHER_DRIVER', error: 'This phone is now signed in as someone else.' }, { status: 409 });
  }
  try {
    const body = (await req.json().catch(() => null)) || {};
    return NextResponse.json(await changesFor(s.userId, body.state));
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Could not check.' }, { status: 500 });
  }
}
