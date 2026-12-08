// The Manager's operations questions, from the records: plan a day, rescue a late
// truck, which doors nobody has asked about, the photos for a damage argument,
// who fixes what, and what fixed it last time.
//
// Two tools, not six. `ops_insight` only ever READS. `ops_record` writes and is
// gated: read back, then run on his yes. A plan is applied exactly as it was
// proposed (the runs travel in the input), through assignJob and resequence so
// the board's own rules hold. Nothing here messages a customer.
import { query, hasDb } from './db';
import { ensureJobSchema, assignJob, resequence, updateJob, noteJobEvent, normalizeCrew } from './jobs';
import { torontoToday, formatPhone, publicSku, ROUTE_BASES, SERVICE_EMAIL } from './constants';
import { SITE_URL } from './site';
import { planRoute } from './route-plan';
import { toMinutes, SERVICE_MINUTES } from './route-order';

const REPORTS = ['plan_day', 'late_rescue', 'door_check', 'damage_check', 'tech_match', 'fix_memory'];
const ACTIONS = ['apply_plan', 'access', 'fix', 'email_photos'];

const str = (description) => ({ type: 'string', description });
const numb = (description) => ({ type: 'number', description });
const pick = (values, description) => ({ type: 'string', enum: values, description });
const S = (properties, required) => ({ type: 'object', properties, required });
const RUNS = {
  type: 'array', description: 'apply_plan: pass the `apply.runs` of the proposal unchanged unless he changed it.',
  items: S({ driver: str(''), second: str('Second person, only if one rides along.'), stops: { type: 'array', items: { type: 'string' }, description: 'Stop numbers, first first.' } }, ['driver', 'stops'])
};

export const TOOLS_OPSQ = [
  {
    name: 'ops_insight',
    description: 'Read only. plan_day: crews and stop order for a date. late_rescue: a truck is late, promises at risk, new order, draft texts (nothing sent). door_check: big units with no stairs/door info. damage_check: photos before and after for a stop or unit. tech_match: who fixes what. fix_memory: last time this model or fault.',
    input_schema: S({
      report: pick(REPORTS, ''), date: str('YYYY-MM-DD. plan_day and late_rescue.'),
      crews: { type: 'array', items: { type: 'string' }, description: 'plan_day: who is working, e.g. "Ruban + Ardy".' },
      driver: str('late_rescue: whose truck.'), delay_minutes: numb('late_rescue: how far behind, if he said.'),
      days: numb('door_check: days ahead (7). tech_match: days back (365).'),
      job_number: str('damage_check.'), sku: str('damage_check.'),
      appliance: str('tech_match, fix_memory: e.g. fridge.'), model: str('fix_memory.'), symptom: str('fix_memory.')
    }, ['report'])
  },
  {
    name: 'ops_record',
    description: 'Writes, after his yes. apply_plan: put a proposed day plan on the board. access: record stairs and door width for a stop. fix: remember what fixed a fault. email_photos: email HIM the photo links for a stop or unit.',
    input_schema: S({
      action: pick(ACTIONS, ''), date: str('apply_plan.'), runs: RUNS,
      job_number: str('access, email_photos.'), sku: str('email_photos.'),
      stairs: numb('Number of steps, 0 for none.'), door_width_inches: numb('Narrowest doorway.'), note: str('access.'),
      model: str('fix.'), appliance: str('fix.'), symptom: str('fix.'), fix: str('What fixed it.'), parts: str('Parts used.'), ticket: str('SC- number, if any.')
    }, ['action'])
  }
];

export const NAMES_OPSQ = new Set(TOOLS_OPSQ.map((t) => t.name));
export const GATED_OPSQ = new Set(['ops_record']);

const BY = { email: SERVICE_EMAIL, name: 'Manager (on the owner\'s instruction)' };
const CLOSED = ['done', 'failed', 'cancelled'];
const UNDERWAY = ['arrived', 'on_the_way'];
const MAX_ROWS = 8;

const text = (v) => String(v ?? '').trim();
const words = (s) => text(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const plural = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;
const given = (v) => v !== undefined && v !== null && v !== '';
const no = (error) => ({ error });
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(text(d)) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`));
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const hm = (t) => (t ? String(t).slice(0, 5) : null);
const clock = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.round(m) % 60).padStart(2, '0')}`;
const nowMinutes = (now) => toMinutes(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now));
// Headline, up to eight rows, what is missing, and anything else the answer carries.
const answer = (headline, rows = [], missing = [], extra = {}) => ({
  headline, rows: rows.slice(0, MAX_ROWS),
  ...(rows.length > MAX_ROWS ? { more: rows.length - MAX_ROWS } : {}),
  ...(missing.length ? { missing } : {}), ...extra
});

async function ensureOpsSchema() {
  await ensureJobSchema();
  await query(`
    CREATE TABLE IF NOT EXISTS stop_access (
      job_id int PRIMARY KEY, stairs int, door_width numeric(5,1), note text,
      recorded_by text, recorded_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS appliance_fixes (
      id serial PRIMARY KEY, model text, appliance text, symptom text NOT NULL, fix text NOT NULL,
      parts text, ticket_id int, recorded_by text, recorded_at timestamptz NOT NULL DEFAULT now());
  `);
}

// ── Shared lookups ──────────────────────────────────────────────────────────
async function drivers() {
  const { rows } = await query('SELECT id, name FROM users WHERE is_driver = true ORDER BY name NULLS LAST, id');
  return rows.map((r) => ({ id: r.id, name: r.name || `driver ${r.id}` }));
}

// A name is matched as whole words, never guessed.
function oneDriver(list, said) {
  const w = words(said);
  if (!w.length) return no('Which driver?');
  let hit = list.filter((d) => words(d.name).join(' ') === w.join(' '));
  if (!hit.length) hit = list.filter((d) => { const have = new Set(words(d.name)); return w.every((x) => have.has(x)); });
  if (!hit.length) return no(`I do not have a driver called ${said}. I have ${list.map((d) => d.name).join(', ') || 'nobody'}.`);
  if (hit.length > 1) return no(`More than one driver matches ${said}: ${hit.map((d) => d.name).join(', ')}. Which one?`);
  return { driver: hit[0] };
}

const STOP_COLS = `j.id, j.job_number, j.type, j.status, j.seq, j.driver_id, j.driver2_id, j.customer_name, j.phone,
  j.address, j.city, j.postal, j.window_start, j.window_end, j.order_id, j.client_id, j.notes,
  to_char(j.job_date, 'YYYY-MM-DD') AS day, c.name AS client_name`;

async function dayStops(date) {
  const { rows } = await query(
    `SELECT ${STOP_COLS} FROM jobs j LEFT JOIN clients c ON c.id = j.client_id
      WHERE j.job_date = $1::date AND j.status <> 'cancelled'
      ORDER BY j.seq NULLS LAST, j.window_start NULLS LAST, j.id`, [date]);
  return rows.map((r) => ({ ...r, windowStart: hm(r.window_start), windowEnd: hm(r.window_end) }));
}

const windowWords = (s) => (s.windowStart && s.windowEnd ? `${s.windowStart}-${s.windowEnd}` : 'no window');
const stopWords = (s) => `${s.job_number} ${s.customer_name || s.address || ''}`.trim();
// One window ends before the other starts, so that stop has to come first.
const mustPrecede = (a, b) => !!(a.windowEnd && b.windowStart && toMinutes(a.windowEnd) <= toMinutes(b.windowStart));

// Keep the routed order wherever the promises allow it, and nowhere else.
function honourWindows(stops) {
  const left = [...stops], out = [];
  while (left.length) {
    const i = left.findIndex((s) => !left.some((o) => o !== s && mustPrecede(o, s)));
    out.push(...left.splice(i < 0 ? 0 : i, 1));
  }
  return out;
}

const place = (s) => ({ name: s.customer_name || s.address, address: [s.address, s.city, s.postal, 'Canada'].filter(Boolean).join(', '), city: s.city });
const routeStop = (s) => ({ id: s.id, address: s.address, city: s.city, postal: s.postal, windowStart: s.windowStart, windowEnd: s.windowEnd });
const baseFor = (stops) => (stops.some((s) => /canadian discount/i.test(s.client_name || '')) ? 'cda' : 'warehouse');

async function routedOrder(stops, { start, baseKey, startMinute }) {
  if (stops.length < 2) return stops;
  const plan = await planRoute(stops.map(routeStop), baseKey, null, { start, startMinute });
  const by = new Map(stops.map((s) => [s.id, s]));
  return honourWindows(plan.order.map((id) => by.get(id)).filter(Boolean));
}

// Arrival times down a run in the order given: driving, 25 minutes a stop, and
// waiting for a window to open.
async function timeline(stops, { start, baseKey, startMinute }) {
  let at = start, t = startMinute, rough = false, unplaced = 0;
  const out = [];
  for (const s of stops) {
    const plan = await planRoute([routeStop(s)], baseKey, null, { start: at });
    const leg = plan.legs[0];
    if (!leg) unplaced++;
    if (plan.source !== 'google') rough = true;
    t += leg ? leg.min : 30;
    const opens = toMinutes(s.windowStart), closes = toMinutes(s.windowEnd);
    if (opens != null && t < opens) t = opens;
    out.push({ stop: s, eta: t, late: closes != null && t > closes ? Math.round(t - closes) : 0, spare: closes == null ? null : Math.round(closes - t) });
    t += SERVICE_MINUTES;
    at = place(s);
  }
  return { out, rough, unplaced };
}

const roughNote = (rough, unplaced) => [
  ...(rough ? ['Drive times are rough straight-line estimates, not road or traffic times.'] : []),
  ...(unplaced ? [`I could not place ${plural(unplaced, 'address')}; I allowed 30 minutes of driving for each.`] : [])
];

// ── Plan a day ──────────────────────────────────────────────────────────────
const fsa = (p) => text(p).replace(/\s/g, '').slice(0, 3).toUpperCase();

async function planDay(input, ctx) {
  const today = torontoToday(ctx.now);
  const date = given(input.date) ? text(input.date) : addDays(today, 1);
  if (!isDate(date)) return no('Which date?');
  if (date < today) return no(`${date} has passed.`);
  const all = await dayStops(date);
  const open = all.filter((s) => !CLOSED.includes(s.status));
  const { rows: undated } = await query(`SELECT count(*)::int AS n FROM jobs WHERE job_date IS NULL AND status NOT IN ('done','failed','cancelled')`);
  const missing = undated[0].n ? [`${plural(undated[0].n, 'open stop')} with no date, left out.`] : [];
  if (!open.length) return answer(`Nothing open on ${date}.`, [], missing);

  const list = await drivers();
  const name = new Map(list.map((d) => [d.id, d.name]));
  const crews = new Map(); // driver id -> { driver, second, stops }
  const crew = (d) => { if (!crews.has(d.id)) crews.set(d.id, { driver: d, second: null, stops: [] }); return crews.get(d.id); };
  const riding = new Set();
  for (const said of Array.isArray(input.crews) ? input.crews : []) {
    const [one, two, three] = text(said).split(/\s*(?:\+|&|\band\b|\bwith\b)\s*/i).filter(Boolean);
    if (three) return no('A truck takes two people at most.');
    const a = oneDriver(list, one);
    if (a.error) return a;
    const c = crew(a.driver);
    if (two) {
      const b = oneDriver(list, two);
      if (b.error) return b;
      if (b.driver.id === a.driver.id) return no(`${a.driver.name} cannot ride with themselves.`);
      c.second = b.driver; riding.add(b.driver.id);
    }
  }
  for (const id of riding) if (crews.has(id)) return no(`${name.get(id)} is down as driving and as riding along. Which is it?`);
  const asked = crews.size > 0;
  // Whoever is already on a stop that day stays on it.
  for (const s of open) {
    if (!s.driver_id) continue;
    crew({ id: s.driver_id, name: name.get(s.driver_id) || `driver ${s.driver_id}` }).stops.push(s);
  }
  if (!crews.size) return no(`Nobody is on any stop for ${date}. Who is working? I have ${list.map((d) => d.name).join(', ') || 'no drivers'}.`);
  if (!asked) missing.push('You did not say who is working, so I used only the drivers already on that day.');

  const loose = open.filter((s) => !s.driver_id && s.type !== 'return_to_base')
    .sort((a, b) => (toMinutes(a.windowStart) ?? 1e9) - (toMinutes(b.windowStart) ?? 1e9) || a.id - b.id);
  for (const s of loose) {
    const score = (c) => c.stops.length * 2
      - (c.stops.some((o) => text(o.city).toLowerCase() === text(s.city).toLowerCase() && text(s.city)) ? 3 : 0)
      - (c.stops.some((o) => fsa(o.postal) && fsa(o.postal) === fsa(s.postal)) ? 2 : 0)
      + (s.windowStart ? c.stops.filter((o) => o.windowStart === s.windowStart).length : 0);
    [...crews.values()].sort((a, b) => score(a) - score(b))[0].stops.push(s);
  }

  const runs = [], rows = [];
  let rough = false, unplaced = 0, late = 0;
  for (const c of crews.values()) {
    if (!c.stops.length) { rows.push({ driver: c.driver.name, stops: 'nothing to give them' }); continue; }
    const baseKey = baseFor(c.stops);
    const underway = c.stops.filter((s) => UNDERWAY.includes(s.status));
    const home = c.stops.filter((s) => s.type === 'return_to_base' && !underway.includes(s));
    const rest = c.stops.filter((s) => !underway.includes(s) && !home.includes(s));
    const startMinute = 540;
    const ordered = [...underway, ...await routedOrder(rest, { baseKey, startMinute })];
    const t = await timeline(ordered, { baseKey, startMinute });
    rough ||= t.rough; unplaced += t.unplaced;
    const missed = t.out.filter((x) => x.late > 0);
    late += missed.length;
    const second = c.second?.name || (() => {
      const ids = new Set(c.stops.map((s) => s.driver2_id || 0));
      return ids.size === 1 && !ids.has(0) ? name.get([...ids][0]) : null;
    })();
    runs.push({ driver: c.driver.name, ...(second ? { second } : {}), stops: [...ordered, ...home].map((s) => s.job_number) });
    rows.push({
      driver: second ? `${c.driver.name} + ${second}` : c.driver.name,
      stops: t.out.map((x) => `${stopWords(x.stop)} (${windowWords(x.stop)}, about ${clock(x.eta)}${x.late ? `, ${x.late} min LATE` : ''})`).join('; '),
      ...(missed.length ? { atRisk: missed.map((x) => x.stop.job_number) } : {})
    });
  }
  missing.push(...roughNote(rough, unplaced), 'Stops are shared out by area and load, from a 9:00 start. I do not know who is off or what fits in each truck.');
  return answer(
    `${date}: ${plural(open.length, 'open stop')} across ${plural(runs.length, 'run')}, ${loose.length} newly assigned, ${late ? `${late} would miss the window` : 'every window met on these estimates'}. Nothing has changed on the board.`,
    rows, missing, { apply: { action: 'apply_plan', date, runs } });
}

// Everything apply_plan would change, or why it will not.
async function planApply(input, ctx) {
  const date = text(input.date);
  if (!isDate(date)) return no('Which date is that plan for?');
  if (date < torontoToday(ctx.now)) return no(`${date} has passed. Nothing to apply.`);
  const runs = Array.isArray(input.runs) ? input.runs : [];
  if (!runs.length) return no('I need the runs. Ask me to plan the day first.');
  const list = await drivers();
  const name = (id) => (id ? list.find((d) => d.id === id)?.name || `driver ${id}` : 'nobody');
  const all = await dayStops(date);
  const byNumber = new Map(all.map((s) => [s.job_number.toUpperCase(), s]));
  const seen = new Set(), primaries = new Set(), out = [];
  for (const r of runs) {
    const a = oneDriver(list, r?.driver);
    if (a.error) return a;
    if (primaries.has(a.driver.id)) return no(`${a.driver.name} has two runs in that plan.`);
    primaries.add(a.driver.id);
    let second;
    if (given(r.second)) {
      const b = oneDriver(list, r.second);
      if (b.error) return b;
      if (b.driver.id === a.driver.id) return no(`${a.driver.name} cannot ride with themselves.`);
      second = b.driver;
    }
    const stops = [];
    for (const n of Array.isArray(r.stops) ? r.stops : []) {
      const s = byNumber.get(text(n).toUpperCase());
      if (!s) return no(`${n} is not a stop on ${date}.`);
      if (CLOSED.includes(s.status)) return no(`${s.job_number} is already ${s.status}. Plan the day again.`);
      if (seen.has(s.id)) return no(`${s.job_number} is in the plan twice.`);
      seen.add(s.id);
      stops.push(s);
    }
    const check = stops.filter((s) => !UNDERWAY.includes(s.status) && s.type !== 'return_to_base');
    for (let i = 0; i < check.length; i++) {
      for (let j = i + 1; j < check.length; j++) {
        if (mustPrecede(check[j], check[i])) {
          return no(`That order breaks a promise: ${check[j].job_number} (${windowWords(check[j])}) has to come before ${check[i].job_number} (${windowWords(check[i])}).`);
        }
      }
    }
    out.push({ driver: a.driver, second, stops });
  }
  for (const r of out) if (r.second && primaries.has(r.second.id)) return no(`${r.second.name} is down as driving and as riding along.`);

  const changes = [];
  for (const r of out) {
    // A run is renumbered whole, so every open stop they hold has to be in the plan.
    const left = all.filter((s) => s.driver_id === r.driver.id && !CLOSED.includes(s.status) && !seen.has(s.id));
    if (left.length) return no(`${r.driver.name} also holds ${left.map((s) => s.job_number).join(', ')} that day, which the plan leaves out. Plan the day again.`);
    for (const s of r.stops) {
      const next = normalizeCrew(r.driver.id, r.second ? r.second.id : s.driver2_id);
      s.next = next;
      const bits = [];
      if (next.driverId !== s.driver_id) bits.push(`${name(s.driver_id)} to ${name(next.driverId)}`);
      if ((next.driver2Id || null) !== (s.driver2_id || null)) {
        bits.push(next.driver2Id ? `${name(next.driver2Id)} rides along${s.driver2_id ? ` instead of ${name(s.driver2_id)}` : ''}` : `${name(s.driver2_id)} comes off as second`);
      }
      if (bits.length) changes.push(`${s.job_number} ${bits.join(', ')}`);
    }
  }
  const order = out.map((r) => `${r.driver.name}${r.second ? ` with ${r.second.name}` : ''}: ${r.stops.map((s) => s.job_number).join(', then ') || 'nothing'}`);
  const line = `set up ${date} as ${order.join('. ')}. ${changes.length ? `Crew changes: ${changes.join('; ')}` : 'No crew changes, running order only'}`;
  return {
    line,
    run: async () => {
      const failed = [];
      for (const r of out) {
        for (const s of r.stops) {
          if (s.next.driverId === s.driver_id && (s.next.driver2Id || null) === (s.driver2_id || null)) continue;
          try { await assignJob(s.id, { driverId: s.next.driverId, driver2Id: s.next.driver2Id }, BY); }
          catch (e) { failed.push(`${s.job_number}: ${e.message}`); }
        }
      }
      for (const r of out) {
        const done = all.filter((s) => s.driver_id === r.driver.id && CLOSED.includes(s.status)).map((s) => s.id);
        await resequence(r.driver.id, date, [...done, ...r.stops.map((s) => s.id)], BY);
      }
      return {
        said: `put the ${date} plan on the board: ${order.join('. ')}${failed.length ? `. NOT CHANGED, ${failed.join('; ')}` : ''}`,
        detail: { date, runs: out.map((r) => ({ driver: r.driver.id, stops: r.stops.map((s) => s.job_number) })) }
      };
    }
  };
}

// ── A truck running late ────────────────────────────────────────────────────
const quarter = (m) => Math.ceil(m / 15) * 15;

async function lateRescue(input, ctx) {
  const now = ctx.now || new Date();
  const today = torontoToday(now);
  const date = given(input.date) ? text(input.date) : today;
  if (date !== today) return no('I can only work out lateness for today.');
  const list = await drivers();
  const found = oneDriver(list, input.driver);
  if (found.error) return found;
  const delay = given(input.delay_minutes) ? Number(input.delay_minutes) : 0;
  if (!Number.isFinite(delay) || delay < 0 || delay > 600) return no('How many minutes behind?');
  const all = await dayStops(date);
  let owner = found.driver;
  const openFor = (id) => all.filter((s) => s.driver_id === id && !CLOSED.includes(s.status) && s.type !== 'return_to_base');
  let mine = openFor(owner.id);
  if (!mine.length) {
    const ride = all.find((s) => s.driver2_id === owner.id && !CLOSED.includes(s.status));
    if (ride) { owner = list.find((d) => d.id === ride.driver_id) || owner; mine = openFor(owner.id); }
  }
  if (!mine.length) return answer(`${owner.name} has no open stops today.`);

  const current = mine.find((s) => s.status === 'arrived') || mine.find((s) => s.status === 'on_the_way') || null;
  const lastDone = all.filter((s) => s.driver_id === owner.id && ['done', 'failed'].includes(s.status)).pop();
  const baseKey = baseFor(mine);
  // From the stop they are at (finish it first), driving to, or last finished.
  let start = lastDone ? place(lastDone) : null;
  const startMinute = nowMinutes(now) + delay;
  const atDoor = current?.status === 'arrived' ? current : null;
  const driving = current && current.status === 'on_the_way' ? current : null;
  // The stop they are driving to comes first whatever its number says.
  const rest = [...(driving ? [driving] : []), ...mine.filter((s) => s !== atDoor && s !== driving)];
  let from = startMinute;
  if (atDoor) { start = place(atDoor); from += SERVICE_MINUTES; }
  const asIs = await timeline(rest, { start, baseKey, startMinute: from });

  const movable = rest.filter((s) => s !== driving);
  const reordered = await routedOrder(movable, {
    start: driving ? place(driving) : start, baseKey, startMinute: from
  });
  const next = await timeline([...(driving ? [driving] : []), ...reordered], { start, baseKey, startMinute: from });
  const score = (t) => t.out.reduce((a, x) => a + (x.late ? 10000 + x.late : 0), 0);
  const better = score(next) < score(asIs);

  const atRisk = asIs.out.filter((x) => x.late > 0 || (x.spare != null && x.spare <= 15));
  const newEta = new Map((better ? next : asIs).out.map((x) => [x.stop.id, x]));
  const drafts = atRisk.map((x) => {
    const s = x.stop, n = newEta.get(s.id);
    const brand = s.client_name ? 'RS Solutions' : 'Bargain Bay';
    const first = text(s.customer_name).split(/\s+/)[0] || 'there';
    return {
      stop: s.job_number, to: s.customer_name || null, phone: s.phone ? formatPhone(s.phone) : null, sent: false,
      text: `Hi ${first}, ${brand} here about today's visit. Our truck is running behind and we now expect to reach you around ${clock(quarter(n.eta))}${s.windowEnd ? ` (you were booked ${windowWords(s)})` : ''}. Sorry for the wait. Please reply if that time does not work.`
    };
  });
  const rows = asIs.out.map((x) => ({
    stop: stopWords(x.stop), window: windowWords(x.stop), eta: clock(x.eta),
    risk: x.late ? `late by ${x.late} min` : x.spare == null ? 'no promise recorded' : x.spare <= 15 ? `tight, ${x.spare} min spare` : 'fine',
    ...(better ? { etaIfReordered: clock(newEta.get(x.stop.id).eta) } : {})
  })).sort((a, b) => (a.risk === 'fine') - (b.risk === 'fine'));
  const lateNow = asIs.out.filter((x) => x.late).length, lateNew = next.out.filter((x) => x.late).length;
  const keepFirst = atDoor ? [atDoor] : [];
  const extra = { drafts: drafts.slice(0, MAX_ROWS) };
  if (better) {
    const home = all.filter((s) => s.driver_id === owner.id && !CLOSED.includes(s.status) && s.type === 'return_to_base');
    extra.apply = { action: 'apply_plan', date, runs: [{ driver: owner.name, stops: [...keepFirst, ...next.out.map((x) => x.stop), ...home].map((s) => s.job_number) }] };
  }
  const others = list.filter((d) => d.id !== owner.id && all.some((s) => s.driver_id === d.id))
    .map((d) => ({ driver: d.name, openStops: openFor(d.id).length }));
  if (others.length) extra.otherTrucks = others.slice(0, MAX_ROWS);
  return answer(
    `${owner.name}: ${lateNow ? `${plural(lateNow, 'window')} will be missed` : atRisk.length ? `${plural(atRisk.length, 'window')} tight` : 'no window at risk'}. ${better ? `A new order cuts the late ones to ${lateNew}.` : 'No reorder that keeps the promised order does better.'} Messages are drafts only; none sent.`,
    rows,
    [...roughNote(asIs.rough, asIs.unplaced), delay ? '' : 'You gave no delay, so this assumes they leave now.'].filter(Boolean),
    extra);
}

// ── Stairs and doors ────────────────────────────────────────────────────────
const BIG = /\b(fridge|refrigerator|freezer|range(?!\s*hood)|stove|wall oven|oven|washer|dryer|laundry|french door|side[- ]by[- ]side)\b/i;
const notBig = (d) => /dishwasher|microwave|over[- ]the[- ]range|range\s*hood/i.test(d) && !/fridge|refrigerator|freezer|washer\b|dryer/i.test(d.replace(/dishwasher/ig, ''));
const ACCESS_NOTE = /\b(stairs?|upstairs|\d+ steps|door ?way|door width|elevator|walk[- ]?up|basement|(?:1st|2nd|3rd|[4-9]th) floor)\b/i;

async function doorCheck(input, ctx) {
  const days = Math.min(Math.max(Math.round(Number(input.days) || 7), 1), 60);
  const today = torontoToday(ctx.now);
  const { rows } = await query(
    `SELECT j.id, j.job_number, j.customer_name, j.phone, j.city, j.notes, to_char(j.job_date, 'YYYY-MM-DD') AS day,
            a.stairs, a.door_width,
            COALESCE((SELECT json_agg(i.description ORDER BY i.id) FROM job_items i WHERE i.job_id = j.id), '[]'::json) AS items
       FROM jobs j LEFT JOIN stop_access a ON a.job_id = j.id
      WHERE j.status NOT IN ('done','failed','cancelled') AND j.type = 'delivery'
        AND (j.job_date IS NULL OR j.job_date BETWEEN $1::date AND $2::date)
      ORDER BY j.job_date NULLS LAST, j.id LIMIT 500`, [today, addDays(today, days)]);
  const ask = [];
  let noItems = 0, inNotes = 0;
  for (const r of rows) {
    if (!r.items.length) { noItems++; continue; }
    const big = r.items.filter((d) => BIG.test(d) && !notBig(d));
    if (!big.length) continue;
    const lack = [r.stairs == null ? 'stairs' : null, r.door_width == null ? 'door width' : null].filter(Boolean);
    if (!lack.length) continue;
    const hint = ACCESS_NOTE.test(r.notes || '');
    if (hint) inNotes++;
    ask.push({
      stop: r.job_number, date: r.day || 'not scheduled', customer: r.customer_name, phone: r.phone ? formatPhone(r.phone) : 'none on file',
      units: big.map((d) => d.slice(0, 60)).join('; '), ask: lack.join(' and '),
      ...(hint ? { notesSay: String(r.notes).slice(0, 160) } : {})
    });
  }
  const missing = [];
  if (noItems) missing.push(`${plural(noItems, 'delivery stop')} list no items, so I cannot tell what is on them.`);
  if (inNotes) missing.push(`${inNotes} of these mention access in the notes; read those before ringing.`);
  return answer(ask.length
    ? `${plural(ask.length, 'delivery')} in the next ${days} days carry a large unit with no stairs or door answer.`
    : `No large-unit delivery in the next ${days} days is missing stairs or door answers.`, ask, missing);
}

const accessTag = (a) => `[ACCESS ${[
  a.stairs == null ? null : a.stairs === 0 ? 'no stairs' : `${a.stairs} steps`,
  a.door_width == null ? null : `narrowest door ${a.door_width} in`,
  a.note || null
].filter(Boolean).join(', ')}]`;

async function oneStop(jobNumber) {
  const { rows } = await query('SELECT * FROM jobs WHERE upper(job_number) = upper($1)', [text(jobNumber)]);
  return rows[0] || null;
}

async function planAccess(input) {
  const j = await oneStop(input.job_number);
  if (!j) return no(`I cannot find a stop numbered ${text(input.job_number) || '(none given)'}.`);
  if (CLOSED.includes(j.status)) return no(`${j.job_number} is already ${j.status}.`);
  const stairs = given(input.stairs) ? Number(input.stairs) : null;
  const width = given(input.door_width_inches) ? Number(input.door_width_inches) : null;
  const note = text(input.note).replace(/[[\]]/g, '').slice(0, 160) || null;
  if (stairs != null && !(Number.isInteger(stairs) && stairs >= 0 && stairs <= 200)) return no('How many steps? A whole number, 0 for none.');
  if (width != null && !(width >= 15 && width <= 120)) return no('Door width in inches, between 15 and 120.');
  if (stairs == null && width == null && !note) return no('What did they say about stairs or the door?');
  const { rows } = await query('SELECT * FROM stop_access WHERE job_id = $1', [j.id]);
  const old = rows[0];
  const next = {
    stairs: stairs ?? old?.stairs ?? null,
    door_width: width ?? (old?.door_width == null ? null : Number(old.door_width)),
    note: note ?? old?.note ?? null
  };
  const base = text(j.notes).replace(/\s*\[ACCESS [^\]]*\]/g, '').trim();
  const notes = `${base} ${accessTag(next)}`.trim();
  const fits = notes.length <= 1000;
  const line = `record on ${stopWords(j)}: ${accessTag(next).slice(8, -1)}${old ? ` (was ${accessTag({ ...old, door_width: old.door_width == null ? null : Number(old.door_width) }).slice(8, -1)})` : ''}. ${fits ? 'It is added to the stop notes so the crew sees it' : 'The stop notes are full, so the crew will NOT see it there'}`;
  return {
    line,
    run: async () => {
      await query(
        `INSERT INTO stop_access (job_id, stairs, door_width, note, recorded_by) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (job_id) DO UPDATE SET stairs = $2, door_width = $3, note = $4, recorded_by = $5, recorded_at = now()`,
        [j.id, next.stairs, next.door_width, next.note, BY.name]);
      if (fits) await updateJob(j.id, { notes }, BY);
      await noteJobEvent(j.id, 'access', accessTag(next), BY);
      return { said: `recorded access for ${j.job_number}: ${accessTag(next).slice(8, -1)}${fits ? '' : '; the stop notes are full so add it there by hand'}`, detail: { job: j.job_number, ...next } };
    }
  };
}

// ── Damage: the pictures, side by side. A person judges them. ───────────────
const abs = (u) => (/^https?:/i.test(u) ? u : `${SITE_URL}${u.startsWith('/') ? '' : '/'}${u}`);

async function gatherPhotos(input) {
  const jobNumber = text(input.job_number), sku = text(input.sku);
  if (!jobNumber && !sku) return no('Which stop or which unit?');
  let stops;
  if (jobNumber) {
    const j = await oneStop(jobNumber);
    if (!j) return no(`I cannot find a stop numbered ${jobNumber}.`);
    stops = [j];
  } else {
    const { rows } = await query(
      `SELECT DISTINCT j.* FROM jobs j JOIN job_items i ON i.job_id = j.id
        WHERE upper(i.sku) = upper($1) AND j.status <> 'cancelled' ORDER BY j.id DESC LIMIT 3`, [sku]);
    stops = rows;
  }
  const ids = stops.map((s) => s.id);
  const items = ids.length ? (await query('SELECT job_id, sku, description FROM job_items WHERE job_id = ANY($1::int[]) ORDER BY id', [ids])).rows : [];
  let skus = [...new Set(items.map((i) => text(i.sku)).filter(Boolean))];
  if (sku) skus = skus.filter((s) => s.toUpperCase() === sku.toUpperCase() || publicSku(s).toUpperCase() === sku.toUpperCase());
  if (sku && !skus.length) skus = [sku];

  const before = [];
  if (skus.length) {
    const ours = await query('SELECT sku, url FROM unit_photos WHERE upper(sku) = ANY($1) ORDER BY position, id', [skus.map((s) => s.toUpperCase())]).catch(() => ({ rows: [] }));
    for (const p of ours.rows) before.push({ unit: p.sku, from: 'our listing photos', url: abs(p.url) });
    const { rsopsUnitPhotos } = await import('./rsops-unit-photos');
    const theirs = await rsopsUnitPhotos(skus);
    for (const s of skus) {
      const hit = theirs.get(s.toUpperCase());
      for (const p of hit?.photos || []) before.push({ unit: s, from: hit.stage === 'intake' ? 'RS Ops intake (as it arrived)' : 'RS Ops after refurb', view: p.slot, url: abs(p.url) });
    }
  }

  const after = [], answers = [];
  for (const s of stops) {
    const { rows } = await query('SELECT id FROM job_photos WHERE job_id = $1 ORDER BY id', [s.id]);
    for (const p of rows) after.push({ stop: s.job_number, from: 'driver photo at the stop', url: `${SITE_URL}/api/admin/pod?jobphoto=${p.id}` });
    if (s.order_id) {
      const old = await query('SELECT id FROM pod_photos WHERE order_id = $1 ORDER BY id', [s.order_id]).catch(() => ({ rows: [] }));
      for (const p of old.rows) after.push({ stop: s.job_number, from: 'order delivery photo', url: `${SITE_URL}/api/admin/pod?photo=${p.id}` });
    }
    const f = s.pod_form || {};
    answers.push({
      stop: s.job_number, status: s.status,
      signedForm: s.signature_path ? `${SITE_URL}/admin/dispatch/pod/${s.id}` : 'no signature',
      customerSaidProductDamageFree: f.productDamageFree || 'not answered',
      customerSaidPropertyDamageFree: f.propertyDamageFree || 'not answered',
      ...(f.explanation ? { explanation: f.explanation } : {}),
      ...(s.fail_reason === 'damaged' ? { driverReason: 'Item damaged' } : {})
    });
  }
  return { stops, skus, before, after, answers, what: jobNumber ? stops[0].job_number : sku };
}

async function damageCheck(input) {
  const p = await gatherPhotos(input);
  if (p.error) return p;
  const missing = [];
  if (!p.before.length) missing.push(p.skus.length ? 'No photos from before delivery for this unit (or RS Ops could not be reached).' : 'The stop has no stock number, so there are no before photos to find.');
  if (!p.after.length) missing.push('No delivery photos on record.');
  if (!p.stops.length) missing.push('I find no delivery stop carrying that unit.');
  if (p.stops.length && p.after.length) missing.push('Delivery photos are of the whole stop, not sorted by unit. The links need a staff sign-in.');
  return answer(
    `${p.what}: ${plural(p.before.length, 'photo')} before, ${plural(p.after.length, 'photo')} at delivery. I have not judged damage; somebody has to look. I can email you the links.`,
    p.answers, missing, { before: p.before.slice(0, 16), after: p.after.slice(0, 16) });
}

async function planEmailPhotos(input) {
  const p = await gatherPhotos(input);
  if (p.error) return p;
  if (!p.before.length && !p.after.length) return no(`There are no photos for ${p.what} to send.`);
  const line = `email you, at ${SERVICE_EMAIL}, ${plural(p.before.length, 'before photo')} and ${plural(p.after.length, 'delivery photo')} for ${p.what}`;
  return {
    line,
    run: async () => {
      const { sendEmail, esc } = await import('./email');
      const li = (x) => `<li><a href="${esc(x.url)}">${esc([x.unit || x.stop, x.from, x.view].filter(Boolean).join(', '))}</a></li>`;
      const r = await sendEmail({
        to: SERVICE_EMAIL, brand: 'rs_solutions', subject: `Photos to compare: ${p.what}`,
        html: `<p>Nobody has judged these. Compare them yourself.</p><h3>Before delivery</h3><ul>${p.before.map(li).join('') || '<li>none on record</li>'}</ul><h3>At delivery</h3><ul>${p.after.map(li).join('') || '<li>none on record</li>'}</ul>`
          + `<h3>The signed form</h3><ul>${p.answers.map((a) => `<li>${esc(a.stop)}: product damage free ${esc(a.customerSaidProductDamageFree)}, property ${esc(a.customerSaidPropertyDamageFree)}. ${esc(a.explanation || '')}</li>`).join('')}</ul>`
      });
      if (!r.ok) throw new Error('The email did not go.');
      return { said: `emailed you the photo links for ${p.what}`, detail: { what: p.what } };
    }
  };
}

// ── Who fixes what ──────────────────────────────────────────────────────────
const KINDS = [
  ['microwave', /microwave/i], ['dishwasher', /dish ?washer/i], ['fridge', /fridge|refrigerator/i], ['freezer', /freezer/i],
  ['dryer', /dryer/i], ['washer', /(?<!dish ?)washer|washing/i],
  ['range', /\brange\b|stove|\boven\b|cooktop/i]
];
function kindOf(s) {
  const t = text(s);
  const hit = KINDS.find(([, re]) => re.test(t));
  return hit ? hit[0] : 'other';
}
const median = (list) => {
  if (!list.length) return null;
  const a = [...list].sort((x, y) => x - y), m = a.length >> 1;
  return Math.round(a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2);
};
const ENOUGH = 3;

async function techMatch(input, ctx) {
  const days = Math.min(Math.max(Math.round(Number(input.days) || 365), 7), 1095);
  const want = given(input.appliance) ? kindOf(input.appliance) : null;
  const { rows } = await query(
    `SELECT j.ticket_id, j.outcome, COALESCE(NULLIF(u.name,''), u.email) AS tech, t.appliance,
            EXTRACT(EPOCH FROM (j.time_out - j.time_in)) / 60 AS mins,
            EXISTS (SELECT 1 FROM jobs n WHERE n.ticket_id = j.ticket_id AND n.id > j.id AND n.status <> 'cancelled') AS came_back
       FROM jobs j JOIN service_tickets t ON t.id = j.ticket_id LEFT JOIN users u ON u.id = j.driver_id
      WHERE j.type = 'service_call' AND j.status = 'done' AND j.outcome IS NOT NULL
        AND COALESCE(j.completed_at, j.created_at) > now() - make_interval(days => $1)`, [days]);
  const stats = new Map();
  let unnamed = 0;
  for (const r of rows) {
    const kind = kindOf(r.appliance);
    if (want && kind !== want) continue;
    if (!r.tech) { unnamed++; continue; }
    const key = `${r.tech}|${kind}`;
    const s = stats.get(key) || { tech: r.tech, appliance: kind, visits: 0, judged: 0, fixed: 0, calledBack: 0, mins: [] };
    s.visits++;
    if (r.outcome !== 'no_fault') {
      s.judged++;
      if (r.outcome === 'fixed') { if (r.came_back) s.calledBack++; else s.fixed++; }
    }
    const m = Number(r.mins);
    if (m > 0 && m <= 18 * 60) s.mins.push(m);
    stats.set(key, s);
  }
  const ranked = [...stats.values()].map((s) => ({
    tech: s.tech, appliance: s.appliance, visits: s.visits,
    fixedAndStayedFixed: `${s.fixed} of ${s.judged}`, rate: s.judged ? Math.round((s.fixed / s.judged) * 100) : null,
    calledBack: s.calledBack, medianMinutesOnSite: median(s.mins), timedVisits: s.mins.length,
    ...(s.visits < ENOUGH ? { note: 'too few to judge' } : {})
  })).sort((a, b) => (b.visits >= ENOUGH) - (a.visits >= ENOUGH) || (b.rate ?? -1) - (a.rate ?? -1)
    || (a.medianMinutesOnSite ?? 1e9) - (b.medianMinutesOnSite ?? 1e9) || b.visits - a.visits);

  const missing = [];
  if (unnamed) missing.push(`${plural(unnamed, 'visit')} had nobody assigned.`);
  const extra = {};
  const { fetchFloor } = await import('./exec-data');
  const floor = await fetchFloor(ctx.fetchImpl || fetch, Math.min(days, 60));
  if (floor.ok) {
    extra.workshop = floor.workers.map((w) => ({ name: w.name, repairsCompleted: Object.values(w.days || {}).reduce((a, d) => a + (d.repaired || 0), 0), overDays: Math.min(days, 60) }))
      .filter((w) => w.repairsCompleted).sort((a, b) => b.repairsCompleted - a.repairsCompleted).slice(0, MAX_ROWS);
    missing.push('RS Ops gives repair counts only: not by appliance, time taken or whether it held.');
  } else missing.push(`I could not read the workshop in RS Ops (${floor.error}).`);

  const best = ranked.find((r) => r.visits >= ENOUGH);
  const total = [...stats.values()].reduce((a, s) => a + s.visits, 0);
  const headline = !total ? `No finished service visits${want ? ` on a ${want}` : ''} in ${days} days to compare.`
    : !best ? `Only ${plural(total, 'service visit')} on record${want ? ` for ${want}` : ''}: too few to name anyone.`
      : `${best.tech} on ${best.appliance}: fixed ${best.fixedAndStayedFixed} over ${plural(best.visits, 'visit')}${best.medianMinutesOnSite ? `, typically ${best.medianMinutesOnSite} minutes on site` : ''}. Sample of ${total} visits.`;
  return answer(headline, ranked, missing, extra);
}

// ── Last time ───────────────────────────────────────────────────────────────
const code = (s) => text(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
const STOP_WORDS = new Set(['the', 'and', 'not', 'for', 'with', 'wont', 'will', 'does', 'doesn', 'isn', 'its', 'but', 'is', 'on', 'it', 'no']);
const keyWords = (s) => words(s).filter((w) => w.length >= 3 && !STOP_WORDS.has(w)).map((w) => (w.length > 5 ? w.slice(0, Math.max(4, w.length - 3)) : w));

async function fixMemory(input) {
  const model = code(input.model);
  const symptom = keyWords(input.symptom);
  const kind = given(input.appliance) ? kindOf(input.appliance) : null;
  if (model.length < 4 && !symptom.length) return no('Which model, or what is it doing?');
  const { rows: visits } = await query(
    `SELECT t.ticket_number AS ref, t.appliance, t.issue, t.status, to_char(t.opened_at, 'YYYY-MM-DD') AS day, t.order_id,
            string_agg(DISTINCT NULLIF(j.parts_used,''), '; ') AS used, string_agg(DISTINCT NULLIF(j.parts_needed,''), '; ') AS needed,
            string_agg(DISTINCT j.outcome, ', ') AS outcomes,
            (SELECT string_agg(COALESCE(p.model,'') || ' ' || COALESCE(oi.sku,''), ' ') FROM order_items oi LEFT JOIN products p ON p.sku = oi.sku WHERE oi.order_id = t.order_id) AS sold
       FROM service_tickets t LEFT JOIN jobs j ON j.ticket_id = t.id
      GROUP BY t.id ORDER BY t.id DESC LIMIT 2000`);
  const { rows: fixes } = await query(
    `SELECT model, appliance, symptom, fix, parts, to_char(recorded_at, 'YYYY-MM-DD') AS day FROM appliance_fixes ORDER BY id DESC LIMIT 2000`);

  const hits = (s) => symptom.filter((w) => text(s).toLowerCase().includes(w)).length;
  const judge = (modelText, symptomText, applianceText) => {
    if (kind && applianceText && kindOf(applianceText) !== kind) return null;
    const sameModel = model.length >= 4 && code(modelText).includes(model);
    const h = hits(symptomText);
    if (model.length >= 4 && !sameModel && !(symptom.length && h === symptom.length)) return null;
    if (model.length < 4 && !h) return null;
    return { sameModel, score: (sameModel ? 100 : 0) + h * 10 };
  };
  const found = [];
  for (const f of fixes) {
    const v = judge(f.model, `${f.symptom} ${f.fix}`, f.appliance || '');
    if (v) found.push({ score: v.score + 5, from: 'recorded fix', date: f.day, model: f.model || f.appliance, fault: f.symptom, fix: f.fix, parts: f.parts || null, sameModel: v.sameModel });
  }
  for (const t of visits) {
    const v = judge(`${t.appliance} ${t.issue} ${t.sold || ''}`, `${t.issue} ${t.used || ''}`, t.appliance);
    if (v) found.push({ score: v.score + (t.used ? 2 : 0), from: t.ref, date: t.day, model: t.appliance, fault: text(t.issue).slice(0, 160), ended: t.outcomes || t.status, parts: t.used || null, ...(t.needed ? { partsNeeded: t.needed } : {}), sameModel: v.sameModel });
  }

  // Parts the shelf or the books tie to this model.
  const extra = {};
  if (model.length >= 4) {
    const q = async (sql) => (await query(sql, [model]).catch(() => ({ rows: [] }))).rows;
    const CODE = (c) => `regexp_replace(upper(COALESCE(${c},'')), '[^A-Z0-9]', '', 'g')`;
    const bought = await q(`SELECT c.part_name, c.part_number, c.sku FROM unit_part_costs c JOIN products p ON upper(p.sku) = upper(c.sku)
      WHERE c.voided_at IS NULL AND position($1 IN ${CODE('p.model')}) > 0 ORDER BY c.id DESC LIMIT 8`);
    const shelf = await q(`SELECT p.name, p.part_number, (SELECT COALESCE(SUM(qty),0)::int FROM part_moves m WHERE m.part_id = p.id) AS on_hand
      FROM parts p WHERE EXISTS (SELECT 1 FROM unnest(p.fits) f WHERE position($1 IN ${CODE('f')}) > 0) LIMIT 8`);
    const taken = await q(`SELECT p.name, p.part_number, m.ref FROM part_moves m JOIN parts p ON p.id = m.part_id JOIN products u ON upper(u.sku) = upper(m.ref)
      WHERE m.qty < 0 AND position($1 IN ${CODE('u.model')}) > 0 ORDER BY m.id DESC LIMIT 8`);
    if (bought.length) extra.partsBoughtForThisModel = bought.map((r) => ({ part: r.part_name, number: r.part_number, unit: r.sku }));
    if (taken.length) extra.partsTakenForThisModel = taken.map((r) => ({ part: r.name, number: r.part_number, unit: r.ref }));
    if (shelf.length) extra.partsThatFit = shelf.map((r) => ({ part: r.name, number: r.part_number, onHand: r.on_hand }));
  }
  found.sort((a, b) => b.score - a.score || String(b.date).localeCompare(String(a.date)));
  const rows = found.map(({ score, ...r }) => r);
  const same = rows.filter((r) => r.sameModel).length;
  const subject = [text(input.model), text(input.symptom)].filter(Boolean).join(', ');
  const top = rows[0];
  return answer(
    !top ? `Nothing on record for ${subject}.`
      : `${plural(rows.length, 'past case')} for ${subject}${model ? `, ${same} on this model` : ''}. Closest: ${top.fix ? `fixed by ${top.fix}` : `${top.from}, ${top.parts ? `used ${top.parts}` : `ended ${top.ended}, no parts written down`}`}.`,
    rows, ['Workshop repair notes in RS Ops are not searchable from here.'], extra);
}

async function planFix(input) {
  const model = text(input.model).slice(0, 80) || null;
  const appliance = text(input.appliance).slice(0, 80) || null;
  const symptom = text(input.symptom).slice(0, 300);
  const fix = text(input.fix).slice(0, 500);
  const parts = text(input.parts).slice(0, 200) || null;
  if (!model && !appliance) return no('Which model or appliance?');
  if (!symptom) return no('What was it doing?');
  if (!fix) return no('What fixed it?');
  let ticketId = null;
  if (given(input.ticket)) {
    const { rows } = await query('SELECT id FROM service_tickets WHERE upper(ticket_number) = upper($1)', [text(input.ticket)]);
    if (!rows[0]) return no(`I cannot find a service ticket numbered ${input.ticket}.`);
    ticketId = rows[0].id;
  }
  const { rows: same } = await query(
    `SELECT 1 FROM appliance_fixes WHERE lower(COALESCE(model,'')) = lower($1) AND lower(symptom) = lower($2) AND lower(fix) = lower($3) LIMIT 1`,
    [model || '', symptom, fix]);
  if (same.length) return no('That fix is already written down.');
  const line = `remember for ${[model, appliance].filter(Boolean).join(' ')}: "${symptom}" was fixed by "${fix}"${parts ? `, parts ${parts}` : ''}`;
  return {
    line,
    run: async () => {
      await query('INSERT INTO appliance_fixes (model, appliance, symptom, fix, parts, ticket_id, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [model, appliance, symptom, fix, parts, ticketId, BY.name]);
      return { said: `wrote down the fix for ${model || appliance}`, detail: { model, appliance, symptom } };
    }
  };
}

// ── Dispatch ────────────────────────────────────────────────────────────────
const READ = { plan_day: planDay, late_rescue: lateRescue, door_check: doorCheck, damage_check: damageCheck, tech_match: techMatch, fix_memory: fixMemory };
const WRITE = { apply_plan: planApply, access: planAccess, fix: planFix, email_photos: planEmailPhotos };

export async function readBackOPSQ(name, input = {}, ctx = {}) {
  if (name !== 'ops_record' || !WRITE[input.action]) return name;
  if (!hasDb()) return 'do that, but the database is not connected';
  await ensureOpsSchema();
  const p = await WRITE[input.action](input, ctx);
  return p.error ? `nothing: ${p.error}` : p.line;
}

export async function runToolOPSQ(name, input = {}, ctx = {}, said) {
  if (!NAMES_OPSQ.has(name)) return no('Unknown tool.');
  if (!hasDb()) return no('The database is not connected.');
  try {
    await ensureOpsSchema();
    if (name === 'ops_insight') {
      if (!READ[input.report]) return no(`Which report? ${REPORTS.join(', ')}.`);
      return await READ[input.report](input, ctx);
    }
    if (!WRITE[input.action]) return no(`Which action? ${ACTIONS.join(', ')}.`);
    const p = await WRITE[input.action](input, ctx);
    if (p.error) return p;
    if (ctx.dry) return { ok: true, said: `would ${p.line}` };
    const r = await p.run();
    if (said) await said(ctx.callId, ctx.dept, 'ops_record', r.said, r.detail);
    return { ok: true, said: r.said };
  } catch (e) {
    console.error('ops brain failed', name, input.report || input.action, e?.message || e);
    return no(e?.message || 'I could not work that out.');
  }
}
