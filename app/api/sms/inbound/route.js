// Inbound SMS — the other half of "Reply STOP to opt out".
//
// That sentence was on the end of every marketing text and nothing anywhere
// read the replies. Somebody who texted STOP stayed on the list.
//
// WHAT TWILIO DOES ON ITS OWN, and why this is still needed. Twilio intercepts
// the standard keywords (STOP, UNSUBSCRIBE, CANCEL, END, QUIT) on its own
// numbers, blocks that number at its end, and replies with a confirmation —
// so the carrier-level block happens with or without this route. What Twilio
// cannot do is put the opt-out in OUR records. Without that we have no proof of
// compliance, the person still counts as a recipient in every campaign, and a
// number blocked at Twilio silently fails every send forever with nobody
// looking. So: point the number's "A MESSAGE COMES IN" webhook here.
//
// (If Advanced Opt-Out is switched on in Twilio, the keyword webhook is
// delivered here too. Either way this route is harmless and idempotent.)
import { NextResponse, after } from 'next/server';
import crypto from 'crypto';
import { withdrawConsent, grantConsent, normPhone } from '../../../../lib/consent';
import { captureError, captureMessage } from '../../../../lib/observe';
import { callerFor } from '../../../../lib/manager-policy';
import { claimText, answerText, answerPhoto } from '../../../../lib/manager-text';
import { mediaFrom } from '../../../../lib/manager-grow-gaps';
import { staffDoneReply } from '../../../../lib/manager-chase';
import { pulseReply } from '../../../../lib/elite';
import { flowDeliveryReply } from '../../../../lib/flow-delivery';
import { ownerCommand } from '../../../../lib/flow-sales-voice';
import { relayClientReply } from '../../../../lib/driver-texts';
import { staffReply } from '../../../../lib/staff-replies';
import { ownerAnswer, callerPhoto } from '../../../../lib/rx-solve';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

// Same verification as /api/sarah/whatsapp: HMAC-SHA1 over the exact URL plus
// every POST parameter sorted by name, keyed by the auth token. Without it
// anybody who knows the URL can opt out any number they like — or, worse,
// opt one back IN.
function twilioValid(url, params, signature) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token || !signature) return false;
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const expected = crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf-8')).digest('base64');
  try { return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected)); }
  catch { return false; }
}

function webhookUrl(req) {
  if (process.env.TWILIO_SMS_WEBHOOK_URL) return process.env.TWILIO_SMS_WEBHOOK_URL;
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  const proto = req.headers.get('x-forwarded-proto') || 'https';
  return `${proto}://${host}/api/sms/inbound`;
}

// What the carrier itself treats as an opt-out: the keyword and nothing else.
const BARE_STOP = /^(stop|stopall|unsubscribe|cancel|end|quit|optout|opt-out|remove)[.!]?$/i;

// The carrier-standard keywords. Matched on the WHOLE message after trimming:
// "stop" opts out, "please stop sending me these" also should, but "one-stop
// shop" in a reply to a sales text must not.
const STOP_WORDS = /^(stop|stopall|unsubscribe|cancel|end|quit|optout|opt-out|remove)\b/i;
const START_WORDS = /^(start|unstop|yes|subscribe|optin|opt-in)\b/i;
const HELP_WORDS = /^(help|info)\b/i;

const twiml = (message) =>
  new NextResponse(
    `<?xml version="1.0" encoding="UTF-8"?><Response>${
      message ? `<Message>${message.replace(/[<>&]/g, '')}</Message>` : ''
    }</Response>`,
    { status: 200, headers: { 'Content-Type': 'text/xml' } }
  );

export async function POST(req) {
  const params = {};
  try {
    const form = await req.formData();
    for (const [k, v] of form.entries()) params[k] = typeof v === 'string' ? v : '';
  } catch {
    return new NextResponse('bad request', { status: 400 });
  }

  if (!twilioValid(webhookUrl(req), params, req.headers.get('x-twilio-signature'))) {
    return new NextResponse('forbidden', { status: 403 });
  }

  const from = normPhone(params.From);
  const body = String(params.Body || '').trim();
  if (!from) return twiml('');

  // WHICH of our numbers they texted, because the two mean different things.
  // A STOP to the marketing number costs somebody adverts. A STOP to the
  // OPERATIONS number is a driver carrier-blocking the number their sign-in
  // code arrives on, and they will not find out until they cannot sign in.
  // Both numbers should point their "A MESSAGE COMES IN" webhook here.
  const to = normPhone(params.To);
  const opsNumber = normPhone(process.env.TWILIO_FROM);
  const mktNumber = normPhone(process.env.TWILIO_MARKETING_FROM);
  const which = to && opsNumber && to === opsNumber ? 'operations'
    : to && mktNumber && to === mktNumber ? 'marketing'
      : 'unknown';

  // The owner (or Ravi) texting the operations number is talking to the Manager;
  // "cancel that stop" is an instruction, not an opt-out. A bare STOP still is.
  const media = mediaFrom(params);
  // The receptionist asked a question during a call: this text is the answer.
  if (which === 'operations' && !media.length) {
    const answered = await ownerAnswer(from, body).catch(() => null);
    if (answered) return twiml(answered);
  }
  if (which === 'operations' && callerFor(from)) {
    const rule = await ownerCommand(body).catch(() => null);
    if (rule) return twiml(rule.say);
  }
  if (which === 'operations' && callerFor(from) && (body || media.length) && !BARE_STOP.test(body)) {
    try {
      if (await claimText(params.MessageSid)) after(() => (media.length ? answerPhoto({ from, body, media }) : answerText({ from, body })));
    } catch (e) {
      await captureError(e, { tags: { where: 'sms-manager' }, fingerprint: 'sms-manager:failed' });
      return new NextResponse('error', { status: 500 });
    }
    return twiml('');
  }

  try {
    if (which === 'operations') {
      const closed = await staffDoneReply(from, body).catch(() => null);
      if (closed) return twiml(closed);
      // Anything else from our own people is kept and passed to the owner.
      const heard = await staffReply(from, body, { media, sid: params.MessageSid }).catch((e) => {
        captureError(e, { tags: { where: 'sms-staff-reply' }, fingerprint: 'sms-staff-reply:failed' });
        return null;
      });
      if (heard !== null) return twiml(heard);
      // A photo from somebody the receptionist asked for one.
      if (media.length) {
        const kept = await callerPhoto(from, media).catch((e) => {
          captureError(e, { tags: { where: 'sms-caller-photo' }, fingerprint: 'sms-caller-photo:failed' });
          return null;
        });
        if (kept) return twiml(kept);
      }
      // A client answering a driver's own text: the driver hears it too.
      if (!BARE_STOP.test(body)) {
        await relayClientReply(from, body, { media }).catch((e) => captureError(e, { tags: { where: 'sms-driver-relay' }, fingerprint: 'sms-driver-relay:failed' }));
      }
      // A client answering a delivery text: confirm, change, or where is it.
      const flowed = await flowDeliveryReply(from, body, { media }).catch(() => null);
      if (flowed !== null) return twiml(flowed);
      // A number from 1 to 5 from somebody we asked about their delivery.
      const rated = await pulseReply(from, body).catch(() => null);
      if (rated) return twiml(rated);
    }

    if (STOP_WORDS.test(body)) {
      await withdrawConsent({
        channel: 'sms', phone: from, source: 'sms_stop',
        evidence: `Texted "${body.slice(0, 120)}" to the ${which} number${to ? ` (${to})` : ''}`
      });

      // Twilio has now blocked this pair at carrier level. On the operations
      // number that is somebody who can no longer receive a driver sign-in
      // code, a shift nudge or (once it ships) a delivery notification — none
      // of which they meant to switch off, and none of which will fail loudly.
      if (which === 'operations') {
        await captureMessage('STOP received on the OPERATIONS number — that person can no longer be texted a sign-in code', {
          tags: { where: 'sms-inbound' },
          extra: { from, to },
          fingerprint: `sms-stop-ops:${from}`
        }).catch(() => {});
      }
      // Twilio sends its own confirmation for the keywords it intercepts;
      // replying again would double-text somebody who just asked us to stop.
      return twiml('');
    }

    if (START_WORDS.test(body)) {
      // An opt-in by text is express consent, and the text itself is the
      // evidence — but only ever as a reply to a STOP. Nobody is added to a
      // marketing list because they texted "yes" to a delivery question, so
      // this is recorded and the campaign filter still requires it to be the
      // latest word on the matter.
      await grantConsent({
        channel: 'sms', phone: from, source: 'reply',
        evidence: `Texted: ${body.slice(0, 200)}`
      });
      return twiml('');
    }

    if (HELP_WORDS.test(body)) {
      return twiml('Bargain Bay — liquidation appliances, Pickering ON. Reply STOP to opt out. sales@bargainbay.ca');
    }
  } catch (e) {
    // An opt-out we failed to record is the whole defect this change exists to
    // fix, so it is reported rather than swallowed. Twilio retries on a 5xx,
    // which is what we want here.
    await captureError(e, { tags: { where: 'sms-inbound' }, fingerprint: 'sms-inbound:write-failed' });
    return new NextResponse('error', { status: 500 });
  }

  // Anything else is a human replying to a text. Nothing here answers those —
  // they land in the Twilio console, and pretending to reply would be worse
  // than silence.
  return twiml('');
}
