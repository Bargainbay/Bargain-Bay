// The team's own recorded calls, for teaching the phone receptionist how this shop answers.
// Read one page or one recording at a time; nothing is stored, and the notes carry no names or numbers.
import { callLogPage, recordingContent } from './ringcentral';
import { transcribeAudio } from './voice';

export async function studyPage({ from, to, page = 1 }) {
  const data = await callLogPage({ from, to, page });
  return {
    more: !!data.navigation?.nextPage,
    calls: (data.records || []).filter((c) => c.recording?.id).map((c) => ({
      id: c.recording.id, at: c.startTime, secs: Number(c.duration) || 0, direction: c.direction,
      // The number is only for telling repeat callers apart.
      party: String((c.direction === 'Inbound' ? c.from : c.to)?.phoneNumber || '').slice(-4),
      who: (c.direction === 'Inbound' ? c.to : c.from)?.name || ''
    }))
  };
}

export async function studyTranscript(recordingId) {
  const res = await recordingContent(String(recordingId).replace(/[^\w-]/g, ''));
  if (!res.ok) return { ok: false, status: res.status, wait: Number(res.headers.get('retry-after')) || 60, limit: res.headers.get('x-rate-limit-limit'), window: res.headers.get('x-rate-limit-window') };
  const audio = Buffer.from(await res.arrayBuffer());
  const text = await transcribeAudio(audio, res.headers.get('content-type') || 'audio/mpeg');
  if (!text) return { ok: false, status: 'transcription failed', wait: 30 };
  if (text.length < 80) return { ok: true, note: null };
  return { ok: true, note: await ask('claude-haiku-5-5', 700, NOTE, text.slice(0, 24000)) };
}

const PRIVATE = 'Never include any name, phone number, email, street address, order or invoice number, or anything else that identifies a person.';
const NOTE = `This is a transcription of a phone call at an appliance store (speakers are not labelled). Reply in under 120 words of plain text:
kind: sales | delivery | warranty | service | payment | supplier | internal | personal | other
asked: what the caller wanted, in general terms
answered: what our staff said that settles it, especially store policy, prices, delivery fees, areas, warranty, returns, payment, holds, trade-ins, financing, used appliances
style: one phrase of theirs that worked well, if any
If the call is personal, voicemail or has nothing to learn, reply only: skip
${PRIVATE}`;

async function ask(model, maxTokens, system, content) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `the model answered ${res.status}`);
  return (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
}

// Many call notes boiled down to what the phone receptionist should know.
export async function studyDigest(notes) {
  return ask('claude-sonnet-5-6', 8000, `These are notes on real phone calls our own staff answered at an appliance store. Write what a new phone receptionist must learn from them. Sections: 1. Most common questions, with a rough count. 2. The answers staff give (policies, fees, areas, warranty, payment, holds, financing, trade-ins, used appliances), each with how many calls support it; where staff answers disagree, list both. 3. Phrases and habits that win the caller. 4. Questions staff could not answer or handled badly. Be concrete and short. State nothing the notes do not show. ${PRIVATE}`, notes.map((n, i) => `#${i + 1}\n${n}`).join('\n\n'));
}
