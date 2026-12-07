// A day's runs, in driving order, ready to draw. One run per driver who owns stops (the second crew
// member rides it), plus the unassigned stops, so nobody has to find out from an address list that a
// stop was sitting on their way.
import { query } from './db';
import { ensureJobSchema } from './jobs';
import { ROUTE_BASES } from './constants';
import { runGeometry } from './route-geometry';

const hm = (t) => (t ? String(t).slice(0, 5) : null);
const join = (...x) => x.filter((v) => v && String(v).trim()).join(', ');
// A stored position is only believed if it is somewhere in Canada. A job saved without one can
// hold 0,0 (an empty value read as a number), which is a point in the Atlantic.
export function storedPosition(lat, lng) {
  const a = lat == null || lat === '' ? NaN : Number(lat);
  const o = lng == null || lng === '' ? NaN : Number(lng);
  return a > 41 && a < 84 && o > -142 && o < -52 ? { lat: a, lng: o } : {};
}

// `userId`: only the runs this person drives or rides on (the driver app).
export async function dayRoutes(date, { userId = null } = {}, deps = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return { date, runs: [] };
  await ensureJobSchema();
  const { rows } = await query(
    `SELECT j.id, j.status, j.seq, j.driver_id, j.driver2_id, j.customer_name, j.address, j.city, j.postal,
            j.lat, j.lng, j.pickup_address, j.pickup_city, j.pickup_postal, j.window_start, j.window_end,
            c.name AS client_name,
            COALESCE(u.name, u.email) AS driver_name, COALESCE(u2.name, u2.email) AS mate_name
       FROM jobs j
       LEFT JOIN clients c ON c.id = j.client_id
       LEFT JOIN users u ON u.id = j.driver_id
       LEFT JOIN users u2 ON u2.id = j.driver2_id
      WHERE j.job_date = $1 AND j.status <> 'cancelled'
        AND ($2::int IS NULL OR j.driver_id = $2 OR j.driver2_id = $2)
      ORDER BY j.driver_id NULLS LAST, j.seq NULLS LAST, j.window_start NULLS LAST, j.id`,
    [date, userId ? Number(userId) : null]);

  const byOwner = new Map();
  for (const r of rows) {
    const k = r.driver_id || 0;
    if (!byOwner.has(k)) byOwner.set(k, []);
    byOwner.get(k).push(r);
  }

  const runs = [];
  for (const [owner, jobs] of byOwner) {
    const cda = jobs.some((r) => /canadian discount/i.test(r.client_name || ''));
    const base = ROUTE_BASES.find((b) => b.key === (cda ? 'cda' : 'warehouse')) || ROUTE_BASES[0];
    const waypoints = [];
    for (const r of jobs) {
      if (r.pickup_address) waypoints.push({ key: `p${r.id}`, address: join(r.pickup_address, r.pickup_city, r.pickup_postal, 'Canada') });
      waypoints.push({
        key: `s${r.id}`, address: join(r.address, r.city, r.postal, 'Canada'),
        // A stored position belongs to the drop address (captured by the address search).
        ...storedPosition(r.lat, r.lng)
      });
    }
    // Unassigned stops are places, not a route: no line is drawn between them.
    const geo = await runGeometry({ address: base.address }, waypoints, deps);
    const crew = [...new Set(jobs.flatMap((r) => [r.driver_name, r.mate_name]).filter(Boolean))];
    runs.push({
      driverId: owner || null,
      name: owner ? crew.join(' + ') || 'Driver' : 'Not assigned',
      base: { name: base.name, ...(geo.start || {}) },
      paths: owner ? geo.paths : [],
      stops: jobs.map((r) => ({
        id: r.id, status: r.status, name: r.customer_name || r.address, address: join(r.address, r.city, r.postal),
        city: r.city, windowStart: hm(r.window_start), windowEnd: hm(r.window_end),
        at: geo.points[`s${r.id}`] || null,
        pickupAt: r.pickup_address ? geo.points[`p${r.id}`] || null : null,
        pickupAddress: r.pickup_address ? join(r.pickup_address, r.pickup_city) : null
      }))
    });
  }
  return { date, runs };
}
