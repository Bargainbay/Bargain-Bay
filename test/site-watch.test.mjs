import { suite, test, assert, equal } from './_harness.mjs';
import { runSiteWatch, runRsOpsWatch, checkRsOps, REPEAT_MS } from '../lib/site-watch.js';

suite('site watch');

const rig = (problems, state, extra = {}) => {
  const out = { sent: [], saved: state };
  const deps = {
    check: async () => problems, wait: async () => {}, now: 10 * REPEAT_MS,
    read: async () => out.saved, write: async (s) => { out.saved = s; },
    send: async (subject) => { out.sent.push(subject); return { sms: true, email: true, errors: [] }; },
    ...extra
  };
  return { out, run: () => runSiteWatch(deps) };
};

test('first healthy run announces itself once', async () => {
  const r = rig([], null);
  await r.run(); await r.run();
  equal(r.out.sent.length, 1);
});

test('an outage alerts once, repeats hourly, then says it is back', async () => {
  const r = rig(['no products'], { down: false });
  await r.run(); await r.run();
  equal(r.out.sent, ['BARGAIN BAY SITE PROBLEM']);
  r.out.saved.lastAlert -= REPEAT_MS;
  await r.run();
  equal(r.out.sent.length, 2);
  const back = rig([], r.out.saved);
  await back.run();
  equal(back.out.sent, ['Bargain Bay is back']);
});

test('a blip that clears on the second look says nothing', async () => {
  let n = 0;
  const r = rig([], { down: false }, { check: async () => (n++ ? [] : ['timeout']) });
  await r.run();
  equal(r.out.sent.length, 0);
});

test('an outage is still reported when the memory cannot be read', async () => {
  const r = rig(['down'], null, { read: async () => { throw new Error('blob'); } });
  await r.run();
  equal(r.out.sent, ['BARGAIN BAY SITE PROBLEM']);
});

test('an undelivered alert is retried next run', async () => {
  const r = rig(['down'], { down: false }, { send: async () => ({ sms: false, email: false, errors: ['x'] }) });
  const res = await r.run();
  equal(res.ok, false);
  equal(r.out.saved.down, false);
});

test('RS Ops is down on any non-200 answer, and says so under its own name', async () => {
  equal(await checkRsOps(async () => ({ ok: true, status: 200 })), []);
  assert((await checkRsOps(async () => ({ ok: false, status: 503 })))[0].includes('503'));
  assert((await checkRsOps(async () => { throw new Error('timeout'); }))[0].includes('timeout'));
  const sent = [];
  await runRsOpsWatch({
    check: async () => ['x'], wait: async () => {}, read: async () => ({ down: false }), write: async () => {},
    send: async (subject) => { sent.push(subject); return { sms: true, email: true, errors: [] }; }
  });
  equal(sent, ['RS OPS PROBLEM']);
});
