// The team's own recorded calls, for teaching the phone receptionist how this shop answers.
// Read one page or one recording at a time; nothing is stored.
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
  if (!res.ok) return { ok: false, status: res.status };
  const audio = Buffer.from(await res.arrayBuffer());
  return { ok: true, text: await transcribeAudio(audio, res.headers.get('content-type') || 'audio/mpeg') };
}
