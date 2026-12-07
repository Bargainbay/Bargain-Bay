// The road line of a run, and where each stop is, for drawing it on a map.
//
// Asked of Google's Routes API with the server key, by address (or by the stored position when a
// stop has one). One answer covers the whole run, and it is remembered until the run changes, so a
// screen refreshing every few seconds costs nothing. With no key, or an address Google cannot
// drive to, the stops it can place are still returned and the others are named.
import { createHash } from 'node:crypto';
import { getSetting, setSetting } from './settings';

const URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const CACHE_KEY = 'route_geo_cache';
const CACHE_MAX = 60;
const PER_CALL = 26;           // 25 intermediates plus the destination
const TIMEOUT_MS = 12000;
const FAILED_TTL_MS = 10 * 60 * 1000;

const memory = new Map();      // survives between requests on one server instance

const waypoint = (p) => (Number.isFinite(p.lat) && Number.isFinite(p.lng)
  ? { location: { latLng: { latitude: p.lat, longitude: p.lng } } }
  : { address: p.address });
const latLng = (l) => (l?.latLng ? { lat: l.latLng.latitude, lng: l.latLng.longitude } : null);

async function ask(points, { fetcher, key }) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetcher(URL, {
      method: 'POST', signal: ctl.signal,
      headers: {
        'content-type': 'application/json', 'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': 'routes.polyline.encodedPolyline,routes.legs.startLocation,routes.legs.endLocation'
      },
      body: JSON.stringify({
        origin: waypoint(points[0]),
        destination: waypoint(points[points.length - 1]),
        intermediates: points.slice(1, -1).map(waypoint),
        travelMode: 'DRIVE'
      })
    });
    if (!res.ok) return null;
    const route = (await res.json())?.routes?.[0];
    if (!route?.legs?.length || route.legs.length !== points.length - 1) return null;
    return {
      path: route.polyline?.encodedPolyline || '',
      at: [latLng(route.legs[0].startLocation), ...route.legs.map((l) => latLng(l.endLocation))]
    };
  } catch { return null; } finally { clearTimeout(timer); }
}

// `start` {address} and `waypoints` [{ key, address, lat?, lng? }] in driving order.
// → { points: { key: {lat,lng} }, start: {lat,lng}|null, paths: [encoded], unplaced: [key] }
async function compute(start, waypoints, deps) {
  const out = { points: {}, start: null, paths: [], unplaced: [] };
  let list = waypoints;
  const draw = async () => {
    const all = [start, ...list];
    const paths = [];
    for (let i = 0; i < all.length - 1; i += PER_CALL) {
      const chunk = all.slice(i, i + PER_CALL + 1);
      const r = await ask(chunk, deps);
      if (!r) return false;
      paths.push(r.path);
      if (i === 0) out.start = r.at[0];
      chunk.slice(1).forEach((p, n) => { if (r.at[n + 1]) out.points[p.key] = r.at[n + 1]; });
    }
    out.paths = paths;
    return true;
  };
  if (!list.length) return out;
  if (await draw()) return out;
  // One bad address fails the whole request: find which, then draw the rest.
  const good = [];
  for (let p of list) {
    let r = await ask([start, p], deps);
    // A stored position Google cannot drive to: try the written address instead.
    if (!r && p.lat != null) { p = { key: p.key, address: p.address }; r = await ask([start, p], deps); }
    if (r) { good.push(p); if (r.at[1]) out.points[p.key] = r.at[1]; out.start = out.start || r.at[0]; } else out.unplaced.push(p.key);
  }
  list = good;
  if (list.length) await draw();
  return out;
}

export async function runGeometry(start, waypoints, { fetcher = fetch, key = process.env.GOOGLE_MAPS_SERVER_KEY, now = Date.now() } = {}) {
  // Positions we already hold need nobody's help.
  const known = {};
  for (const p of waypoints) if (Number.isFinite(p.lat) && Number.isFinite(p.lng)) known[p.key] = { lat: p.lat, lng: p.lng };
  const fallback = { points: known, start: null, paths: [], unplaced: waypoints.filter((p) => !known[p.key]).map((p) => p.key) };
  if (!key || !waypoints.length) return fallback;

  const id = createHash('sha1').update(JSON.stringify([start.address, waypoints.map((p) => [p.key, p.address, p.lat ?? null, p.lng ?? null])])).digest('hex');
  const fresh = (e) => e && (e.ok || now - e.at < FAILED_TTL_MS);
  let hit = memory.get(id);
  if (!fresh(hit)) {
    const stored = ((await getSetting(CACHE_KEY, {})) || {})[id];
    if (fresh(stored)) { hit = stored; memory.set(id, stored); }
  }
  if (fresh(hit)) return hit.data;

  const data = await compute(start, waypoints, { fetcher, key });
  const ok = data.paths.length > 0;
  if (!ok) data.points = { ...known, ...data.points };
  const entry = { at: now, ok, data };
  memory.set(id, entry);
  if (memory.size > CACHE_MAX * 2) memory.delete(memory.keys().next().value);
  try {
    const all = { ...((await getSetting(CACHE_KEY, {})) || {}), [id]: entry };
    const keep = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, CACHE_MAX);
    await setSetting(CACHE_KEY, Object.fromEntries(keep));
  } catch (e) { console.error('route cache write failed (ignored):', e.message); }
  return data;
}
