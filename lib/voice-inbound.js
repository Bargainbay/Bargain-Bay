// Puts a Twilio number through to the AI Receptionist without importing it into
// ElevenLabs: Twilio calls /api/voice/inbound, we ask ElevenLabs to register the
// call and hand Twilio back the TwiML it returns. The Twilio and ElevenLabs keys
// stay where they already are, in the server's environment.
// The agent must use μ-law 8000 Hz for both input and output, or callers hear noise.
import { twilioSignatureOk } from './import-call';
import { SITE_URL } from './site';

export const RECEPTIONIST_AGENT_ID = () => process.env.RECEPTIONIST_AGENT_ID || 'agent_6501m9khy3e1ekpbh2s1p1bpcsjx';
export const TEST_NUMBER = () => process.env.RECEPTIONIST_TEST_NUMBER || '+12892128458';
export const inboundUrl = () => `${SITE_URL}/api/voice/inbound`;

// What a caller hears if the AI cannot be reached. Never silence.
export const FALLBACK_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response><Say>Thank you for calling Bargain Bay. We are not able to take your call right now. Please send a text to 6 4 7, 9 4 3, 7 7 1 4, and a member of our team will get back to you.</Say><Hangup/></Response>';

// Twilio signs the whole address, query string included.
export function inboundSignatureOk(params, signature, search = '') {
  return twilioSignatureOk(`${inboundUrl()}${search}`, params, signature);
}

const xmlEsc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Ring a person first; whatever they do not pick up comes back to us with ?leg=after. */
// callerId: our own number, so RingCentral can ring the team for these instead
// of forwarding them straight back here.
export function ringBackup(number, callerId = '') {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Dial timeout="20"${callerId ? ` callerId="${xmlEsc(callerId)}"` : ''} action="${xmlEsc(`${inboundUrl()}?leg=after`)}" method="POST"><Number>${xmlEsc(number)}</Number></Dial></Response>`;
}
export const HANGUP = '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>';

/** Who picks up first, given the switch in the settings. Staffed hours are 10am to 8pm. */
export function answerPlan({ mode, backupNumber }, { now = new Date(), from = '' } = {}) {
  if (!backupNumber || from === backupNumber) return 'ai';
  const hour = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(now));
  if (mode === 'off' || mode === 'overflow') return 'person';
  if (mode === 'after_hours') return hour >= 10 && hour < 20 ? 'person' : 'ai';
  return 'ai';
}

export async function registerCall({ from, to, variables }) {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) throw new Error('ELEVENLABS_API_KEY is not set');
  const res = await fetch('https://api.elevenlabs.io/v1/convai/twilio/register-call', {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ agent_id: RECEPTIONIST_AGENT_ID(), from_number: from, to_number: to, direction: 'inbound',
      ...(variables ? { conversation_initiation_client_data: { dynamic_variables: variables } } : {})
    }),
    signal: AbortSignal.timeout(8000)
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`register-call ${res.status}: ${text.slice(0, 300)}`);
  // Documented as TwiML; the reference also shows a JSON-encoded string.
  const xml = text.trim().startsWith('"') ? JSON.parse(text) : text;
  if (!xml.includes('<Response')) throw new Error('register-call did not return TwiML');
  return xml;
}

// ── Pointing the test number at us ─────────────────────────────────────────
const digits = (s) => String(s || '').replace(/\D/g, '').slice(-10);

async function twilio(path, form) {
  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) throw new Error('Twilio is not configured');
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}${path}`, {
    method: form ? 'POST' : 'GET',
    headers: {
      authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
      ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {})
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
    signal: AbortSignal.timeout(10000)
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Twilio ${res.status}: ${json.message || 'request failed'}`);
  return json;
}

/**
 * Why a number's calls may not be taken over, or null. Only the VOICE webhook is
 * ever changed, so texting is unaffected (the test number also sends our texts).
 * What is protected is a number something else already answers.
 */
export function refusal(n) {
  if (n?.overriddenBy) return `Calls to that number are handled by ${n.overriddenBy}. Not changed.`;
  if (n?.voiceUrl && n.voiceUrl !== inboundUrl() && !/demo\.twilio\.com/.test(n.voiceUrl)) {
    return 'Something else already answers calls to that number. Not changed.';
  }
  return null;
}

async function findNumber() {
  const r = await twilio(`/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(TEST_NUMBER())}`);
  return r.incoming_phone_numbers?.[0] || null;
}

const describe = (n) => n && ({
  number: n.phone_number, voiceUrl: n.voice_url || null, voiceMethod: n.voice_method || null,
  overriddenBy: n.voice_application_sid ? 'a TwiML app' : n.trunk_sid ? 'a SIP trunk' : null
});

export async function testNumberStatus() {
  const n = await findNumber();
  const calls = await twilio(`/Calls.json?To=${encodeURIComponent(TEST_NUMBER())}&PageSize=5`);
  return { recentCalls: (calls.calls || []).map((c) => ({ at: c.start_time || c.date_created, direction: c.direction, status: c.status, seconds: Number(c.duration || 0), from: String(c.from || '').slice(-4) })), found: !!n, ...(describe(n) || { number: TEST_NUMBER() }), want: inboundUrl(), refused: refusal(describe(n)) };
}

export async function pointTestNumber(voiceUrl = inboundUrl()) {
  const n = await findNumber();
  if (!n) return { ok: false, error: `${TEST_NUMBER()} is not on this Twilio account.` };
  const why = refusal(describe(n));
  if (why) return { ok: false, error: why };
  const after = await twilio(`/IncomingPhoneNumbers/${n.sid}.json`, {
    VoiceUrl: voiceUrl, VoiceMethod: 'POST'
  });
  return { ok: true, before: describe(n), after: describe(after) };
}

// ── Smoke test ─────────────────────────────────────────────────────────────
// Rings the test number from itself and speaks one question, so a whole call
// can be checked without anybody picking up a phone. Fixed number and words.
const TEST_SCRIPT = '<Response><Pause length="6"/><Say voice="alice">Hi there. What time are you open today, and where are you located?</Say><Pause length="14"/><Say voice="alice">Great, thank you. That is all. Goodbye.</Say><Pause length="4"/></Response>';

export async function placeTestCall() {
  const c = await twilio('/Calls.json', { To: TEST_NUMBER(), From: TEST_NUMBER(), Twiml: TEST_SCRIPT, TimeLimit: '90' });
  return { ok: true, callSid: c.sid, status: c.status };
}

/** Is the agent and the number still set up the way a call needs? Returns the problems found. */
export async function healthCheck() {
  const problems = [];
  try {
    const key = process.env.ELEVENLABS_API_KEY;
    const res = await fetch(`https://api.elevenlabs.io/v1/convai/agents/${RECEPTIONIST_AGENT_ID()}`, { headers: { 'xi-api-key': key || '' }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) problems.push(`ElevenLabs agent could not be read (${res.status}).`);
    else {
      const c = (await res.json()).conversation_config || {};
      if (c.tts?.agent_output_audio_format !== 'ulaw_8000') problems.push('Agent voice output is not phone audio (ulaw 8000): callers would hear noise.');
      if (c.asr?.user_input_audio_format !== 'ulaw_8000') problems.push('Agent is not set to hear phone audio (ulaw 8000).');
    }
  } catch (e) { problems.push(`ElevenLabs check failed: ${e.message}`); }
  try {
    const n = await testNumberStatus();
    if (n.voiceUrl !== inboundUrl()) problems.push('The phone number no longer sends calls to the receptionist.');
  } catch (e) { problems.push(`Twilio check failed: ${e.message}`); }
  return problems;
}
