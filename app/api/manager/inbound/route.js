// The Manager answering the phone: the owner (or Ravi) ringing in at any time.
//
// Point a Twilio number's "A call comes in" webhook (HTTP POST) at
//   https://dispatch.rssolutions.ca/api/manager/inbound            (General Manager)
//   https://dispatch.rssolutions.ca/api/manager/inbound?dept=delivery   (Delivery Manager)
//   https://dispatch.rssolutions.ca/api/manager/inbound?dept=sales      (Sales Manager)
// The host matters: the signature is checked against callBaseUrl() (the RS
// dispatch host), so a webhook set to any other host is refused with a 403.
// One number is enough — the caller can say "put me through to delivery" and the
// Manager changes hats. Separate numbers per department are optional.
//
// TWO LOCKS, neither optional (same as the outbound call route):
//   1. Twilio's signature proves the request really came from Twilio;
//   2. the caller ID must be on the allow-list in lib/manager-policy.js (the owner
//      and Ravi). Anybody else hears "private line" and is hung up on — before a
//      database row is written or a word of business is said.
// Caller ID can in theory be spoofed by someone who can place calls AS the owner's
// number; that is why every money action still needs a read-back and a yes on a
// later turn, and why refunds, discounts and voids exist only on his instruction.
import { NextResponse } from 'next/server';
import { startInboundCall, greeting, callToken, twilioSignatureOk, sayTwiml, callBaseUrl } from '../../../../lib/manager-call';
import { hasDb } from '../../../../lib/db';
import { callerFor } from '../../../../lib/manager-policy';
import { realtimeTwiml, realtimeEnded } from '../../../../lib/realtime';
import { noteSelfCallTR } from '../../../../lib/manager-more-trust';
import { callIdForSidPH, onCallStatusPH, speechForPH } from '../../../../lib/manager-next-phone';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const twiml = (xml) => new NextResponse(xml, { status: 200, headers: { 'content-type': 'text/xml; charset=utf-8' } });

export async function POST(req) {
  const url = new URL(req.url);
  let params = {};
  try { for (const [k, v] of (await req.formData()).entries()) params[k] = String(v); } catch { params = {}; }

  const signedUrl = `${callBaseUrl()}${url.pathname}${url.search}`;
  if (!twilioSignatureOk(signedUrl, params, req.headers.get('x-twilio-signature'))) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }
  if (!hasDb()) return twiml(await sayTwiml('The system is offline. Please try again shortly.', { hangUp: true }));

  // Twilio saying a call he made to us is over ("Call status changes" on the number).
  if (url.searchParams.get('status') === '1') {
    try {
      const id = await callIdForSidPH(params.CallSid);
      if (id) { await realtimeEnded(id, params.CallDuration); await onCallStatusPH(id, params); }
    } catch (e) { console.error('manager inbound status failed', e?.message || e); }
    return twiml('<?xml version="1.0" encoding="UTF-8"?><Response/>');
  }

  try {
    await noteSelfCallTR(params.From);
    const dept = url.searchParams.get('dept') || 'gm';
    const call = await startInboundCall({ from: params.From, callSid: params.CallSid, dept });
    if (!call) return twiml(await sayTwiml('This is a private line. Goodbye.', { hangUp: true }));
    const gatherTo = `${callBaseUrl()}/api/manager/call?callId=${call.id}&t=${callToken(call.id)}`;
    const hello = await greeting(call.id);
    // The live voice only hears English, so a Tamil call stays turn by turn.
    const speech = await speechForPH(callerFor(params.From)?.name || 'Owner');
    const live = speech.language ? null : await realtimeTwiml(call.id, { from: params.From, to: params.To, direction: 'inbound', firstMessage: hello });
    return twiml(live || await sayTwiml(hello, { gatherTo, ...speech }));
  } catch (e) {
    console.error('manager inbound failed', e?.message || e);
    return twiml(await sayTwiml('Something went wrong at my end. Please try again.', { hangUp: true }));
  }
}
