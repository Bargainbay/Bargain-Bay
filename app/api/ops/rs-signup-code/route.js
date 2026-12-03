// Texts a sign-up verification code for rssolutions.ca, which has no Twilio of
// its own. Same shared secret as the other machine doors (META_LEADS_KEY).
//
// The caller sends a phone number and six digits and NOTHING ELSE: the words are
// fixed here, so holding the key never lets anybody send arbitrary texts. It goes
// from the OPERATIONS number — this is a transactional code, not marketing.
import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { sendSms } from '../../../../lib/sms';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const hits = new Map();
function limited(id, limit, windowMs) {
  const now = Date.now();
  const h = hits.get(id);
  if (!h || now - h.t > windowMs) { hits.set(id, { n: 1, t: now }); return false; }
  h.n += 1;
  return h.n > limit;
}

function allowed(req) {
  const want = process.env.META_LEADS_KEY || '';
  const got = req.headers.get('x-meta-leads-key') || '';
  return want.length >= 16 && got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

export async function POST(req) {
  if (!allowed(req)) return NextResponse.json({ ok: false }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const phone = String(body.phone || '');
  const code = String(body.code || '');
  if (!/^\+1[2-9]\d{9}$/.test(phone) || !/^\d{6}$/.test(code)) {
    return NextResponse.json({ ok: false, reason: 'bad_request' }, { status: 400 });
  }
  if (limited(`p:${phone}`, 4, 60 * 60 * 1000) || limited('all', 80, 60 * 60 * 1000)) {
    return NextResponse.json({ ok: false, reason: 'rate_limited' }, { status: 429 });
  }
  const sent = await sendSms({ to: phone, body: `RS Solutions: your sign-up code is ${code}. It works for 10 minutes. If you did not ask for it, ignore this text.` });
  if (sent.ok) return NextResponse.json({ ok: true });
  // 400 from Twilio = this number cannot receive it. Anything else is our fault,
  // and rssolutions.ca then accepts the sign-up rather than losing a real person.
  const undeliverable = sent.status === 400;
  return NextResponse.json({ ok: false, reason: undeliverable ? 'undeliverable' : 'unavailable' }, { status: undeliverable ? 422 : 503 });
}
