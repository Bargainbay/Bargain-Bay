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

export function inboundSignatureOk(params, signature) {
  return twilioSignatureOk(inboundUrl(), params, signature);
}

export async function registerCall({ from, to }) {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) throw new Error('ELEVENLABS_API_KEY is not set');
  const res = await fetch('https://api.elevenlabs.io/v1/convai/twilio/register-call', {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ agent_id: RECEPTIONIST_AGENT_ID(), from_number: from, to_number: to, direction: 'inbound' }),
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

/** Why the test number may not be taken over, or null. Never a number that sends our texts. */
export function refusal(number) {
  if ([process.env.TWILIO_FROM, process.env.TWILIO_MARKETING_FROM].some((n) => n && digits(n) === digits(number))) {
    return 'That number sends our texts (TWILIO_FROM / TWILIO_MARKETING_FROM). Pointing its calls elsewhere is refused here.';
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
  return { found: !!n, ...(describe(n) || { number: TEST_NUMBER() }), want: inboundUrl(), refused: refusal(TEST_NUMBER()) };
}

export async function pointTestNumber(voiceUrl = inboundUrl()) {
  const why = refusal(TEST_NUMBER());
  if (why) return { ok: false, error: why };
  const n = await findNumber();
  if (!n) return { ok: false, error: `${TEST_NUMBER()} is not on this Twilio account.` };
  const after = await twilio(`/IncomingPhoneNumbers/${n.sid}.json`, {
    VoiceUrl: voiceUrl, VoiceMethod: 'POST', VoiceApplicationSid: '', TrunkSid: ''
  });
  return { ok: true, before: describe(n), after: describe(after) };
}
