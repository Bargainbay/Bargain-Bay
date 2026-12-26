// One report per call the AI answered, a minute or two after it ends: a text to
// the owner and an email with the recording. Read from ElevenLabs'
// record of the call, so it never depends on the model remembering to file one.
import { hasDb } from './db';
import { sendSms } from './sms';
import { sendEmail, esc } from './email';
import { SERVICE_EMAIL, formatPhone } from './constants';
import { clean, approvalNumbers } from './receptionist';
import { claim, getReceptionistConfig } from './receptionist-log';
import { RECEPTIONIST_AGENT_ID } from './voice-inbound';

const API = 'https://api.elevenlabs.io/v1/convai/conversations';
const LOOK_BACK_MS = 3 * 3600000;

async function eleven(path) {
  const res = await fetch(`${API}${path}`, { headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY || '' }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}`);
  return res.json();
}

/** The call's mp3 as an email attachment, or null if there is none to be had. */
async function recordingOf(id) {
  try {
    const res = await fetch(`${API}/${id}/audio`, { headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY || '' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const audio = Buffer.from(await res.arrayBuffer());
    // Mail providers refuse very large messages.
    if (!audio.length || audio.length > 20 * 1024 * 1024) return null;
    return { filename: `call-${id}.mp3`, content: audio.toString('base64') };
  } catch { return null; }
}

/** The words of one report. */
export function reportOf(detail) {
  const meta = detail?.metadata || {};
  const vars = detail?.conversation_initiation_client_data?.dynamic_variables || {};
  const raw = meta.phone_call?.external_number || vars.system__caller_id || '';
  let caller = 'number unknown';
  try { if (raw) caller = formatPhone(raw); } catch { caller = String(raw); }
  const secs = Math.round(Number(meta.call_duration_secs) || 0);
  const length = secs >= 60 ? `${Math.floor(secs / 60)}m ${secs % 60}s` : `${secs}s`;
  const heard = (detail?.transcript || []).some((t) => t.role === 'user' && String(t.message || '').replace(/[.\s]/g, ''));
  const summary = clean(detail?.analysis?.transcript_summary, 900)
    || (heard ? 'No summary was made. Open the call in ElevenLabs.' : 'The caller said nothing.');
  const failed = detail?.status === 'failed';
  const reason = failed ? clean(meta.error?.reason || meta.termination_reason, 200) : '';
  return { caller, length, summary: failed ? `The AI did not answer this caller. Call them back.${reason ? ` Reason: ${reason}` : ''}` : summary, reason, failed };
}

export async function reportCalls({ now = new Date(), list = eleven, sms = sendSms, email = sendEmail, recording = recordingOf } = {}) {
  if (!hasDb()) return { sent: 0 };
  const after = Math.floor((now.getTime() - LOOK_BACK_MS) / 1000);
  const found = await list(`?agent_id=${RECEPTIONIST_AGENT_ID()}&page_size=50&call_start_after_unix=${after}`);
  let sent = 0;
  const errors = [];
  for (const c of found.conversations || []) {
    // Still ringing or still being summed up: the next minute gets it.
    if (c.status !== 'done' && c.status !== 'failed') continue;
    let detail;
    try { detail = await list(`/${c.conversation_id}`); } catch (e) { errors.push(e.message); continue; }
    const file = await recording(c.conversation_id);
    // The recording can lag the summary: give it ten minutes before going without.
    const age = now.getTime() / 1000 - Number(c.start_time_unix_secs || 0) - Number(c.call_duration_secs || 0);
    if (!file && c.start_time_unix_secs && age < 600) continue;
    if (!await claim('report', c.conversation_id)) continue;
    const r = reportOf(detail);
    const head = `AI ${r.failed ? 'call FAILED' : 'took a call'}: ${r.caller}, ${r.length}`;
    const owner = await ownerPhones();
    // A failed call means callers are not being answered: say that in plain words, once every 6 hours.
    if (r.failed && await claim('line_down', String(Math.floor(now.getTime() / 21600000)))) {
      const why = `AI phone line problem: a caller was not answered.${r.reason ? ` Reason: ${r.reason}` : ''} Check ElevenLabs credits first: https://elevenlabs.io/app/subscription`;
      for (const to of owner) await sms({ to, body: clean(why, 600) }).catch(() => {});
      await email({ to: (await getReceptionistConfig()).reportTo || SERVICE_EMAIL, subject: 'ACTION NEEDED - AI phone line is not answering', html: `<p>${esc(why)}</p>` }).catch(() => {});
    }
    for (const to of owner) await sms({ to, body: clean(`Bargain Bay ${head}. ${r.summary}`, 600) }).catch(() => {});
    const to = (await getReceptionistConfig()).reportTo || SERVICE_EMAIL;
    await email({ to, subject: head, html: `<p><b>${esc(head)}</b></p><p>${esc(r.summary)}</p><p>${file ? 'The recording is attached.' : 'No recording was available for this call.'}</p>`, ...(file ? { attachments: [file] } : {}) }).catch(() => {});
    sent++;
  }
  return { sent, ...(errors.length ? { error: errors[0] } : {}) };
}

async function ownerPhones() {
  const target = await import('./manager-call').then((m) => m.managerTarget()).catch(() => '');
  return target ? [target] : approvalNumbers();
}
