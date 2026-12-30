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

/** Every call in the last `days`, a page at a time, with what the tools were sent and said. Read only. */
export async function readHistory({ days = 28, cursor = '', size = 40 } = {}) {
  const after = Math.floor(Date.now() / 1000 - Math.min(Math.max(Number(days) || 28, 1), 60) * 86400);
  const list = await eleven(`/conversations?agent_id=${RECEPTIONIST_AGENT_ID()}&page_size=${Math.min(Number(size) || 40, 50)}&call_start_after_unix=${after}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
  const rows = list.conversations || [];
  const calls = [];
  for (let i = 0; i < rows.length; i += 4) {
    calls.push(...await Promise.all(rows.slice(i, i + 4).map(async (x) => {
      const d = await eleven(`/conversations/${x.conversation_id}`).catch(() => null);
      const lines = [];
      for (const t of d?.transcript || []) {
        if (t.message) lines.push(`${t.role === 'user' ? 'C' : 'A'}${t.time_in_call_secs ?? ''}: ${t.message}${t.interrupted ? ' [cut]' : ''}`);
        for (const k of t.tool_calls || []) lines.push(`TOOL ${k.tool_name} ${String(k.params_as_json || '').slice(0, 500)}`);
        for (const r of t.tool_results || []) lines.push(`RESULT${r.is_error ? ' ERROR' : ''} ${String(r.result_value || '').slice(0, 500)}`);
      }
      return { id: x.conversation_id, at: x.start_time_unix_secs, secs: x.call_duration_secs, status: x.status, from: d?.metadata?.phone_call?.external_number || '', unread: !d, lines };
    })));
  }
  return { next: list.has_more ? list.next_cursor : null, calls };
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

/** The tools the agent may call, with the fields each one can send. */
export async function readTools() {
  const a = await eleven(`/agents/${RECEPTIONIST_AGENT_ID()}`);
  const ids = a.conversation_config?.agent?.prompt?.tool_ids || [];
  return Promise.all(ids.map(async (id) => {
    const t = (await eleven(`/tools/${id}`)).tool_config || {};
    const body = t.api_schema?.request_body_schema;
    return { id, name: t.name, description: t.description, fields: Object.fromEntries(Object.entries(body?.properties || {}).map(([k, v]) => [k, v.description || v.enum || v.constant_value || v.dynamic_variable || ''])), required: body?.required };
  }));
}

/** Add text fields to a tool, or change its description. Never its address or headers. */
export async function addToolFields({ id, fields = {}, describe = {}, description }) {
  const ids = (await eleven(`/agents/${RECEPTIONIST_AGENT_ID()}`)).conversation_config?.agent?.prompt?.tool_ids || [];
  if (!ids.includes(id)) throw new Error('That is not one of the receptionist\'s tools.');
  const config = (await eleven(`/tools/${id}`)).tool_config;
  const body = config?.api_schema?.request_body_schema;
  if (!body?.properties) throw new Error('That tool has no fields to add to.');
  for (const [k, text] of Object.entries(fields)) {
    if (!/^[a-z_]{2,30}$/.test(k) || body.properties[k]) continue;
    body.properties[k] = { type: 'string', description: String(text).slice(0, 300) };
  }
  // Rewords a field the model fills in. One filled by the phone system (caller ID) or fixed is left alone.
  for (const [k, text] of Object.entries(describe)) {
    const f = body.properties[k];
    if (f && !f.dynamic_variable && !f.constant_value) f.description = String(text).slice(0, 300);
  }
  if (description) config.description = String(description).slice(0, 7000);
  await eleven(`/tools/${id}`, { method: 'PATCH', body: JSON.stringify({ tool_config: config }) });
  return { ok: true, id, fields: Object.keys(body.properties) };
}
