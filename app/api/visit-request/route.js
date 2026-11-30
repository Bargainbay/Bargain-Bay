// Public: "book a time to come in". See lib/visit-requests.js.
import { NextResponse } from 'next/server';
import { requestVisit } from '../../../lib/visit-requests';
import { clientIp } from '../../../lib/antifraud';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const r = await requestVisit({ body, ip: clientIp(req) });
  return NextResponse.json(r.ok ? { ok: true, when: r.when } : { error: r.error }, { status: r.ok ? 200 : 400 });
}
