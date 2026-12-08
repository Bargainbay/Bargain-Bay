// The Voice Manager's phone call, as Twilio sees it.
//
// One URL for the whole conversation: Twilio POSTs here to start, and again after
// every thing the owner says. Each hit returns TwiML that speaks a reply and opens
// the next `<Gather>`; the loop is Twilio's, so nothing holds a socket open.
//
// **Unauthenticated by session and locked by TWO checks, neither optional.** It
// can change the catalogue and refresh stock. Twilio's signature proves the
// request came from Twilio; the token in the URL proves it is about a call we
// actually placed. Same locks, same helpers, as /api/dispatch/import-call.
import { NextResponse } from 'next/server';
import {
  managerTurn, greeting, getCall, callTokenOk, twilioSignatureOk, sayTwiml, callBaseUrl,
  markAnswered, markEnded
} from '../../../../lib/manager-call';
import { onCallStatusPH, speechForPH } from '../../../../lib/manager-next-phone';
import { notesOnGG } from '../../../../lib/manager-grow-gaps';
import { textIfCallMissed } from '../../../../lib/manager-text';
import { realtimeTwiml, realtimeEnded } from '../../../../lib/realtime';
import { hasDb } from '../../../../lib/db';
import { LISTEN_AFTER_NUDGE_SECONDS } from '../../../../lib/import-call';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const twiml = (xml) => new NextResponse(xml, { status: 200, headers: { 'content-type': 'text/xml; charset=utf-8' } });

// Listen without saying a word, for note taking.
const listen = (to, language = 'en-CA') => {
  const x = (s) => s.replace(/&/g, '&amp;');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="speech" timeout="60" speechTimeout="3" language="${language}" action="${x(to)}" method="POST"></Gather><Redirect method="POST">${x(`${to}&silent=1`)}</Redirect></Response>`;
};

export async function POST(req) {
  if (!hasDb()) return twiml(await sayTwiml('The system is offline. Nothing was changed.', { hangUp: true }));

  const url = new URL(req.url);
  const callId = url.searchParams.get('callId');
  const token = url.searchParams.get('t');
  const silent = url.searchParams.get('silent') === '1';
  if (!callId || !callTokenOk(callId, token)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });

  let params = {};
  try { for (const [k, v] of (await req.formData()).entries()) params[k] = String(v); } catch { params = {}; }

  // Signed against the URL we handed Twilio, built from our own config — not from
  // the incoming request, whose host and protocol have been through a proxy.
  const signedUrl = `${callBaseUrl()}${url.pathname}${url.search}`;
  if (!twilioSignatureOk(signedUrl, params, req.headers.get('x-twilio-signature'))) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }

  const gatherTo = `${callBaseUrl()}${url.pathname}?callId=${callId}&t=${token}`;

  // Twilio reporting that an outbound call is over.
  if (url.searchParams.get('status') === '1') {
    try { await realtimeEnded(callId, params.CallDuration); await textIfCallMissed(callId, { seconds: params.CallDuration }); }
    catch (e) { console.error('manager missed-call text failed', e?.message || e); }
    await onCallStatusPH(callId, params);
    return twiml('<?xml version="1.0" encoding="UTF-8"?><Response/>');
  }

  let who = 'Owner';
  try {
    const call = await getCall(callId);
    if (!call) return twiml(await sayTwiml('This call is no longer on record. Goodbye.', { hangUp: true }));

    // A voicemail is not a briefing: say nothing and go. The list is on the page.
    if (params.AnsweredBy && params.AnsweredBy.startsWith('machine')) {
      await markEnded(callId, 'voicemail');
      return twiml('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
    }
    await markAnswered(callId);
    // His chosen language, read each time so a change takes effect on the next thing said.
    who = call.caller || 'Owner';
    const speak = async (words, o = {}) => sayTwiml(words, { ...o, ...(await speechForPH(who)) });

    if (silent) {
      // While notes are on, quiet is just a pause in his other conversation.
      if (await notesOnGG(callId)) return twiml(listen(gatherTo, (await speechForPH(who)).language));

      // Nobody spoke for the whole listening window (15s). Say ONE short, unhurried
      // line and give them a longer one (25s) — not another question, which is what
      // read as nagging. Then leave it: a call that reprompts an empty room is worse
      // than one that hangs up, and nothing is lost: it is all on the page.
      if (url.searchParams.get('again') === '1') {
        await markEnded(callId, 'done');
        return twiml(await speak('I will let you go. Everything is on the Manager page, and you can ring me again any time. Goodbye.', { hangUp: true }));
      }
      return twiml(await speak('Take your time. I am still here.', { gatherTo: `${gatherTo}&again=1`, timeout: LISTEN_AFTER_NUDGE_SECONDS }));
    }

    if (!params.SpeechResult) {
      const hello = await greeting(callId);
      // The live voice only hears English, so a Tamil call stays turn by turn.
      const live = (await speechForPH(who)).language ? null : await realtimeTwiml(callId, { from: params.From, to: params.To, direction: 'outbound', firstMessage: hello });
      return twiml(live || await speak(hello, { gatherTo }));
    }

    const { say, done, quiet } = await managerTurn(callId, params.SpeechResult);
    if (quiet) return twiml(listen(gatherTo, (await speechForPH(who)).language));
    if (done) await markEnded(callId, 'done');
    return twiml(await speak(say, { gatherTo, hangUp: done }));
  } catch (e) {
    console.error('manager call turn failed', e?.message || e);
    return twiml(await sayTwiml('Something went wrong at my end. Say that again?', { gatherTo, ...(await speechForPH(who)) }));
  }
}
