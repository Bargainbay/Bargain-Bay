// Read and tune the receptionist's ElevenLabs agent from our server, which holds
// the key. Only how it SOUNDS can be changed here: no tools, webhooks or numbers.
import { RECEPTIONIST_AGENT_ID } from './voice-inbound';

const API = 'https://api.elevenlabs.io/v1/convai';

async function eleven(path, init = {}) {
  const res = await fetch(`${API}${path}`, { ...init, headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY || '', 'content-type': 'application/json' }, signal: AbortSignal.timeout(20000) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${JSON.stringify(json.detail || json).slice(0, 300)}`);
  return json;
}

/** The settings that decide how a call sounds, plus the latest transcripts with timings. */
export async function readAgent({ calls = 8 } = {}) {
  const a = await eleven(`/agents/${RECEPTIONIST_AGENT_ID()}`);
  const c = a.conversation_config || {};
  const prompt = c.agent?.prompt || {};
  const list = await eleven(`/conversations?agent_id=${RECEPTIONIST_AGENT_ID()}&page_size=${calls}`);
  const transcripts = [];
  for (const x of list.conversations || []) {
    const d = await eleven(`/conversations/${x.conversation_id}`).catch(() => null);
    if (!d) continue;
    transcripts.push({
      at: x.start_time_unix_secs, secs: x.call_duration_secs,
      turns: (d.transcript || []).map((t) => ({
        r: t.role, s: t.time_in_call_secs, m: t.message || undefined, cut: t.interrupted || undefined,
        tools: t.tool_calls?.length ? t.tool_calls.map((k) => k.tool_name) : undefined,
        ttfb: t.conversation_turn_metrics?.metrics?.convai_llm_service_ttfb?.elapsed_time
      }))
    });
  }
  return {
    first_message: c.agent?.first_message, language: c.agent?.language, prompt: prompt.prompt,
    llm: prompt.llm, temperature: prompt.temperature, max_tokens: prompt.max_tokens,
    reasoning_effort: prompt.reasoning_effort, thinking_budget: prompt.thinking_budget,
    tts: c.tts, turn: c.turn, asr: c.asr, conversation: c.conversation, vad: c.vad,
    tools: (prompt.tools || []).map((t) => ({ name: t.name, type: t.type, pre: t.force_pre_tool_speech, mode: t.execution_mode, sound: t.tool_call_sound })),
    tool_ids: prompt.tool_ids, transcripts
  };
}

const TUNABLE = {
  agent: ['first_message'],
  prompt: ['prompt', 'llm', 'temperature', 'reasoning_effort', 'thinking_budget'],
  tts: ['model_id', 'voice_id', 'stability', 'similarity_boost', 'speed', 'expressive_mode', 'optimize_streaming_latency', 'suggested_audio_tags'],
  turn: ['turn_timeout', 'turn_eagerness', 'speculative_turn', 'turn_model', 'soft_timeout_config'],
  conversation: ['background_sound']
};
const pick = (from, keys) => Object.fromEntries(keys.filter((k) => from?.[k] !== undefined).map((k) => [k, from[k]]));

export function tuningPatch(input = {}) {
  const agent = pick(input.agent, TUNABLE.agent);
  const prompt = pick(input.prompt, TUNABLE.prompt);
  if (Object.keys(prompt).length) agent.prompt = prompt;
  const out = {};
  if (Object.keys(agent).length) out.agent = agent;
  for (const k of ['tts', 'turn', 'conversation']) {
    const v = pick(input[k], TUNABLE[k]);
    if (Object.keys(v).length) out[k] = v;
  }
  return out;
}

export async function tuneAgent(input) {
  const patch = tuningPatch(input);
  if (!Object.keys(patch).length) throw new Error('Nothing to change.');
  // What it was, so the audit log is enough to put it back.
  const was = (await eleven(`/agents/${RECEPTIONIST_AGENT_ID()}`)).conversation_config || {};
  await eleven(`/agents/${RECEPTIONIST_AGENT_ID()}`, { method: 'PATCH', body: JSON.stringify({ conversation_config: patch }) });
  const before = tuningPatch({ agent: was.agent, prompt: was.agent?.prompt, tts: was.tts, turn: was.turn, conversation: was.conversation });
  for (const [k, v] of Object.entries(before)) if (!patch[k]) delete before[k];
  return { ok: true, changed: patch, before };
}
