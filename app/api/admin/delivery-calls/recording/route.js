// Plays one recording. The audio stays with Twilio or RingCentral; this fetches it with our key.
import { NextResponse } from 'next/server';
import { dispatchAccess } from '../../../../../lib/dispatch-access';
import { recordingAudio } from '../../../../../lib/delivery-calls';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req) {
  const a = await dispatchAccess();
  if (!a.full) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const res = await recordingAudio(new URL(req.url).searchParams.get('id'));
  if (!res || !res.ok) return NextResponse.json({ error: 'No recording.' }, { status: 404 });
  return new NextResponse(await res.arrayBuffer(), {
    status: 200, headers: { 'content-type': res.headers?.get('content-type') || 'audio/mpeg', 'cache-control': 'private, no-store' }
  });
}
