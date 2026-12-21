// Realtime voice for the Manager: ElevenLabs Agents holds the audio (he can interrupt and
// talk normally), and its "brain" is OUR managerTurn through /api/manager/llm — same tools,
// same read-back-then-yes, same log. Twilio stays ours: we ask ElevenLabs for the TwiML
// (register-call), so it never holds a Twilio credential.
//
// A TRIAL WITH A HARD CAP (owner, 2026-12-05: US$25). Minutes are counted here and when the
// money is used up, calls go back to the ordinary turn-by-turn voice. Every failure does too.
import crypto from 'crypto';
import { query } from './db';
import { getSetting, setSetting } from './settings';
import { ensureManagerSchema, callToken, callBaseUrl } from './manager-call';

const KEY = 'manager_realtime';
export const CAP_USD = 25;
// Deliberately generous: ElevenLabs lists US$0.08 a minute, plus the model and the phone line.
export const USD_PER_MINUTE = 0.13;
// 20 minutes: at 10 it cut him off mid-call with no warning.
export const MAX_CALL_SECONDS = 1200;
// How long the voice service waits for words before it drops the line.
export const LLM_WAIT_SECONDS = 15;
// Said while an answer is still being worked out (the llm route).
export const FILLERS = ['Hang on. ', 'Let me look. ', 'Yeah, one sec. ', 'Mm, let me see. ', 'Gimme a second. ',
  // Said when it is still going.
  'Still looking, bear with me. ', 'Nearly there. ', "It's just loading, one sec. "];
const OPENERS = 5;
let lastFiller = null;
// Never the same one twice running: a repeated line is what sounds like a machine.
export function filler(waited = 0) {
  const pool = (waited ? FILLERS.slice(OPENERS) : FILLERS.slice(0, OPENERS)).filter((f) => f !== lastFiller);
  lastFiller = pool[Math.floor(Math.random() * pool.length)];
  return lastFiller;
}
const API = 'https://api.elevenlabs.io/v1/convai';
// How it sounds. The expressive model and a relaxed conversational voice, not the one
// that reads Sarah's voice notes.
export const voiceSettings = () => ({
  voice_id: process.env.MANAGER_VOICE_ID || 'cjVigY5qzO86Huf0OWal', model_id: process.env.MANAGER_VOICE_MODEL || 'eleven_v4_turbo',
  expressive_mode: true, stability: 0.35, similarity_boost: 0.8, speed: 1, agent_output_audio_format: 'ulaw_8000'
});

// A faint office behind the voice, the same as the receptionist: dead silence sounds synthetic.
export const BACKGROUND = { source_type: 'preset', source_id: 'office1', volume: 0.15, crossfade_loop: true };

export const llmKey = () => crypto.createHmac('sha256', process.env.AUTH_SECRET || process.env.TWILIO_AUTH_TOKEN || 'manager').update('manager-realtime-llm').digest('hex');
export const llmKeyOk = (header) => {
  const got = Buffer.from(String(header || '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(llmKey());
  return got.length === want.length && crypto.timingSafeEqual(got, want);
};

export async function realtimeConfig() { return (await getSetting(KEY, null)) || {}; }
export async function realtimeStatus() {
  await ensureManagerSchema();
  const c = await realtimeConfig();
  const { rows: [u] } = await query('SELECT COALESCE(sum(realtime_seconds),0)::int AS s, count(realtime_seconds)::int AS calls FROM manager_calls');
  const spent = Math.round((u.s / 60) * USD_PER_MINUTE * 100) / 100;
  const left = Math.max(0, Math.round((CAP_USD - spent) * 100) / 100);
  return { ready: !!c.agentId, on: c.on === true, keySet: !!process.env.ELEVENLABS_API_KEY, capUsd: CAP_USD, spentUsd: spent, leftUsd: left,
    minutesLeft: Math.floor(left / USD_PER_MINUTE), calls: u.calls, lastError: c.lastError || null };
}
export async function setRealtimeOn(on) {
  const c = await realtimeConfig();
  if (on && !c.agentId) return { error: 'Set it up first.' };
  await setSetting(KEY, { ...c, on: on === true });
  return { ok: true };
}
const note = async (lastError) => { await setSetting(KEY, { ...(await realtimeConfig()), lastError }).catch(() => {}); };

async function eleven(path, body, fetchImpl, timeout = 20000) {
  const res = await fetchImpl(`${API}${path}`, { method: 'POST', headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
  const text = await res.text();
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${text.slice(0, 300)}`);
  return text;
}

// How long it waits before deciding he has finished. 'patient' because he thinks out
// loud and dictates lists, and it was answering in the pauses (owner, 2026-12-21).
export const TURN = { turn_timeout: 15, turn_eagerness: 'patient', speculative_turn: false };

export const agentBody = (secretId) => ({
  name: 'RS Manager (phone)',
  conversation_config: {
    agent: {
      first_message: 'Manager here.', language: 'en',
      prompt: {
        prompt: 'You are the Manager.', llm: 'custom-llm',
        custom_llm: { url: `${callBaseUrl()}/api/manager/llm/v1`, model_id: 'manager', api_key: { secret_id: secretId } },
        cascade_timeout_seconds: LLM_WAIT_SECONDS,
        built_in_tools: { end_call: { name: 'end_call', params: { system_tool_type: 'end_call' } } }
      }
    },
    tts: voiceSettings(),
    asr: { user_input_audio_format: 'ulaw_8000' },
    turn: TURN,
    conversation: { max_duration_seconds: MAX_CALL_SECONDS, background_sound: BACKGROUND }
  },
  platform_settings: { overrides: { custom_llm_extra_body: true, conversation_config_override: { agent: { first_message: true } } } }
});

// Creates the agent in his ElevenLabs account, once. Buys nothing by itself.
export async function setupRealtime({ fetchImpl = fetch } = {}) {
  if (!process.env.ELEVENLABS_API_KEY) return { error: 'ELEVENLABS_API_KEY is not set on the server.' };
  const c = await realtimeConfig();
  if (c.agentId) return { ok: true, already: true };
  try {
    const secret = JSON.parse(await eleven('/secrets', { type: 'new', name: `manager-llm-${Date.now()}`, value: llmKey() }, fetchImpl));
    const agent = JSON.parse(await eleven('/agents/create', agentBody(secret.secret_id), fetchImpl));
    if (!agent.agent_id) throw new Error('ElevenLabs made no agent.');
    await setSetting(KEY, { ...c, agentId: agent.agent_id, on: true, lastError: null });
    return { ok: true };
  } catch (e) {
    await note(e.message);
    return { error: e.message };
  }
}

// Puts the current voice settings onto the agent that already exists.
export async function tuneRealtime({ fetchImpl = fetch } = {}) {
  const c = await realtimeConfig();
  if (!c.agentId) return { error: 'Set it up first.' };
  try {
    const res = await fetchImpl(`${API}/agents/${encodeURIComponent(c.agentId)}`, { method: 'PATCH', headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ conversation_config: { tts: voiceSettings(), turn: TURN, agent: { prompt: { cascade_timeout_seconds: LLM_WAIT_SECONDS } }, conversation: { max_duration_seconds: MAX_CALL_SECONDS, background_sound: BACKGROUND } } }), signal: AbortSignal.timeout(20000) });
    const text = await res.text();
    if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${text.slice(0, 300)}`);
    const tts = JSON.parse(text).conversation_config?.tts || {};
    const v = await fetchImpl(`https://api.elevenlabs.io/v1/voices/${encodeURIComponent(tts.voice_id || '')}`, { headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY }, signal: AbortSignal.timeout(10000) }).then((r) => r.json()).catch(() => ({}));
    return { ok: true, turn: JSON.parse(text).conversation_config?.turn?.turn_eagerness, model: tts.model_id, voice: v.name || tts.voice_id, expressive: tts.expressive_mode };
  } catch (e) { return { error: e.message }; }
}

// The TwiML that puts this call on the realtime voice, or null to carry on the ordinary way.
export async function realtimeTwiml(callId, { from, to, direction, firstMessage, fetchImpl = fetch } = {}) {
  try {
    const c = await realtimeConfig();
    if (c.on !== true || !c.agentId) return null;
    const s = await realtimeStatus();
    // Only start a call the budget can finish.
    if (!s.keySet || s.leftUsd < (MAX_CALL_SECONDS / 60) * USD_PER_MINUTE) return null;
    let xml = await eleven('/twilio/register-call', {
      agent_id: c.agentId, from_number: from, to_number: to, direction,
      conversation_initiation_client_data: {
        custom_llm_extra_body: { call_id: Number(callId), token: callToken(callId) },
        conversation_config_override: firstMessage ? { agent: { first_message: firstMessage } } : undefined
      }
    }, fetchImpl, 8000);
    if (xml.trim().startsWith('"')) xml = JSON.parse(xml);
    if (!/<Response/.test(xml)) throw new Error('ElevenLabs returned no TwiML.');
    // Counted from the first moment; corrected by each turn and by Twilio's own duration.
    await query('UPDATE manager_calls SET realtime_seconds = 60 WHERE id = $1', [Number(callId)]);
    return xml;
  } catch (e) {
    console.error('realtime voice unavailable, using the ordinary voice', e?.message || e);
    await note(e?.message || 'failed');
    return null;
  }
}
export async function realtimeEnded(callId, seconds) {
  const n = Math.round(Number(seconds));
  if (n > 0) await query('UPDATE manager_calls SET realtime_seconds = $2 WHERE id = $1 AND realtime_seconds IS NOT NULL', [Number(callId), n]);
}

// Why the last calls ended, as ElevenLabs saw them. Read only; for finding a fault.
export async function realtimeCheck({ fetchImpl = fetch } = {}) {
  const c = await realtimeConfig();
  if (!c.agentId) return { error: 'Not set up.' };
  const get = async (path) => {
    const res = await fetchImpl(`${API}${path}`, { headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY }, signal: AbortSignal.timeout(15000) });
    const text = await res.text();
    if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${text.slice(0, 300)}`);
    return JSON.parse(text);
  };
  try {
    const list = (await get(`/conversations?agent_id=${encodeURIComponent(c.agentId)}&page_size=3`)).conversations || [];
    const calls = [];
    for (const x of list) {
      const d = await get(`/conversations/${encodeURIComponent(x.conversation_id)}`);
      calls.push({ status: d.status, seconds: d.metadata?.call_duration_secs ?? null, ended: d.metadata?.termination_reason || null, error: d.metadata?.error || null,
        said: (d.transcript || []).slice(0, 8).map((t) => `${t.role}: ${String(t.message || '').slice(0, 120)}`) });
    }
    const agent = await get(`/agents/${encodeURIComponent(c.agentId)}`);
    const cc = agent.conversation_config || {};
    const prompt = cc.agent?.prompt || {};
    const first = list[0] ? await get(`/conversations/${encodeURIComponent(list[0].conversation_id)}`) : null;
    return { ok: true, calls,
      agent: { llm: prompt.llm, waitSeconds: prompt.cascade_timeout_seconds ?? null, maxCallSeconds: cc.conversation?.max_duration_seconds ?? null, customLlm: prompt.custom_llm ? { url: prompt.custom_llm.url, model: prompt.custom_llm.model_id, hasKey: !!prompt.custom_llm.api_key, type: prompt.custom_llm.api_type } : null,
        tts: { model: cc.tts?.model_id, voice: cc.tts?.voice_id, format: cc.tts?.agent_output_audio_format }, asr: cc.asr?.user_input_audio_format, language: cc.agent?.language },
      overrides: agent.platform_settings?.overrides || null,
      latest: first ? JSON.stringify({ metadata: Object.fromEntries(Object.entries(first.metadata || {}).filter(([, v]) => v !== null && v !== false)), init: first.conversation_initiation_client_data }).slice(0, 3000) : null,
      // The plan and what is left of it, when the key may read it.
      plan: await fetchImpl('https://api.elevenlabs.io/v1/user/subscription', { headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY } })
        .then(async (r) => { const j = await r.json(); return r.ok ? { tier: j.tier, status: j.status, used: j.character_count, limit: j.character_limit, overage: j.can_extend_character_limit, invoices: j.has_open_invoices } : JSON.stringify(j).slice(0, 200); }).catch((e) => e.message) };
  } catch (e) { return { error: e.message }; }
}

const textOf = (c) => (Array.isArray(c) ? c.map((p) => p.text || '').join(' ') : String(c || '')).trim();

/**
 * One request from ElevenLabs. It sends the whole conversation each time and may send the
 * same words twice; a repeat must never look like a later turn, because a later turn is what
 * lets a read-back action run.
 */
export const isVoicemail = (t) => /(at the tone|record your message|leave (a|your) message|voice ?mail(box)? (is|of|system)|person you are (trying to reach|calling)|is not available.*(message|tone))/i.test(String(t || ''));

// ElevenLabs asks again for the same words while the first answer is still being worked out,
// and an empty reply ends the call ("custom_llm generation failed"). So a repeat waits.
async function answerTo(callId, waitMs) {
  const until = Date.now() + waitMs;
  for (;;) {
    const { rows: [c] } = await query('SELECT realtime_said, ended_at, status FROM manager_calls WHERE id = $1', [Number(callId)]);
    if (c?.realtime_said) return { say: c.realtime_said, done: !!c.ended_at, status: c.ended_at ? c.status : undefined, repeat: true };
    if (!c || Date.now() >= until) return { say: '', done: false, repeat: true };
    await new Promise((r) => setTimeout(r, 300));
  }
}

const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
// ElevenLabs sends back only what he actually heard of the last answer.
export function cutOff(messages, said) {
  const list = messages || [];
  const lastUser = list.map((m) => m.role).lastIndexOf('user');
  const prev = list.slice(0, lastUser).reverse().find((m) => m.role !== 'system');
  if (!prev || prev.role !== 'assistant') return null;
  const heardPart = textOf(prev.content);
  const full = plain(said);
  const words = FILLERS.reduce((t, f) => t.split(f.trim()).join(' '), heardPart).replace(/\.\.\./g, ' ');
  const got = plain(words);
  // Only the "hang on" reached him: he heard none of the answer.
  if (full.length >= 40 && !got && plain(heardPart)) return heardPart;
  if (full.length < 40 || !got || got.length >= full.length * 0.7) return null;
  return full.includes(got.slice(-25)) ? heardPart : null;
}

export async function realtimeTurn(callId, messages, { turn = null, waitMs = 25000, onText = null } = {}) {
  await ensureManagerSchema();
  const said = (messages || []).filter((m) => m.role === 'user').map((m) => textOf(m.content));
  const n = said.length; const heard = said[n - 1] || '';
  if (!n || !heard) return { say: '', done: false };
  // The first thing heard is a recording: hang up without talking into it. Only the first
  // thing, so him mentioning voicemail later does not cut him off.
  if (n === 1 && isVoicemail(heard)) return { say: '', done: true, status: 'voicemail' };
  await query(`UPDATE manager_calls SET realtime_seconds = LEAST($2::int, GREATEST(COALESCE(realtime_seconds,0), extract(epoch FROM now() - started_at)::int + 60)) WHERE id = $1`, [Number(callId), MAX_CALL_SECONDS + 120]);
  const { rows: [call] } = await query('SELECT realtime_n, realtime_text, realtime_said FROM manager_calls WHERE id = $1', [Number(callId)]);
  if (!call) return { say: 'This call is no longer on record. Nothing was changed.', done: true };
  const seen = call.realtime_n || 0;
  if (n < seen) return { say: '', done: false, repeat: true };
  if (n === seen && heard === call.realtime_text) return answerTo(callId, waitMs);
  const claim = await query(
    `UPDATE manager_calls SET realtime_n = $2, realtime_text = $3, realtime_said = NULL,
            pending = CASE WHEN COALESCE(realtime_n,0) = $2 THEN NULL ELSE pending END
      WHERE id = $1 AND (COALESCE(realtime_n,0) < $2 OR (realtime_n = $2 AND realtime_text IS DISTINCT FROM $3)) RETURNING id`,
    [Number(callId), n, heard]);
  if (!claim.rows.length) return answerTo(callId, waitMs);
  const run = turn || (await import('./manager-call')).managerTurn;
  // He cut in: whatever he did not hear, he cannot have agreed to.
  const cut = n === seen + 1 ? cutOff(messages, call.realtime_said) : null;
  if (cut) await query('UPDATE manager_calls SET pending = NULL WHERE id = $1', [Number(callId)]);
  const r = await run(callId, heard, { onText, note: cut ? `He cut you off. He only heard: "${cut.slice(0, 200)}"` : null });
  if (r.done) await (await import('./manager-call')).markEnded(callId, r.status || 'done');
  // Only if these are still the latest words: a slower, older answer must not replace a newer one.
  await query('UPDATE manager_calls SET realtime_said = $2 WHERE id = $1 AND realtime_n = $3 AND realtime_text = $4', [Number(callId), r.say, n, heard]);
  return r;
}
