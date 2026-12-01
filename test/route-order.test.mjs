// The order a van takes its stops, saving it, and the line drawn on the map.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { bestOrder, scoreOrder } from '../lib/route-order.js';
import { routeDay, planRoute, departureTime } from '../lib/route-plan.js';
import { runGeometry } from '../lib/route-geometry.js';
import { storedPosition } from '../lib/route-map.js';
import { decodePolyline } from '../lib/polyline.js';
import { createJob, assignJob, ensureJobSchema } from '../lib/jobs.js';

// Points on one straight road: the drive between two is the distance between them.
const road = (...at) => at.map((a) => at.map((b) => Math.abs(a - b)));
const nodes = (n) => Array.from({ length: n }, (_, i) => i + 1);

suite('Route order');

test('takes the stops on the way first', () => {
  const m = road(0, 50, 10, 30);
  equal(bestOrder(m, [{}, {}, {}], nodes(3)).join(), '2,3,1');
});

test('a window later in the day is kept, not pushed to the end', () => {
  // 9:00 start. Stop 1 is promised 11:00-14:00 and sits between the others; 5 hours of other work follows.
  const stops = [{ windowStart: '11:00', windowEnd: '14:00' }, {}, {}, {}, {}, {}, {}];
  const m = road(0, 40, 10, 20, 150, 160, 170, 180);
  const order = bestOrder(m, stops, nodes(7), { startMinute: 540, serviceMinutes: 45 });
  equal(scoreOrder(order, m, stops, { startMinute: 540, serviceMinutes: 45 }).late.length, 0);
  assert(order.indexOf(1) < order.length - 1, `not last: ${order.join()}`);
});

test('a promise that cannot be met is named', () => {
  const r = scoreOrder([1], road(0, 120), [{ windowEnd: '10:00' }], { startMinute: 540 });
  equal(r.late.length, 1);
  equal(r.late[0].minutes, 60);
});

test('a window already missed does not drag the route away from the stops on the way', () => {
  // Late afternoon. Stop 1 was due by 14:00 and is far off; stop 2 is just up the road.
  const m = road(0, 60, 10, 50);
  const stops = [{ windowStart: '11:00', windowEnd: '14:00' }, {}, {}];
  equal(bestOrder(m, stops, nodes(3), { startMinute: 17 * 60 })[0], 2);
});

test('a pinned stop stays first, and long runs still come out sensibly', () => {
  const at = [0, 120, 10, 110, 20, 100, 30, 90, 40, 80, 50, 70, 60];
  const m = road(...at);
  const stops = at.slice(1).map(() => ({}));
  const order = bestOrder(m, stops, nodes(12));
  equal(order.map((n) => at[n]).join(), '10,20,30,40,50,60,70,80,90,100,110,120');
  equal(bestOrder(m, stops, nodes(12), {}, 1)[0], 1);
});

const stop = (name, city, extra = {}) => createJob({
  type: 'delivery', customerName: name, address: `1 ${name} Street`, city, jobDate: '2030-01-07', source: 'manual', ...extra
});

test('optimizing a day keeps finished stops, keeps the current one next, and finds the run from the second seat', async () => {
  const { done } = await withTestDb();
  const key = process.env.GOOGLE_MAPS_SERVER_KEY;
  delete process.env.GOOGLE_MAPS_SERVER_KEY;
  try {
    await ensureJobSchema();
    const user = async (n) => (await query(`INSERT INTO users (email, password_hash, name, is_driver) VALUES ($1,'x',$2,true) RETURNING id`, [`${n}@x.test`, n])).rows[0].id;
    const a = await user('first');
    const b = await user('second');
    const finished = await stop('Done', 'Brampton');
    const here = await stop('Here', 'Toronto');
    const far = await stop('Far', 'Oshawa');
    const near = await stop('Near', 'North York');
    const mid = await stop('Mid', 'Ajax');
    let n = 0;
    for (const j of [finished, here, far, near, mid]) {
      await assignJob(j.id, { driverId: a, driver2Id: b, jobDate: '2030-01-07' });
      await query('UPDATE jobs SET seq = $2 WHERE id = $1', [j.id, ++n]);
    }
    await query(`UPDATE jobs SET status = 'done' WHERE id = $1`, [finished.id]);
    await query(`UPDATE jobs SET status = 'arrived' WHERE id = $1`, [here.id]);

    // Heading home is the last thing, however close home happens to be.
    const home = await stop('Home', 'Toronto');
    await query(`UPDATE jobs SET type = 'return_to_base' WHERE id = $1`, [home.id]);
    await assignJob(home.id, { driverId: a, driver2Id: b, jobDate: '2030-01-07' });
    await query('UPDATE jobs SET seq = 6 WHERE id = $1', [home.id]);

    const plan = await routeDay('2030-01-07', b);          // asked for by the second man
    equal(plan.driverId, a);
    equal(plan.order.join(), [here.id, near.id, mid.id, far.id, home.id].join());
    const { rows } = await query('SELECT id, seq FROM jobs ORDER BY seq');
    equal(rows.map((r) => r.id).join(), [finished.id, here.id, near.id, mid.id, far.id, home.id].join());
    equal(rows.map((r) => r.seq).join(), '1,2,3,4,5,6');
  } finally {
    if (key !== undefined) process.env.GOOGLE_MAPS_SERVER_KEY = key;
    done();
  }
});

suite('Route map');

test('decodes a Google polyline', () => {
  const p = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  equal(p.length, 3);
  equal(`${p[0].lat},${p[0].lng}`, '38.5,-120.2');
  equal(`${p[2].lat},${p[2].lng}`, '43.252,-126.453');
});

test('one request places a whole run and is not repeated; a bad address only loses itself', async () => {
  const { done } = await withTestDb();
  try {
    let calls = 0;
    const fetcher = async (_url, init) => {
      calls++;
      const body = JSON.parse(init.body);
      const all = [body.origin, ...body.intermediates, body.destination].map((w) => w.address);
      if (all.includes('nowhere')) return { ok: false };
      const loc = (i) => ({ latLng: { latitude: i, longitude: -i } });
      return { ok: true, json: async () => ({ routes: [{ polyline: { encodedPolyline: 'abc' }, legs: all.slice(1).map((_, i) => ({ startLocation: loc(i), endLocation: loc(i + 1) })) }] }) };
    };
    const run = [{ key: 's1', address: 'one' }, { key: 's2', address: 'two' }];
    const first = await runGeometry({ address: 'base' }, run, { fetcher, key: 'k' });
    equal(first.points.s2.lat, 2);
    await runGeometry({ address: 'base' }, run, { fetcher, key: 'k' });
    equal(calls, 1);
    const bad = await runGeometry({ address: 'base' }, [...run, { key: 's3', address: 'nowhere' }], { fetcher, key: 'k' });
    equal(bad.unplaced.join(), 's3');
    assert(bad.points.s1 && bad.points.s2);
    equal((await runGeometry({ address: 'base' }, run, { fetcher, key: '' })).paths.length, 0);
  } finally { done(); }
});

test('an empty or impossible stored position is ignored, and a stop saved without one holds none', async () => {
  equal(JSON.stringify(storedPosition(0, 0)), '{}');
  equal(JSON.stringify(storedPosition(null, null)), '{}');
  equal(storedPosition('43.84', '-79.08').lat, 43.84);
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    const j = await createJob({ type: 'delivery', customerName: 'No Pin', address: '1 A St', jobDate: '2030-01-07', source: 'manual', lat: null, lng: '' });
    const { rows } = await query('SELECT lat, lng FROM jobs WHERE id = $1', [j.id]);
    equal(rows[0].lat, null);
    equal(rows[0].lng, null);
  } finally { done(); }
});

test('departure time is only ever a moment still to come, on Toronto clocks', () => {
  const now = new Date('2030-01-07T15:00:00Z');
  equal(departureTime('2030-01-07', { today: '2030-01-07', now }), null);
  equal(departureTime('2030-01-07', { today: '2030-01-07', now, afterMinutes: 25 }), '2030-01-07T15:25:00.000Z');
  equal(departureTime('2030-01-09', { today: '2030-01-07', now }), '2030-01-09T14:00:00.000Z');
  equal(departureTime('2030-07-09', { today: '2030-01-07', now }), '2030-07-09T13:00:00.000Z');
  equal(departureTime('2030-01-01', { today: '2030-01-07', now }), null);
});

test('drive times ask for traffic, and fall back to plain times rather than guessing', async () => {
  const real = globalThis.fetch;
  const key = process.env.GOOGLE_MAPS_SERVER_KEY;
  process.env.GOOGLE_MAPS_SERVER_KEY = 'k';
  const asked = [];
  let refuseTraffic = false;
  globalThis.fetch = async (_u, init) => {
    const body = JSON.parse(init.body);
    asked.push(body.routingPreference || 'plain');
    if (refuseTraffic && body.routingPreference) return { ok: false };
    const rows = body.origins.flatMap((_, i) => body.destinations.map((__, j) => ({ originIndex: i, destinationIndex: j, duration: '600s', distanceMeters: 5000, condition: 'ROUTE_EXISTS' })));
    return { ok: true, json: async () => rows };
  };
  try {
    const stops = [{ id: 1, address: '1 A St', city: 'Ajax' }];
    equal((await planRoute(stops, 'warehouse')).traffic, true);
    refuseTraffic = true;
    const p = await planRoute(stops, 'warehouse');
    equal(p.traffic, false);
    equal(p.source, 'google');
    equal(asked.join(), 'TRAFFIC_AWARE,TRAFFIC_AWARE,plain');
  } finally {
    globalThis.fetch = real;
    if (key === undefined) delete process.env.GOOGLE_MAPS_SERVER_KEY; else process.env.GOOGLE_MAPS_SERVER_KEY = key;
  }
});

