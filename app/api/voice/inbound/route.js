// Twilio's "a call came in" webhook for the AI Receptionist. No session: the
// lock is Twilio's signature over our own configured URL.
import { NextResponse } from 'next/server';
import { inboundSignatureOk, registerCall, FALLBACK_TWIML } from '../../../../lib/voice-inbound';
import { captureError } from '../../../../lib/observe';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const twiml = (xml) => new NextResponse(xml, { status: 200, headers: { 'content-type': 'text/xml; charset=utf-8' } });

export async function POST(req) {
  const params = {};
  try {
    const form = await req.formData();
    for (const [k, v] of form.entries()) params[k] = String(v);
  } catch { /* an unsigned, unreadable request fails the check below */ }
  if (!inboundSignatureOk(params, req.headers.get('x-twilio-signature'))) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }
  try {
    // Only our own smoke test calls the number from itself, which ElevenLabs
    // refuses, so it gets a dummy 555 caller.
    const from = params.From === params.To ? '+14165550100' : params.From;
    return twiml(await registerCall({ from, to: params.To }));
  } catch (e) {
    console.error('receptionist hand-off failed', e.message);
    await captureError(e, { tags: { where: 'voice/inbound' } });
    return twiml(FALLBACK_TWIML);
  }
}
