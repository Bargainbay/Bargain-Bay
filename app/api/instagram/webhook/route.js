// Meta posts every Instagram DM here. GET is the one-time handshake; POST is
// refused unless signed with our app secret, stored at once, answered after.
import { NextResponse, after } from 'next/server';
import { hasDb } from '../../../../lib/db';
import { signatureValid, parseEvents, ingest, respond } from '../../../../lib/instagram';
import { captureError } from '../../../../lib/observe';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(req) {
  const q = new URL(req.url).searchParams;
  // The handshake only echoes a challenge; what protects POST is the signature.
  const want = process.env.IG_VERIFY_TOKEN || 'bargainbay-instagram';
  if (q.get('hub.mode') === 'subscribe' && q.get('hub.verify_token') === want) {
    return new NextResponse(q.get('hub.challenge') || '', { status: 200 });
  }
  return new NextResponse('forbidden', { status: 403 });
}

export async function POST(req) {
  const raw = await req.text();
  if (!signatureValid(raw, req.headers.get('x-hub-signature-256'))) return new NextResponse('forbidden', { status: 403 });
  if (!hasDb()) return new NextResponse('unavailable', { status: 503 });
  let payload;
  try { payload = JSON.parse(raw); } catch { return new NextResponse('bad request', { status: 400 }); }
  try {
    const threads = await ingest(parseEvents(payload));
    if (threads.length) {
      after(async () => {
        for (const id of threads) await respond(id).catch((e) => captureError(e, { tags: { where: 'instagram-respond' } }));
      });
    }
  } catch (e) {
    await captureError(e, { tags: { where: 'instagram-webhook' } });
    return new NextResponse('error', { status: 500 });   // Meta retries; ingest is idempotent
  }
  return NextResponse.json({ ok: true });
}
