// Nobody should sit in silence while a lookup runs.
//
// Found on the first real call: 17 seconds before the first word, because the
// sales photo duty ran a slow search first and the "one sec" line was held in
// the sentence buffer until the lookup came back.
import { suite, test, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { handleLiveTurn } from '../lib/assistant/http.js';

suite('live voice — no dead air');

const person = { key: 'user:9', userId: 9, email: 's@example.com', name: 'Sal', teams: ['sales'], admin: false, channel: 'web' };
const sse = (events) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
const TOOL = (said) => [
  ...(said ? [
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: said } },
    { type: 'content_block_stop', index: 0 }
  ] : []),
  { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu', name: 'no_such_tool', input: {} } },
  { type: 'content_block_stop', index: 1 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use' } }
];
const END = [
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'All done.' } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' } }
];

async function events(first) {
  const had = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  const real = globalThis.fetch;
  const bodies = [first, END];
  const systems = [];
  globalThis.fetch = async (url, init) => {
    systems.push(JSON.stringify(JSON.parse(init.body).system));
    return new Response(sse(bodies.shift()), { status: 200 });
  };
  const { done } = await withTestDb();
  try {
    const res = await handleLiveTurn(person, { text: 'how are the stops' }, null);
    const list = (await res.text()).trim().split('\n').map((l) => JSON.parse(l));
    return { list, systems };
  } finally {
    globalThis.fetch = real;
    done();
    if (had === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = had;
  }
}

test('the line said before a lookup leaves BEFORE the lookup, not after it', async () => {
  const { list } = await events(TOOL('Checking that now.'));
  const order = list.map((e) => (e.t === 'say' ? e.text : e.t));
  assert(order.indexOf('Checking that now.') >= 0 && order.indexOf('Checking that now.') <= order.indexOf('All done.'), order.join(' | '));
  assert(!order.includes('One sec.'), 'no filler on top of its own words');
});

test('if it says nothing before a lookup, the silence is filled', async () => {
  const { list } = await events(TOOL(null));
  const said = list.filter((e) => e.t === 'say').map((e) => e.text);
  assert(said[0] === 'One sec.', said.join(' | '));
});

test('a live call is told to keep it to two sentences', async () => {
  const { systems } = await events(TOOL(null));
  assert(systems[0].includes('SPOKEN REPLY, HARD LIMIT'), 'a long lookup must not become a spoken list');
});

test('the slow stock-photo duty is not given to a live call', async () => {
  const { systems } = await events(TOOL(null));
  assert(!systems[0].includes('STANDING DUTY'), 'would add many seconds of silence');
});
