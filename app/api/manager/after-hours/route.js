// Customers ringing after hours: take a message and tell the office.
//
// OFF AND UNCONNECTED. No Twilio number points here and it is off until the owner
// turns it on. NEVER point the Manager's own number at this: that line is
// /api/manager/inbound. It is a fixed script with no model, no tools and no
// account data, so any caller is safe to answer.
import { NextResponse } from 'next/server';
import { twilioSignatureOk, callBaseUrl } from '../../../../lib/import-call';
import { afterHoursTwiml } from '../../../../lib/manager-grow-gaps';
import { hasDb } from '../../../../lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const twiml = (xml) => new NextResponse(xml, { status: 200, headers: { 'content-type': 'text/xml; charset=utf-8' } });

export async function POST(req) {
  const url = new URL(req.url);
  let params = {};
  try { for (const [k, v] of (await req.formData()).entries()) params[k] = String(v); } catch { params = {}; }
  const signedUrl = `${callBaseUrl()}${url.pathname}${url.search}`;
  if (!twilioSignatureOk(signedUrl, params, req.headers.get('x-twilio-signature'))) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }
  const sorry = '<?xml version="1.0" encoding="UTF-8"?><Response><Say>Sorry, we cannot take your call right now. Please call again later.</Say><Hangup/></Response>';
  if (!hasDb()) return twiml(sorry);
  try {
    return twiml(await afterHoursTwiml({ params, step: url.searchParams.get('step') || '', base: callBaseUrl() }));
  } catch (e) {
    console.error('after-hours call failed', e?.message || e);
    return twiml(sorry);
  }
}
