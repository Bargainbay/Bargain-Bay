// Twilio's side of a delivery call. No session: every request must carry
// Twilio's signature, and every step but the incoming call also carries a token
// only this app can mint. Neither check may be skipped.
import { NextResponse } from 'next/server';
import { twilioSignatureOk, callBaseUrl } from '../../../../lib/import-call';
import {
  callTokenOk, connectTwiml, dialTwiml, noticeTwiml, inboundTwiml, screenTwiml, afterTwiml,
  saveRecording, ensureCallSchema
} from '../../../../lib/delivery-calls';
import { hasDb } from '../../../../lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const xml = (body) => new NextResponse(body, { status: 200, headers: { 'content-type': 'text/xml; charset=utf-8' } });
const no = () => NextResponse.json({ error: 'Not authorized' }, { status: 403 });

export async function POST(req, { params }) {
  const { step } = await params;
  const url = new URL(req.url);
  const id = url.searchParams.get('id');
  const form = {};
  try { for (const [k, v] of (await req.formData()).entries()) form[k] = String(v); } catch { /* no body */ }

  // Signed against the address we gave Twilio, not the one the proxy hands us.
  if (!twilioSignatureOk(`${callBaseUrl()}${url.pathname}${url.search}`, form, req.headers.get('x-twilio-signature'))) return no();
  if (step !== 'inbound' && !(id && callTokenOk(id, url.searchParams.get('t')))) return no();
  if (!hasDb()) return xml('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
  await ensureCallSchema();

  switch (step) {
    case 'inbound': return xml(await inboundTwiml(form.From, form.CallSid));
    case 'connect': return xml(await connectTwiml(id));
    case 'dial': return xml(await dialTwiml(id, form.Digits));
    case 'notice': return xml(noticeTwiml());
    case 'screen': return xml(screenTwiml(id, form.Digits ?? null));
    case 'after': return xml(await afterTwiml(id, form.DialCallStatus));
    case 'recording':
      await saveRecording(id, form);
      return new NextResponse(null, { status: 204 });
    default: return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
}
