import crypto from 'node:crypto';
import { suite, test, assert, equal } from './_harness.mjs';
import { inboundUrl, refusal } from '../lib/voice-inbound.js';
import { POST } from '../app/api/voice/inbound/route.js';

suite('voice inbound (receptionist hand-off)');

async function withEnv(env, fetchStub, fn) {
  const before = {}; for (const k of Object.keys(env)) { before[k] = process.env[k]; process.env[k] = env[k]; }
  const real = globalThis.fetch; globalThis.fetch = fetchStub;
  try { return await fn(); } finally {
    globalThis.fetch = real;
    for (const k of Object.keys(env)) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; }
  }
}
const ENV = { TWILIO_AUTH_TOKEN: 'test-token', ELEVENLABS_API_KEY: 'test-key' };
const PARAMS = { From: '+14165550101', To: '+12892128458', CallSid: 'CA1' };
const sign = () => crypto.createHmac('sha1', ENV.TWILIO_AUTH_TOKEN)
  .update(Object.keys(PARAMS).sort().reduce((a, k) => a + k + PARAMS[k], inboundUrl())).digest('base64');
const call = (signature) => POST(new Request('https://x/api/voice/inbound', {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': signature },
  body: new URLSearchParams(PARAMS).toString()
}));

test('an unsigned or wrongly signed request is refused and nothing is registered', async () => {
  let called = 0;
  await withEnv(ENV, async () => { called++; return new Response('<Response/>'); }, async () => {
    equal((await call('nope')).status, 403);
    equal(called, 0);
  });
});

test('a real call is registered with the caller number and the TwiML is passed back', async () => {
  let sent = null;
  await withEnv(ENV, async (url, init) => { sent = { url, init }; return new Response('<?xml version="1.0"?><Response><Connect/></Response>'); }, async () => {
    const r = await call(sign());
    equal(r.status, 200);
    assert((await r.text()).includes('<Connect/>'), 'passes TwiML through');
    assert(sent.url.endsWith('/v1/convai/twilio/register-call'), 'endpoint');
    equal(sent.init.headers['xi-api-key'], 'test-key');
    const body = JSON.parse(sent.init.body);
    equal(body.from_number, '+14165550101'); equal(body.direction, 'inbound');
  });
});

test('if ElevenLabs refuses, the caller hears where to text, never silence', async () => {
  await withEnv(ENV, async () => new Response('no', { status: 401 }), async () => {
    const r = await call(sign());
    equal(r.status, 200);
    const xml = await r.text();
    assert(xml.includes('<Say>') && xml.includes('9 4 3'), 'fallback message');
  });
});

test('a number something else already answers is never taken over', async () => {
  assert(refusal({ voiceUrl: 'https://elsewhere.example/voice' }), 'someone else');
  assert(refusal({ voiceUrl: null, overriddenBy: 'a SIP trunk' }), 'trunk');
  equal(refusal({ voiceUrl: null, overriddenBy: null }), null);
  equal(refusal({ voiceUrl: inboundUrl() }), null);
});
