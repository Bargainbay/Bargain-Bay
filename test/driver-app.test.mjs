// What the phone app sends with the screen off is kept only for time on shift.
import { suite, test, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { recordShiftPings, ensureLocationSchema } from '../lib/driver-location.js';

suite('driver phone app: background positions');

const at = (min) => Date.now() - min * 60000;
const ping = (min) => ({ lat: 43.8, lng: -79.05, at: at(min) });

test('kept while on shift, refused before it, and told to stop after clock-off', async () => {
  const { client, done } = await withTestDb();
  try {
    await ensureLocationSchema();
    equal((await recordShiftPings(7, [ping(1)])).shift, 'none');
    await client.query(
      `INSERT INTO driver_shifts (user_id, started_at) VALUES (7, now() - interval '30 minutes')`);
    const on = await recordShiftPings(7, [ping(1), ping(90)]);
    equal(on.shift, 'on');
    equal(on.stored, 1);
    await client.query(`UPDATE driver_shifts SET ended_at = now() - interval '10 minutes' WHERE user_id = 7`);
    const off = await recordShiftPings(7, [ping(20), ping(1)], { since: at(30) });
    equal(off.shift, 'off');
    equal(off.stored, 1);
  } finally { done(); }
});
