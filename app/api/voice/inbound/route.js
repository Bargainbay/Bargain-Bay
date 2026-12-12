// Twilio's "a call came in" webhook for the AI Receptionist. No session: the
// lock is Twilio's signature over our own configured URL.
import { NextResponse } from 'next/server';
import { inboundSignatureOk, registerCall, ringBackup, answerPlan, HANGUP, FALLBACK_TWIML } from '../../../../lib/voice-inbound';
import { getReceptionistConfig, logEvent } from '../../../../lib/receptionist-log';
import { postToTeam } from '../../../../lib/receptionist';
import { noticeLine } from '../../../../lib/rx-ops';
import { callerContext } from '../../../../lib/receptionist-extra';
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
  const search = new URL(req.url).search;
  if (!inboundSignatureOk(params, req.headers.get('x-twilio-signature'), search)) {
    return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  }
  const afterPerson = search.includes('leg=after');
  if (afterPerson && params.DialCallStatus === 'completed') return twiml(HANGUP);

  // Only our own smoke test calls the number from itself, which ElevenLabs
  // refuses, so it gets a dummy 555 caller.
  const own = params.From === params.To;
  const from = own ? '+14165550100' : params.From;
  const config = await getReceptionistConfig();
  if (!afterPerson) {
    if (!own) await logEvent('call', { phone: from, detail: params.CallSid });
    if (!own && answerPlan(config, { from }) === 'person') return twiml(ringBackup(config.backupNumber, params.To));
  }
  try {
    const variables = await callerContext(own ? '' : from);
    const today = await noticeLine().catch(() => '');
    if (today) variables.caller_context = `${variables.caller_context} Today at the shop: ${today}`;
    return twiml(await registerCall({ from, to: params.To, variables }));
  } catch (e) {
    console.error('receptionist hand-off failed', e.message);
    await captureError(e, { tags: { where: 'voice/inbound' } });
    // The AI is down: ring the team if a number is set and we have not just tried
    // them. A call from our own number is one that bounced back: never ring again.
    if (!config.backupNumber || afterPerson || own || from === config.backupNumber) return twiml(FALLBACK_TWIML);
    await postToTeam({ kind: 'sales', handoff: true, title: 'AI receptionist is down: call sent to the team', lines: [`Caller: ${from}`] }).catch(() => {});
    return twiml(ringBackup(config.backupNumber, params.To));
  }
}
