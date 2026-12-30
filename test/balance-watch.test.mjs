import { suite, test, equal } from './_harness.mjs';
import { runBalanceWatch, REPEAT_MS } from '../lib/balance-watch.js';

suite('balance watch');

const rig = (readings, state) => {
  const out = { sent: [], saved: state };
  return { out, run: (now = 10 * REPEAT_MS) => runBalanceWatch({
    now, check: async () => readings, read: async () => out.saved, write: async (s) => { out.saved = s; },
    send: async (subject, lines) => { out.sent.push([subject, lines]); return { sms: true, email: true, errors: [] }; }
  }) };
};

test('the first run reports every reading', async () => {
  const r = rig([{ name: 'A', reading: '5 left' }], null);
  await r.run();
  equal(r.out.sent[0][1], ['A: 5 left']);
});

test('a low balance warns once a day, and again after it recovers and falls', async () => {
  const low = [{ name: 'A', reading: '1 left', low: true }, { name: 'B', reading: 'fine' }];
  const r = rig(low, { warned: {} });
  await r.run(); await r.run(10 * REPEAT_MS + 1000);
  equal(r.out.sent.length, 1);
  equal(r.out.sent[0][1], ['A: 1 left']);
  await r.run(11 * REPEAT_MS);
  equal(r.out.sent.length, 2);
  const ok = rig([{ name: 'A', reading: 'fine' }], r.out.saved);
  await ok.run(11 * REPEAT_MS);
  equal(ok.out.saved, { warned: {} });
});
