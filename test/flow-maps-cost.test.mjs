// Google bills every route lookup, and these run on a five-minute cron.
import { suite, test, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { driveMinutes, lateOnRun } from '../lib/flow-delivery.js';
import { pairMinutes } from '../lib/route-plan.js';

suite('delivery follow-through: Google is asked once');

test('one stop to the next is one billed element', async () => {
  let sent;
  const fetcher = async (_u, o) => { sent = JSON.parse(o.body); return { ok: true, json: async () => [{ duration: '600s', condition: 'ROUTE_EXISTS' }] }; };
  equal(await pairMinutes('a', 'b', { fetcher, key: 'k' }), 10);
  equal(sent.origins.length * sent.destinations.length, 1);
});

test('a drive time is asked for once and kept', async () => {
  const db = await withTestDb();
  try {
    let calls = 0;
    const ask = async () => { calls += 1; return 17; };
    const to = { address: '1 Kept St', city: 'Ajax' };
    equal(await driveMinutes(null, to, { ask }), 17);
    const saved = await db.client.query("SELECT value FROM settings WHERE key = 'flow_drive_cache'");
    equal(Object.values(saved.rows[0].value.pairs).join(), '17');
    equal(await driveMinutes(null, to, { ask }), 17);
    equal(calls, 1);
  } finally { db.done(); }
});

test('the evening route check runs again only when the run changes', async () => {
  const db = await withTestDb();
  try {
    let calls = 0;
    const check = async () => { calls += 1; return { late: [{ id: 1, minutes: 20 }] }; };
    const run = [{ id: 1, address: '1 A St', window_start: '09:00', window_end: '10:00', seq: 1, status: 'scheduled' }];
    for (let i = 0; i < 36; i++) equal((await lateOnRun('2026-12-15', 7, run, { check }))[0].minutes, 20);
    equal(calls, 1);
    await lateOnRun('2026-12-15', 7, [{ ...run[0], window_end: '11:00' }], { check });
    equal(calls, 2);
  } finally { db.done(); }
});
