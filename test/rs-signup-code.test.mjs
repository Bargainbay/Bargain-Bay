import { suite, test } from './_harness.mjs';
import assert from 'node:assert/strict';

suite('rs sign-up code relay');
import { POST } from '../app/api/ops/rs-signup-code/route.js';

const KEY = 'k'.repeat(32);
const call = (body, key) => POST(new Request('http://x/api', { method: 'POST', headers: key ? { 'x-meta-leads-key': key } : {}, body: JSON.stringify(body) }));

test('the sign-up code door needs the key and only takes a number and six digits', async () => {
  process.env.META_LEADS_KEY = KEY;
  assert.equal((await call({ phone: '+14165551234', code: '123456' })).status, 401);
  assert.equal((await call({ phone: '+14165551234', code: '123456' }, 'x'.repeat(32))).status, 401);
  assert.equal((await call({ phone: '+2347064502573', code: '123456' }, KEY)).status, 400);
  assert.equal((await call({ phone: '+14165551234', code: 'hello there' }, KEY)).status, 400);
  // No Twilio in tests: reported as our fault, so the website lets the person through.
  assert.equal((await call({ phone: '+14165551234', code: '123456' }, KEY)).status, 503);
});
