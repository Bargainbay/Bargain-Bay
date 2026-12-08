// The Manager's brain, in the shape ElevenLabs' realtime voice expects (OpenAI chat
// completions, streamed). Locked twice: the bearer key we gave ElevenLabs, and the token for
// the one call it is about. It runs the same managerTurn a turn-by-turn call does.
import { NextResponse } from 'next/server';
import { llmKeyOk, realtimeTurn, FILLERS } from '../../../../../../../lib/realtime';
import { callTokenOk, markEnded } from '../../../../../../../lib/manager-call';
import { hasDb } from '../../../../../../../lib/db';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req) {
  if (!llmKeyOk(req.headers.get('authorization'))) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  let body = {};
  try { body = await req.json(); } catch { /* empty */ }
  const extra = body.elevenlabs_extra_body || {};
  const callId = Number(extra.call_id);
  if (!hasDb() || !callId || !callTokenOk(callId, extra.token)) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const canHangUp = (body.tools || []).some((t) => t.function?.name === 'end_call');

  const enc = new TextEncoder();
  const id = `chatcmpl-${callId}-${Date.now()}`;
  const stream = new ReadableStream({
    async start(out) {
      const send = (delta, finish = null) => out.enqueue(enc.encode(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'manager', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`));
      send({ role: 'assistant', content: '' });
      // The answer is spoken as it is written. The voice service drops the line when
      // no words reach it for a few seconds (2026-12-08: it hung up on him), so real
      // words go out early, and again whenever the work goes quiet. The first pause
      // is silent and comes before ElevenLabs asks again.
      let spoke = false;
      let fill = null;
      const say = (t) => { try { send({ content: t }); } catch { /* he hung up or cut in; the work still finishes */ } };
      const pause = setTimeout(() => say('... '), 1200);
      const hold = (ms, n) => {
        clearTimeout(fill);
        fill = setTimeout(() => {
          say(n ? 'Still on it. ' : FILLERS[Math.floor(Math.random() * 4)]);
          hold(6000, n + 1);
        }, ms);
      };
      hold(2000, 0);
      const quiet = () => { clearTimeout(pause); clearTimeout(fill); };
      const onText = (t) => {
        spoke = true;
        clearTimeout(pause);
        say(t);
        hold(6000, 1);
      };
      let r;
      try { r = await realtimeTurn(callId, body.messages, { onText }); }
      catch (e) { console.error('realtime turn failed', e?.message || e); r = { say: 'Something went wrong at my end. Nothing was changed.' }; }
      quiet();
      // Never an empty answer: ElevenLabs treats that as a failure and drops the call.
      if (!spoke && (r.say || !r.done)) send({ content: r.say || '... ' });
      if (r.done) await markEnded(callId, r.status || 'done').catch(() => {});
      if (r.done && canHangUp) {
        send({ tool_calls: [{ index: 0, id: `call_${callId}`, type: 'function', function: { name: 'end_call', arguments: JSON.stringify({ reason: 'finished' }) } }] });
        send({}, 'tool_calls');
      } else send({}, 'stop');
      out.enqueue(enc.encode('data: [DONE]\n\n'));
      out.close();
    }
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } });
}
