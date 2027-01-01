// Put a day's stops in driving order, starting from a base.
//
// OPEN path, not a loop: the van leaves the base and ends wherever the last
// stop is. Travel times come from Google's Routes API (computeRouteMatrix, by
// address — no geocoding step, no stored coordinates needed). With no
// GOOGLE_MAPS_SERVER_KEY or a failed call it falls back to straight-line
// distance between city centres and SAYS SO in `source: 'approx'` — an
// approximate order labelled as one beats no order, but it must never pass for
// a real one. A stop in a city we cannot place goes to the END and is reported
// in `unplaced`, never guessed.
//
// A promise to a customer outranks the shortest route: the order is the shortest one that keeps
// every delivery window it can (lib/route-order), and names any it cannot.
import { query, withTransaction } from './db';
import { createJob, resequence } from './jobs';
import { ROUTE_BASES, torontoToday } from './constants';
import { bestOrder, scoreOrder, SERVICE_MINUTES } from './route-order';

const TIMEOUT_MS = 12000;
const MAX_STOPS = 24;       // computeRouteMatrix allows 25 origins/destinations; one is the base

// City centres, for the keyless fallback only.
const CITY_XY = {
  kitchener: [43.4516, -80.4925], waterloo: [43.4643, -80.5204], cambridge: [43.3616, -80.3144],
  guelph: [43.5448, -80.2482], 'new hamburg': [43.3796, -80.7066], baden: [43.4, -80.6667],
  breslau: [43.4725, -80.4206], branchton: [43.3667, -80.3667], elmira: [43.6, -80.55],
  'st jacobs': [43.5333, -80.55], 'st. jacobs': [43.5333, -80.55], conestogo: [43.5333, -80.5],
  hespeler: [43.4, -80.3167], ayr: [43.2833, -80.45], paris: [43.1944, -80.3844],
  stratford: [43.37, -81.0], woodstock: [43.1306, -80.7467], brantford: [43.1394, -80.2644],
  fergus: [43.7, -80.3667], elora: [43.6833, -80.4333], milton: [43.5183, -79.8774],
  burlington: [43.3255, -79.799], hamilton: [43.2557, -79.8711], oakville: [43.4675, -79.6877],
  mississauga: [43.589, -79.6441], brampton: [43.7315, -79.7624], toronto: [43.6532, -79.3832],
  pickering: [43.8384, -79.0868], ajax: [43.8509, -79.0204], whitby: [43.8975, -78.9429],
  oshawa: [43.8971, -78.8658], markham: [43.8561, -79.337], vaughan: [43.8361, -79.4983],
  'north york': [43.7615, -79.4111], scarborough: [43.7764, -79.2318], etobicoke: [43.6205, -79.5132],
  'east york': [43.6913, -79.3327], thornhill: [43.8156, -79.4241], 'richmond hill': [43.8828, -79.4403],
  newmarket: [44.0592, -79.4613], aurora: [44.0065, -79.4504], courtice: [43.9162, -78.7872],
  bowmanville: [43.9127, -78.688], stouffville: [43.9708, -79.2442], 'maple': [43.8563, -79.5085],
  woodbridge: [43.7757, -79.5971], concord: [43.8003, -79.4833], uxbridge: [44.109, -79.1205]
};
const cityKey = (c) => String(c || '').toLowerCase().replace(/,.*$/, '').replace(/\s+/g, ' ').trim();
const xyOf = (city) => CITY_XY[cityKey(city)] || null;
function haversineKm(a, b) {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b[0] - a[0]), dLng = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

const fullAddress = (s) => [s.address, s.city, s.postal, 'Canada'].filter((x) => x && String(x).trim()).join(', ');

// When the van sets off, as Google wants it. It only takes a moment still to come: today that is
// "now" (leave it out) or a later minute; another day, that morning at `minutes` Toronto time.
export function departureTime(date, { today = torontoToday(), now = new Date(), minutes = 540, afterMinutes = 0 } = {}) {
  if (date === today) return afterMinutes > 0 ? new Date(now.getTime() + afterMinutes * 60000).toISOString() : null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || date < today) return null;
  // Toronto's offset that day, read at midday so a clock change overnight cannot confuse it.
  const noon = new Date(`${date}T12:00:00Z`);
  const hour = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(noon));
  return new Date(Date.parse(`${date}T00:00:00Z`) + (minutes + (12 - hour) * 60) * 60000).toISOString();
}

// Returns { cost[i][j], km[i][j], min[i][j], source, traffic } over [base, ...stops], or null.
// Drive times include traffic (live now, or Google's forecast for `departAt`). If that cannot be
// had, plain drive times are asked for rather than falling back to straight lines.
async function googleMatrix(addresses, departAt = null) {
  return (await askMatrix(addresses, { traffic: true, departAt })) || askMatrix(addresses, { traffic: false });
}

async function askMatrix(addresses, { traffic, departAt }) {
  const key = process.env.GOOGLE_MAPS_SERVER_KEY;
  if (!key) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const wp = addresses.map((a) => ({ waypoint: { address: a } }));
    const res = await fetch('https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix', {
      method: 'POST', signal: ctl.signal,
      headers: {
        'content-type': 'application/json', 'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': 'originIndex,destinationIndex,duration,distanceMeters,condition'
      },
      body: JSON.stringify({
        origins: wp, destinations: wp, travelMode: 'DRIVE',
        ...(traffic ? { routingPreference: 'TRAFFIC_AWARE', ...(departAt ? { departureTime: departAt } : {}) } : {})
      })
    });
    if (!res.ok) return null;
    const rows = await res.json();
    const n = addresses.length;
    const cost = Array.from({ length: n }, () => Array(n).fill(null));
    const km = Array.from({ length: n }, () => Array(n).fill(null));
    const min = Array.from({ length: n }, () => Array(n).fill(null));
    for (const r of Array.isArray(rows) ? rows : []) {
      if (r.condition && r.condition !== 'ROUTE_EXISTS') continue;
      const secs = parseInt(String(r.duration || '').replace('s', ''), 10);
      if (!Number.isFinite(secs)) continue;
      cost[r.originIndex][r.destinationIndex] = secs;
      min[r.originIndex][r.destinationIndex] = secs / 60;
      km[r.originIndex][r.destinationIndex] = (r.distanceMeters || 0) / 1000;
    }
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i === j) { cost[i][j] = 0; km[i][j] = 0; min[i][j] = 0; }
    return { cost, km, min, source: 'google', traffic };
  } catch { return null; } finally { clearTimeout(timer); }
}

// Minutes from one address to one other, for arrival estimates: ONE billed element, where
// planRoute asks for the whole square (four for a single stop). Null when Google cannot say.
export async function pairMinutes(from, to, { fetcher = fetch, key = process.env.GOOGLE_MAPS_SERVER_KEY } = {}) {
  if (!key) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetcher('https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix', {
      method: 'POST', signal: ctl.signal,
      headers: { 'content-type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'duration,condition' },
      body: JSON.stringify({
        origins: [{ waypoint: { address: from } }], destinations: [{ waypoint: { address: to } }],
        travelMode: 'DRIVE', routingPreference: 'TRAFFIC_AWARE'
      })
    });
    if (!res.ok) return null;
    const r = (await res.json())?.[0];
    if (r?.condition && r.condition !== 'ROUTE_EXISTS') return null;
    const secs = parseInt(String(r?.duration || '').replace('s', ''), 10);
    return Number.isFinite(secs) ? Math.round(secs / 60) : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

function approxMatrix(points) {
  const n = points.length;
  const km = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : haversineKm(points[i], points[j]) * 1.3)));
  const min = km.map((r) => r.map((d) => (d / 60) * 60));
  return { cost: km, km, min, source: 'approx' };
}

// stops: [{ id, address, city, postal, windowStart, windowEnd }]
// `endKey` (optional) is a base the run finishes at; it is not a stop, it only
// shapes the order. Each leg also carries `baseKm`, the driving distance from the
// START, which is what the rate sheet zones are measured from. `start` (optional)
// starts the run somewhere other than a base: where the van already is.
export async function planRoute(stops, baseKey = 'cda', firstId = null, { endKey = null, start = null, startMinute = 540, serviceMinutes = SERVICE_MINUTES, departAt = null } = {}) {
  const base = start || ROUTE_BASES.find((b) => b.key === baseKey) || ROUTE_BASES[0];
  const endBase = endKey ? ROUTE_BASES.find((b) => b.key === endKey) || null : null;
  const list = (stops || []).slice(0, MAX_STOPS);
  if (!list.length) return { base, order: [], legs: [], totalKm: 0, totalMin: 0, source: null, unplaced: [], late: [] };

  let m = await googleMatrix([base.address, ...list.map(fullAddress), ...(endBase ? [endBase.address] : [])], departAt);
  // An address Google cannot drive to has no row at all: leave it out rather than guess.
  let unplaced = m ? list.filter((_, i) => m.min[0][i + 1] == null).map((s) => s.id) : [];
  if (m && unplaced.length === list.length) m = null;
  if (!m) {
    const pts = [xyOf(base.city), ...list.map((s) => xyOf(s.city)), ...(endBase ? [xyOf(endBase.city)] : [])];
    const placed = list.map((_, i) => !!pts[i + 1]);
    unplaced = list.filter((_, i) => !placed[i]).map((s) => s.id);
    m = approxMatrix(pts.map((p) => p || xyOf(base.city) || [43.45, -80.49]));
  }
  const endIdx = endBase ? list.length + 1 : null;

  // A stop pinned first (the big load that has to go on the truck first, say) is
  // placed before anything else, and the rest is routed on from there.
  const pin = firstId == null ? 0 : list.findIndex((s) => String(s.id) === String(firstId)) + 1;
  const nodes = list.map((_, i) => i + 1).filter((i) => !unplaced.includes(list[i - 1].id));
  const options = { startMinute, serviceMinutes, end: endIdx };
  const seq = bestOrder(m.min, list, nodes, options, nodes.includes(pin) ? pin : null);
  const late = scoreOrder(seq, m.min, list, options).late.map((l) => ({ id: list[l.node - 1].id, minutes: l.minutes }));

  const legs = []; let prev = 0, totalKm = 0, totalMin = 0;
  for (const i of seq) {
    const km = m.km[prev][i] ?? 0, min = m.min[prev][i] ?? 0;
    legs.push({ id: list[i - 1].id, km: Math.round(km * 10) / 10, min: Math.round(min), baseKm: m.km[0][i] == null ? null : Math.round(m.km[0][i] * 10) / 10 });
    totalKm += km; totalMin += min; prev = i;
  }
  const order = [...seq.map((i) => list[i - 1].id), ...unplaced];
  let endLeg = null;
  if (endBase && seq.length) endLeg = { km: Math.round((m.km[prev][endIdx] ?? 0) * 10) / 10, min: Math.round(m.min[prev][endIdx] ?? 0) };
  return { base, endBase, order, legs, endLeg, totalKm: Math.round(totalKm * 10) / 10, totalMin: Math.round(totalMin), source: m.source, traffic: !!m.traffic, unplaced, late };
}

const hm = (t) => (t ? String(t).slice(0, 5) : null);
const asStop = (r) => ({ id: r.id, address: r.address, city: r.city, postal: r.postal, windowStart: hm(r.window_start), windowEnd: hm(r.window_end), name: r.customer_name });
const torontoMinutes = (now = new Date()) => {
  const [h, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now).split(':').map(Number);
  return h * 60 + m;
};

// Plan and SAVE the order for a set of stops. Writes `seq` and nothing else.
export async function routeJobs(jobIds, baseKey = 'cda', firstId = null) {
  const ids = (jobIds || []).map(Number).filter(Number.isFinite);
  if (!ids.length) return { order: [], legs: [] };
  const { rows } = await query(
    `SELECT id, address, city, postal, window_start, window_end, customer_name, to_char(job_date, 'YYYY-MM-DD') AS day FROM jobs
      WHERE id = ANY($1::int[]) AND status NOT IN ('done','failed','cancelled')`, [ids]);
  const plan = await planRoute(rows.map(asStop), baseKey === 'auto' ? 'warehouse' : baseKey, firstId, { departAt: departureTime(rows[0]?.day) });
  if (plan.order.length) {
    await withTransaction(async (client) => {
      for (let i = 0; i < plan.order.length; i++) await client.query('UPDATE jobs SET seq = $2 WHERE id = $1', [plan.order[i], i + 1]);
    });
  }
  return plan;
}

// Optimize one driver's run for a day (or the unassigned column).
//
// What is already finished stays where it was. The stop the van is at, or driving to, stays next.
// The rest is ordered from where the van actually is: that stop, else the last one finished, else
// the base it starts from ('auto': CDA's depot for a CDA run, otherwise the warehouse). The new
// numbers carry on after the finished ones.
//
// A second crew member rides somebody else's run, so asking for "their" route optimizes that run.
// `dryRun` works the order out and saves nothing.
export async function routeDay(date, driverId, baseKey = 'auto', firstId = null, { now = new Date(), dryRun = false } = {}) {
  let owner = driverId ? Number(driverId) : null;
  const read = async () => (await query(
    `SELECT j.id, j.type, j.status, j.seq, j.address, j.city, j.postal, j.window_start, j.window_end, j.customer_name,
            j.time_out, c.name AS client_name
       FROM jobs j LEFT JOIN clients c ON c.id = j.client_id
      WHERE j.job_date = $1 AND j.driver_id IS NOT DISTINCT FROM $2 AND j.status <> 'cancelled'
      ORDER BY j.seq NULLS LAST, j.window_start NULLS LAST, j.id`, [date, owner])).rows;
  const isOpen = (r) => !['done', 'failed'].includes(r.status);
  let rows = await read();
  if (owner && !rows.some(isOpen)) {
    const { rows: riding } = await query(
      `SELECT driver_id FROM jobs WHERE job_date = $1 AND driver2_id = $2 AND driver_id IS NOT NULL
          AND status NOT IN ('done','failed','cancelled') LIMIT 1`, [date, owner]);
    if (riding[0]) { owner = riding[0].driver_id; rows = await read(); }
  }
  const open = rows.filter(isOpen);
  if (!open.length) return { order: [], legs: [], late: [], names: {}, driverId: owner };
  const closed = rows.filter((r) => !isOpen(r));

  const current = open.find((r) => r.status === 'arrived') || open.find((r) => r.status === 'on_the_way') || null;
  const lastDone = [...closed].sort((a, b) => new Date(a.time_out || 0) - new Date(b.time_out || 0) || (a.seq || 0) - (b.seq || 0)).pop() || null;
  const from = current || lastDone;
  const auto = rows.some((r) => /canadian discount/i.test(r.client_name || '')) ? 'cda' : 'warehouse';
  const key = baseKey === 'auto' || !baseKey ? auto : baseKey;
  const start = from ? { name: from.customer_name || from.address, address: fullAddress(from), city: from.city } : null;
  const today = date === torontoToday();

  // Two kinds of stop have a fixed place: "Return to base" ends the run, and loading at the base
  // ("Head to base first") begins it.
  const homeward = open.filter((r) => r !== current && r.type === 'return_to_base');
  const loading = !current && open.find((r) => r.type === 'pickup'
    && ROUTE_BASES.some((b) => String(r.address || '').toLowerCase().startsWith(b.street.toLowerCase())));
  const movable = open.filter((r) => r !== current && r.type !== 'return_to_base');
  const plan = await planRoute(movable.map(asStop), key, current ? null : (loading ? loading.id : firstId), {
    start,
    startMinute: today ? torontoMinutes(now) + (current ? SERVICE_MINUTES : 0) : 540,
    departAt: departureTime(date, { now, afterMinutes: current ? SERVICE_MINUTES : 0 })
  });
  // Anything past the most one request can order stays on the run, after the ordered ones.
  const beyond = movable.map((r) => r.id).filter((id) => !plan.order.includes(id));
  const order = [...(current ? [current.id] : []), ...plan.order, ...beyond, ...homeward.map((r) => r.id)];
  const after = Math.max(closed.length, ...closed.map((r) => r.seq || 0));
  if (!dryRun) await withTransaction(async (client) => {
    // Finished stops with no number get one, so the new numbers are unambiguously after them.
    let n = 0;
    for (const r of closed) { n = r.seq || n + 1; if (!r.seq) await client.query('UPDATE jobs SET seq = $2 WHERE id = $1', [r.id, n]); }
    for (let i = 0; i < order.length; i++) await client.query('UPDATE jobs SET seq = $2 WHERE id = $1', [order[i], after + i + 1]);
  });
  const names = Object.fromEntries(open.map((r) => [r.id, r.customer_name || r.address]));
  return { ...plan, order, names, beyond, driverId: owner, startedFrom: start?.name || plan.base.name };
}

// "Head to base first": put the base on a driver's day as their first stop (a
// pickup, billed to nobody), so the crew starts by loading there. One per day
// per driver per base — pressing it twice returns the stop already there.
export async function addBaseStop(date, driverId, baseKey = 'cda', by) {
  const base = ROUTE_BASES.find((b) => b.key === baseKey) || ROUTE_BASES[0];
  const drv = driverId ? Number(driverId) : null;
  const { rows: open } = await query(
    `SELECT id, job_number, type, seq, driver2_id FROM jobs
      WHERE job_date = $1 AND driver_id IS NOT DISTINCT FROM $2
        AND status NOT IN ('done','failed','cancelled') ORDER BY seq NULLS LAST, id`, [date, drv]);
  const street = base.street || base.address;
  const { rows: have } = await query(
    `SELECT id, job_number FROM jobs WHERE job_date = $1 AND driver_id IS NOT DISTINCT FROM $2 AND type = 'pickup'
        AND status NOT IN ('cancelled') AND lower(address) LIKE lower($3) LIMIT 1`, [date, drv, `${street}%`]);
  if (have[0]) return { existed: true, job: { id: have[0].id, jobNumber: have[0].job_number } };

  let clientId = null;
  if (base.clientLike) {
    const { rows: c } = await query('SELECT id FROM clients WHERE name ILIKE $1 ORDER BY id LIMIT 1', [`${base.clientLike}%`]);
    clientId = c[0]?.id || null;
  }
  const job = await createJob({
    type: 'pickup', clientId, customerName: base.name, address: street, city: base.city, postal: base.postal || '',
    jobDate: date, driverId: drv, driver2Id: open.find((o) => o.driver2_id)?.driver2_id || null,
    notes: `Head to ${base.name} first and load before the first stop.`,
    items: [{ description: `Load at ${base.name}` }], source: 'manual', createdBy: by
  });
  await resequence(drv, date, [job.id, ...open.map((o) => o.id)], by);
  return { existed: false, job: { id: job.id, jobNumber: job.jobNumber } };
}
