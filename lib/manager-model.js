// One request to the model, streamed when somebody is listening, so the phone can start
// speaking before the whole answer exists. No app imports.
const URL = 'https://api.anthropic.com/v1/messages';

export async function callModel(body, { key, onText = null, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(URL, {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify(onText ? { ...body, stream: true } : body)
  });
  if (!res.ok || !onText || !String(res.headers?.get?.('content-type') || '').includes('event-stream')) {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, status: res.status, error: data?.error?.message || 'failed', content: [], usage: {} };
    const content = data.content || [];
    if (onText) for (const c of content) if (c.type === 'text' && c.text) onText(c.text);
    return { ok: true, content, usage: data.usage || {} };
  }
  const content = []; const usage = {}; const json = {};
  let buffer = ''; let error = null;
  const decoder = new TextDecoder();
  const take = (line) => {
    if (!line.startsWith('data:')) return;
    let e; try { e = JSON.parse(line.slice(5)); } catch { return; }
    if (e.type === 'message_start') Object.assign(usage, e.message?.usage || {});
    else if (e.type === 'content_block_start') content[e.index] = { ...e.content_block };
    else if (e.type === 'content_block_delta') {
      const b = content[e.index]; if (!b) return;
      if (e.delta.type === 'text_delta') { b.text = (b.text || '') + e.delta.text; onText(e.delta.text); }
      else if (e.delta.type === 'input_json_delta') json[e.index] = (json[e.index] || '') + e.delta.partial_json;
      else if (e.delta.type === 'thinking_delta') b.thinking = (b.thinking || '') + e.delta.thinking;
      else if (e.delta.type === 'signature_delta') b.signature = e.delta.signature;
    } else if (e.type === 'content_block_stop') {
      const b = content[e.index];
      if (b?.type === 'tool_use') { try { b.input = json[e.index] ? JSON.parse(json[e.index]) : {}; } catch { b.input = {}; } }
    } else if (e.type === 'message_delta') Object.assign(usage, e.usage || {});
    else if (e.type === 'error') error = e.error?.message || 'stream failed';
  };
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n'); buffer = lines.pop();
    lines.forEach(take);
  }
  take(buffer);
  const done = content.filter(Boolean);
  return error && !done.length ? { ok: false, status: 500, error, content: [], usage } : { ok: true, content: done, usage };
}
