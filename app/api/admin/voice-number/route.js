// Admin only: see, or set, where calls to the receptionist TEST number go.
// The number is fixed by configuration, never taken from the request. Only its
// voice webhook changes, and not if something else already answers it.
import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { testNumberStatus, pointTestNumber, placeTestCall } from '../../../../lib/voice-inbound';
import { audit } from '../../../../lib/audit';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function admin() {
  const s = await getSession();
  return s && isAdmin(s) ? s : null;
}

export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  try {
    return NextResponse.json(await testNumberStatus());
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 502 });
  }
}

export async function POST(req) {
  const s = await admin();
  if (!s) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  try {
    if (new URL(req.url).searchParams.get('action') === 'testcall') {
      return NextResponse.json(await placeTestCall());
    }
    const r = await pointTestNumber();
    if (r.ok) {
      await audit(s, { action: 'voice.number', entity: 'phone_number', entityId: r.after.number, summary: `Calls to ${r.after.number} now go to the AI Receptionist`, detail: { before: r.before, after: r.after } });
    }
    return NextResponse.json(r, { status: r.ok ? 200 : 409 });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 502 });
  }
}
