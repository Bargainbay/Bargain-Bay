// Reading the Messages API's server-sent events, and putting the pieces back
// together into the same `content` array a non-streaming call returns — so the
// tool loop in engine.js treats both the same. NO imports (tested alone).

// Yields each parsed event from a fetch Response body.
export async function* sseEvents(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let at;
      while ((at = buf.search(/\r?\n\r?\n/)) >= 0) {
        const raw = buf.slice(0, at);
        buf = buf.slice(at).replace(/^\r?\n\r?\n/, '');
        const ev = parseBlock(raw);
        if (ev) yield ev;
      }
    }
    const tail = parseBlock(buf);
    if (tail) yield tail;
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
}

function parseBlock(raw) {
  const data = raw.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
  if (!data || data === '[DONE]') return null;
  try { return JSON.parse(data); } catch { return null; }
}

// feed() each event; text deltas go to onText as they arrive; result() is
// { content, stop_reason } once the stream has ended.
export function createAssembler({ onText } = {}) {
  const blocks = [];
  let stop = null;
  return {
    feed(ev) {
      if (!ev) return;
      if (ev.type === 'error') {
        throw new Error(`Anthropic stream error: ${ev.error?.message || ev.error?.type || 'unknown'}`);
      }
      if (ev.type === 'content_block_start') {
        const b = ev.content_block || {};
        blocks[ev.index] = b.type === 'tool_use'
          ? { type: 'tool_use', id: b.id, name: b.name, input: {}, _json: '' }
          : b.type === 'text' ? { type: 'text', text: b.text || '' }
          : b.type === 'thinking' ? { type: 'thinking', thinking: b.thinking || '', signature: b.signature || '' }
          : { ...b };
        if (b.type === 'text' && b.text) onText?.(b.text);
      } else if (ev.type === 'content_block_delta') {
        const b = blocks[ev.index];
        const d = ev.delta || {};
        if (!b) return;
        if (d.type === 'text_delta') { b.text += d.text; onText?.(d.text); }
        else if (d.type === 'input_json_delta') b._json += d.partial_json || '';
        else if (d.type === 'thinking_delta') b.thinking += d.thinking || '';
        else if (d.type === 'signature_delta') b.signature = (b.signature || '') + (d.signature || '');
      } else if (ev.type === 'content_block_stop') {
        const b = blocks[ev.index];
        if (b?.type === 'tool_use') {
          try { b.input = b._json ? JSON.parse(b._json) : {}; } catch { b.input = {}; }
          delete b._json;
        }
      } else if (ev.type === 'message_delta') {
        if (ev.delta?.stop_reason) stop = ev.delta.stop_reason;
      }
    },
    result() {
      return { content: blocks.filter(Boolean).map((b) => { const { _json, ...rest } = b; return rest; }), stop_reason: stop };
    }
  };
}
