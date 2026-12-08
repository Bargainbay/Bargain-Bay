// The Manager growing the floor and the fleet: tomorrow's bench, stuck units,
// donors for waiting repairs, the day's shelf count, floor space, truck dates,
// the daily truck check, tickets and tolls, training records and rising bills.
//
// TWO tools. `shop_check` only reads. `shop_record` writes after a yes.
//
// Already existed and is reused, not rebuilt: the loading order (floor_help load),
// the truck defect record (manager-next-team recordInspection), insurance, plate
// and licence dates (manager_expiries), permits and certificates
// (manager_renewals), bill jumps (manager-third-risk), the floor_stuck email for
// cleaning and repair.
//
// Nothing here changes a tracker status, moves a part, touches pay or shifts, or
// contacts a customer. Dollar figures are for the owner only.
//
// Do NOT import manager-auto* or manager-tools* here: they merge these in.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { torontoToday, money, round2, SERVICE_EMAIL, dispatchDesk } from './constants';
import { SITE_URL } from './site';
import { readTrackerRows, sheetsConfigured } from './sheets';
import { isSellableStatus, normStatus } from './csv';
import { isSoldStatus, modelsMatch } from './stock-match';
import { normCode } from './location-codes';
import { listLocations, describeUnits, countSpot, canonicalSkus } from './locations';
import { getSetting, setSetting } from './settings';
import { ensureShiftSchema } from './shifts';
import { recordInspection, CHECK_ITEMS } from './manager-next-team';
import { ensureExpirySchema } from './manager-auto-risk';
import { ensureRiskSchema, renewalsRK, billJumpsRK, RENEWAL_KINDS } from './manager-third-risk';
import { runToolFL } from './manager-more-floor';

const REPORTS = ['bench', 'stuck', 'donors', 'count', 'space', 'truck_dates', 'truck_check_steps', 'fines', 'renewals', 'training', 'bills'];
const ACTIONS = ['count_result', 'set_spot_capacity', 'set_stage_days', 'truck_date', 'truck_check', 'log_fine', 'training'];
const DATE_KINDS = { oil_change: 'oil change', plate_sticker: 'plate sticker', safety: 'safety inspection', lease: 'lease' };
const STAGES = { arrive: 'waiting to arrive', test: 'waiting for testing', submitted: 'waiting on a decision', parts: 'waiting for parts', repair: 'waiting for repair', cleaning: 'waiting for cleaning', qa: 'waiting for quality check' };
const STAGE_DAYS = { arrive: 7, test: 5, submitted: 3, parts: 14, repair: 5, cleaning: 5, qa: 3 };
const STAGE_SETTING = 'manager_gf_stage_days';
const NEARLY_FULL = 0.85;
const MAX_ROWS = 8;
const OWNER_ONLY = 'Money figures are only for the owner, on his own line.';
const TRAINING_NOTE = 'I only keep what you tell me. Which courses the law requires and how long each lasts: check with WSIB or the Ministry of Labour.';

const S = (properties, required = []) => ({ type: 'object', properties, required });
const str = (description) => ({ type: 'string', description });
const numb = (description) => ({ type: 'number', description });
const list = (description) => ({ type: 'array', items: { type: 'string' }, description });

export const TOOLS_GF = [
  {
    name: 'shop_check',
    description: 'Read only. bench (tomorrow per tech), stuck units, donors (parts for waiting repairs), count (today\'s shelf), space, truck_dates, truck_check_steps, fines (tickets/tolls), renewals, training, bills (rising). Loading order is floor_help load.',
    input_schema: S({
      report: { type: 'string', enum: REPORTS },
      techs: list('bench: who is working.'), vehicle: str('truck_check_steps.'),
      answered: list('truck_check_steps: items already answered.'), person: str('training.')
    }, ['report'])
  },
  {
    name: 'shop_record',
    description: 'Read back, runs after a yes. count_result, set_spot_capacity (his number), set_stage_days, truck_date, truck_check (every item), log_fine (ticket/toll; never touches pay), training. Insurance and licence dates: record_expiry.',
    input_schema: S({
      action: { type: 'string', enum: ACTIONS },
      spot: str('Spot code.'), skus: list('count_result: every SKU physically there.'), nothing_there: { type: 'boolean' },
      holds: numb('set_spot_capacity: units it holds.'),
      stage: { type: 'string', enum: Object.keys(STAGES) }, days: numb('set_stage_days.'),
      vehicle: str('Truck name. lease: or what is leased.'), kind: { type: 'string', enum: [...Object.keys(DATE_KINDS), 'ticket', 'toll'] },
      due_on: str('truck_date: YYYY-MM-DD.'), done_on: str('Done or completed on.'), due_km: numb('oil_change.'),
      driver: str('truck_check: who checked.'),
      results: { type: 'array', items: S({ item: str(''), ok: { type: 'boolean' }, note: str('') }, ['item', 'ok']) },
      date: str('log_fine: YYYY-MM-DD.'), time: str('log_fine: HH:MM, 24h.'), amount: numb('log_fine.'), reference: str('log_fine.'),
      person: str('training.'), course: str('training.'), expires_on: str('training: YYYY-MM-DD.'), note: str('')
    }, ['action'])
  }
];
export const NAMES_GF = new Set(TOOLS_GF.map((t) => t.name));
export const GATED_GF = new Set(['shop_record']);

export const JOBS_GF = {
  gf_stuck: { label: 'Units stuck before or between the workshop stages', audience: 'office', defaultOn: false, hours: [9, 13], cap: 1 },
  gf_count: { label: 'The shelf to count today, and counts that did not match', audience: 'office', defaultOn: false, hours: [8, 11], cap: 1 },
  gf_space: { label: 'The floor is nearly full', audience: 'office', defaultOn: false, hours: [9, 13], cap: 1 },
  gf_load: { label: 'Evening: tomorrow\'s loading order for each truck', audience: 'office', defaultOn: false, hours: [17, 20], cap: 1 },
  gf_truck_dates: { label: 'Oil changes and leases coming due', audience: 'office', defaultOn: false, hours: [8, 12], cap: 1 },
  gf_training: { label: 'Safety training running out', audience: 'office', defaultOn: false, hours: [8, 12], cap: 1 },
  gf_bills: { label: 'A bill creeping up month after month', audience: 'owner', defaultOn: false, hours: [9, 12], cap: 1, weekday: 'Mon' }
};

// ── Small helpers ───────────────────────────────────────────────────────────
class Plain extends Error {}
const text = (v, max = 300) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const fold = (v) => text(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const words = (v) => text(v).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const given = (v) => v !== undefined && v !== null && v !== '';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`))
  && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
const addDays = (iso, k) => new Date(Date.parse(`${iso}T12:00:00Z`) + k * 86400_000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400_000);
const nowOf = (ctx) => ctx.now || new Date();
const todayOf = (ctx) => torontoToday(nowOf(ctx));
const isOwner = (ctx) => ctx.caller === 'Owner';
const by = (ctx) => ctx.caller || 'Manager (AI)';
const all = async (sql, params) => (await query(sql, params)).rows;
const orEmpty = async (sql, params) => {
  try { return await all(sql, params); } catch (e) { if (/does not exist/i.test(e?.message || '')) return []; throw e; }
};
const answer = (headline, rows = [], extra = {}) => ({
  headline, rows: rows.slice(0, MAX_ROWS), ...(rows.length > MAX_ROWS ? { more: rows.length - MAX_ROWS } : {}), ...extra
});
const dollars = (v) => Number(String(v || '').replace(/[^0-9.]/g, '')) || 0;

export async function ensureGrowFloorSchema() {
  await query(`CREATE TABLE IF NOT EXISTS manager_gf_capacity (
    code text PRIMARY KEY, holds int NOT NULL CHECK (holds > 0), set_by text, set_at timestamptz NOT NULL DEFAULT now())`);
  await query(`CREATE TABLE IF NOT EXISTS manager_gf_truck_dates (
    kind text NOT NULL, subject_key text NOT NULL, subject text NOT NULL, vehicle_id int, done_on date, due_on date, due_km int,
    set_by text, set_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (kind, subject_key))`);
  await query(`CREATE TABLE IF NOT EXISTS manager_gf_fines (
    id serial PRIMARY KEY, kind text NOT NULL, vehicle_id int, vehicle text NOT NULL, at timestamptz NOT NULL,
    amount numeric(10,2), reference text, driver_id int, driver text, note text,
    recorded_by text, recorded_at timestamptz NOT NULL DEFAULT now())`);
  await query(`CREATE TABLE IF NOT EXISTS manager_gf_training (
    person_key text NOT NULL, course_key text NOT NULL, person text NOT NULL, course text NOT NULL,
    completed_on date, expires_on date, note text, set_by text, set_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (person_key, course_key))`);
}

// ── Reading the outside world (swappable for tests) ─────────────────────────
async function trackerRows(ctx) {
  try {
    if (ctx.readTracker) return await ctx.readTracker();
    if (!sheetsConfigured()) throw new Error('it is not connected');
    return await readTrackerRows();
  } catch (e) { throw new Plain(`I could not read the tracker (${e?.message || 'no reason given'}).`); }
}
async function floorUnits(ctx) {
  const f = ctx.floor ? await ctx.floor() : await (await import('./exec-data')).fetchFloor(ctx.fetcher || fetch, 2);
  if (!f.ok) throw new Plain(`I could not read the workshop in RS Ops (${f.error || 'no reason'}).`);
  return f.units;
}
const stageOfUnit = (u) => (u.status === 'draft' ? (u.arrived ? 'test' : 'arrive') : u.status);

async function findTruck(said) {
  const trucks = await all('SELECT id, name, plate FROM vehicles WHERE active = true ORDER BY name');
  const q = fold(said);
  let hits = q ? trucks.filter((v) => fold(v.name) === q || (v.plate && fold(v.plate) === q)) : [];
  if (!hits.length && q) hits = trucks.filter((v) => fold(v.name).includes(q));
  if (!q && trucks.length === 1) hits = trucks;
  if (hits.length !== 1) throw new Plain(trucks.length ? `Which truck: ${trucks.map((v) => v.name).join(', ')}?` : 'No truck is set up in dispatch.');
  return hits[0];
}

// ── 23. Tomorrow's bench ────────────────────────────────────────────────────
const needsTech = (status) => {
  const s = normStatus(status);
  return /untested|not working|diagnos|repair/.test(s) && !isSoldStatus(status) && !isSellableStatus(status)
    && !/part|salvage|scrap|return|sold/.test(s);
};
const firstName = (v) => words(v)[0] || '';

async function bench(input, ctx) {
  const rows = (await trackerRows(ctx)).filter((r) => needsTech(r.status)).map((r) => ({
    sku: r.sku, name: text([r.make, r.model].filter(Boolean).join(' ') || r.description, 60), status: r.status,
    price: dollars(r.price), retail: dollars(r.retail)
  }));
  const worth = (u) => u.retail || u.price;
  rows.sort((a, b) => worth(b) - worth(a) || a.sku.localeCompare(b.sku));
  let techs = (Array.isArray(input.techs) ? input.techs : []).map((t) => text(t, 40)).filter(Boolean);
  if (!techs.length) {
    const cfg = await (await import('./tech-manager')).getTechConfig().catch(() => ({ people: [] }));
    techs = cfg.people.map((p) => text(p.names?.[0] || p.email.split('@')[0], 40));
  }
  const missing = [];
  const feed = await (ctx.bench || (await import('./tech-manager')).fetchBench)().catch((e) => ({ ok: false, error: e?.message }));
  if (!feed?.ok) missing.push(`Who is on which unit now is unknown (${feed?.error || 'RS Ops not read'}).`);
  const holder = new Map((feed?.units || []).filter((u) => u.assignedToName).map((u) => [String(u.id).toUpperCase(), u.assignedToName]));
  const noValue = rows.filter((u) => !worth(u)).length;
  if (noValue) missing.push(`${plural(noValue, 'unit')} with no price or retail, so they sit last.`);
  const unpriced = rows.filter((u) => !u.price).length;
  if (unpriced) missing.push(`${unpriced} not priced yet; ranked by retail.`);
  missing.push('What each one needs and how long it takes is unknown.');
  if (!rows.length) return answer('Nothing on the tracker is waiting for a technician.', [], { missing });

  const lists = new Map(techs.map((t) => [t, []]));
  const loose = [];
  for (const u of rows) {
    const who = holder.get(u.sku.toUpperCase());
    if (!who) { loose.push(u); continue; }
    const t = techs.find((x) => firstName(x) === firstName(who)) || who;
    if (!lists.has(t)) lists.set(t, []);
    lists.get(t).push({ ...u, started: true });
  }
  const names = techs.length ? techs : [];
  for (const u of loose) {
    if (!names.length) break;
    const t = names.reduce((a, b) => (lists.get(b).length < lists.get(a).length ? b : a));
    lists.get(t).push(u);
  }
  const line = (u) => `${u.sku} ${u.name}${u.started ? ' (already on it)' : ''}${isOwner(ctx) && worth(u) ? `, ${u.retail ? `retail ${money(u.retail)}` : `listed ${money(u.price)}`}` : ''}`;
  const out = names.length || lists.size
    ? [...lists].map(([t, units]) => `${t}: ${units.slice(0, 5).map(line).join('; ') || 'nothing'}`)
    : rows.slice(0, MAX_ROWS).map(line);
  if (!names.length) missing.push('I do not know who the techs are. Say their names.');
  return answer(`${plural(rows.length, 'unit')} waiting for a tech. Best money first, a proposal only.`, out, { missing });
}

// ── 24. Stuck in one stage ──────────────────────────────────────────────────
const stageDays = async () => ({ ...STAGE_DAYS, ...(await getSetting(STAGE_SETTING, {})) });

async function stuckUnits(ctx) {
  const limits = await stageDays();
  const now = nowOf(ctx).getTime();
  let undated = 0;
  const rows = [];
  for (const u of await floorUnits(ctx)) {
    const stage = stageOfUnit(u);
    if (!STAGES[stage]) continue;
    const at = Date.parse(u.since || '');
    if (!Number.isFinite(at)) { undated += 1; continue; }
    const days = Math.floor((now - at) / 86400_000);
    if (days > limits[stage]) rows.push({ id: u.id, model: u.model, stage, days, limit: limits[stage], since: u.since, own: u.own !== false });
  }
  rows.sort((a, b) => b.days - a.days);
  return { rows, undated };
}
const stuckLine = (u) => `${u.id}${u.model ? ` ${u.model}` : ''}: ${STAGES[u.stage]} ${u.days} days${u.own ? '' : ' (client unit)'}`;

async function stuck(input, ctx) {
  const r = await stuckUnits(ctx);
  const counts = Object.keys(STAGES).map((s) => [s, r.rows.filter((u) => u.stage === s).length]).filter(([, n]) => n);
  return answer(
    r.rows.length ? `${plural(r.rows.length, 'unit')} stuck: ${counts.map(([s, n]) => `${n} ${STAGES[s]}`).join(', ')}.` : 'Nothing is over its limit.',
    r.rows.map(stuckLine),
    { ...(r.undated ? { missing: [`${plural(r.undated, 'unit')} with no date.`] } : {}), note: 'Limits are my defaults unless he set them.' });
}

// ── 25. Donors for waiting repairs ──────────────────────────────────────────
async function donors(input, ctx) {
  const waiting = (await floorUnits(ctx)).filter((u) => u.own !== false && (u.status === 'parts' || u.status === 'repair'));
  waiting.sort((a, b) => Number(b.status === 'parts') - Number(a.status === 'parts'));
  const salvage = await orEmpty(`SELECT sku, make, model FROM salvage_units WHERE status = 'available' AND COALESCE(model,'') <> ''`);
  const shelf = await orEmpty(
    `SELECT p.id, p.name, p.part_number, p.fits,
            (SELECT COALESCE(SUM(qty),0)::int FROM part_moves m WHERE m.part_id = p.id) AS on_hand,
            (SELECT COALESCE(SUM(qty),0)::int FROM part_requests r WHERE r.part_id = p.id AND r.status IN ('pending','approved')) AS held,
            (SELECT array_agg(s.model) FROM part_moves m JOIN salvage_units s ON upper(s.sku) = upper(m.ref)
              WHERE m.part_id = p.id AND m.reason = 'harvest' AND s.model IS NOT NULL) AS came_from
       FROM parts p`);
  const rows = [];
  let noModel = 0;
  for (const u of waiting) {
    if (!u.model) { noModel += 1; continue; }
    const fits = shelf.filter((p) => p.on_hand - p.held > 0 && [...(p.fits || []), ...(p.came_from || [])].some((m) => modelsMatch(m, u.model)));
    const from = salvage.filter((s) => s.sku !== u.id && modelsMatch(s.model, u.model));
    if (!fits.length && !from.length) continue;
    rows.push([
      `${u.id} ${u.model}:`,
      fits.length ? `shelf has ${fits.slice(0, 3).map((p) => `${p.name}${p.part_number ? ` ${p.part_number}` : ''}`).join(', ')}.` : '',
      from.length ? `Scrap unit${from.length > 1 ? 's' : ''} ${from.slice(0, 3).map((s) => s.sku).join(', ')} same model.` : ''
    ].filter(Boolean).join(' '));
  }
  return answer(
    rows.length ? `${rows.length} of ${plural(waiting.length, 'waiting repair')} may be fixable from what we have.` : `No shelf part or scrap unit matches the ${plural(waiting.length, 'waiting repair')}.`,
    rows,
    {
      ...(noModel ? { missing: [`${plural(noModel, 'unit')} with no model number.`] } : {}),
      note: 'Matched on model only. I do not know which part each needs, or what a scrap unit still has on it.'
    });
}

// ── 26. The day's shelf count ───────────────────────────────────────────────
async function countFacts(ctx) {
  const today = todayOf(ctx);
  const spots = (await listLocations()).filter((s) => s.active && s.count > 0);
  const done = (s) => s.lastCountedAt && torontoToday(new Date(s.lastCountedAt)) === today;
  const todays = spots.find(done) || null;
  const pick = [...spots].sort((a, b) => (Date.parse(a.lastCountedAt || 0) || 0) - (Date.parse(b.lastCountedAt || 0) || 0))[0] || null;
  const audits = await orEmpty(
    `SELECT DISTINCT ON (location) id, location, missing, to_char(counted_at AT TIME ZONE 'America/Toronto', 'YYYY-MM-DD') AS day
       FROM location_audits ORDER BY location, counted_at DESC, id DESC`);
  const open = [];
  for (const a of audits) {
    const skus = Array.isArray(a.missing) ? a.missing : [];
    if (!skus.length) continue;
    // Moved or gone since the count means it was found: only still-recorded-there is a difference.
    const still = (await describeUnits(skus)).filter((u) => u.location === a.location);
    if (still.length) open.push({ id: a.id, spot: a.location, day: a.day, skus: still.map((u) => u.sku) });
  }
  return { today, pick, todays, open };
}
const openLine = (o) => `${o.spot} on ${o.day}: could not find ${o.skus.join(', ')}`;

async function count(input, ctx) {
  const c = await countFacts(ctx);
  const head = c.todays ? `${c.todays.code} was counted today.`
    : c.pick ? `Count ${c.pick.code} today: ${plural(c.pick.count, 'unit')} on record, ${c.pick.lastCountedAt ? `last counted ${torontoToday(new Date(c.pick.lastCountedAt))}` : 'never counted'}.`
      : 'No spot has anything recorded in it, so there is nothing to count.';
  const expect = !c.todays && c.pick
    ? (await describeUnits((await skusIn(c.pick.code)))).slice(0, 10).map((u) => `${u.sku} ${text(u.title, 40)}`.trim()) : [];
  return answer(`${head}${c.open.length ? ` ${plural(c.open.length, 'spot')} still do not match.` : ''}`, c.open.map(openLine), { expected: expect });
}
async function skusIn(code) {
  const rows = await orEmpty(
    `SELECT sku FROM (SELECT DISTINCT ON (sku) sku, location FROM unit_moves ORDER BY sku, moved_at DESC, id DESC) x WHERE location = $1 ORDER BY sku`, [code]);
  return rows.map((r) => r.sku);
}

async function realSpot(said) {
  const code = normCode(said);
  const spots = await listLocations();
  const spot = spots.find((s) => s.code === code && s.active);
  if (!spot) throw new Error(`There is no spot called ${code || '(none given)'}.`);
  return spot;
}
const tryPlain = async (fn) => { try { return await fn(); } catch (e) { throw new Plain(e.message); } };

async function planCount(input, ctx) {
  const spot = await tryPlain(() => realSpot(input.spot));
  const raw = (Array.isArray(input.skus) ? input.skus : []).map((s) => text(s, 60)).filter(Boolean);
  if (!raw.length && input.nothing_there !== true) throw new Plain('Which SKUs are physically there? Or say there is nothing there.');
  const skus = [...new Set(await canonicalSkus(raw))];
  // A misheard SKU must not become a unit standing on a shelf.
  const known = await describeUnits(skus);
  let strangers = known.filter((u) => u.status === 'unknown' && !u.everPlaced).map((u) => u.sku);
  if (strangers.length) {
    const sheet = await trackerRows(ctx).catch(() => []);
    const on = new Set(sheet.map((r) => r.sku.toUpperCase()));
    strangers = strangers.filter((s) => !on.has(s.toUpperCase()));
  }
  if (strangers.length) throw new Plain(`I do not know ${strangers.join(', ')}. Read the sticker again.`);
  const there = await skusIn(spot.code);
  const present = (await describeUnits(there)).filter((u) => u.location === spot.code).map((u) => u.sku);
  const missing = present.filter((s) => !skus.includes(s));
  const extra = skus.filter((s) => !present.includes(s));
  const summary = `${plural(skus.length, 'unit')} counted in ${spot.code}${missing.length ? `; NOT found: ${missing.join(', ')}` : ''}${extra.length ? `; also there, so I record them there: ${extra.join(', ')}` : ''}${!missing.length && !extra.length ? ', matching the record' : ''}`;
  return {
    line: `record this count: ${summary}`, said: `count saved: ${summary}`, detail: { spot: spot.code, missing, extra },
    run: () => countSpot({ code: spot.code, skus, byName: by(ctx) })
  };
}

// ── 27. How full the floor is ───────────────────────────────────────────────
async function spaceFacts() {
  const caps = new Map((await orEmpty('SELECT code, holds FROM manager_gf_capacity')).map((r) => [r.code, r.holds]));
  const spots = (await listLocations()).filter((s) => s.active);
  const set = spots.filter((s) => caps.has(s.code)).map((s) => ({ code: s.code, count: s.count, holds: caps.get(s.code) }));
  const held = set.reduce((a, s) => a + s.count, 0);
  const holds = set.reduce((a, s) => a + s.holds, 0);
  const full = set.filter((s) => s.count / s.holds >= NEARLY_FULL).sort((a, b) => b.count / b.holds - a.count / a.holds);
  const unset = spots.filter((s) => !caps.has(s.code) && s.count > 0);
  return { set, held, holds, full, unset };
}
async function toClear(codes) {
  const rows = [];
  for (const code of codes.slice(0, 4)) {
    const units = (await describeUnits(await skusIn(code))).filter((u) => u.location === code);
    const sold = units.filter((u) => u.status === 'sold');
    const scrap = units.filter((u) => u.status === 'salvage');
    const oldest = units.filter((u) => u.status !== 'sold' && u.status !== 'salvage')
      .sort((a, b) => String(a.movedAt).localeCompare(String(b.movedAt))).slice(0, 2);
    const bits = [
      sold.length ? `sold, send out or stage: ${sold.slice(0, 3).map((u) => u.sku).join(', ')}` : '',
      scrap.length ? `scrap to part out: ${scrap.slice(0, 3).map((u) => u.sku).join(', ')}` : '',
      oldest.length ? `sat longest: ${oldest.map((u) => u.sku).join(', ')}` : ''
    ].filter(Boolean);
    if (bits.length) rows.push(`${code}: ${bits.join('; ')}`);
  }
  return rows;
}
async function space() {
  const f = await spaceFacts();
  if (!f.set.length) {
    return answer('I cannot say how full we are: no spot has a capacity. Tell me how many units a spot holds.', f.unset.map((s) => `${s.code}: ${plural(s.count, 'unit')} on record`));
  }
  const pct = Math.round((f.held / f.holds) * 100);
  return answer(
    `${f.held >= f.holds * NEARLY_FULL ? 'Nearly full: ' : ''}${f.held} of ${f.holds} places used (${pct} percent) in the ${plural(f.set.length, 'spot')} you sized.${f.full.length ? ` ${plural(f.full.length, 'spot')} nearly full.` : ''}`,
    [...f.full.map((s) => `${s.code}: ${s.count} of ${s.holds}`), ...(await toClear(f.full.map((s) => s.code)))],
    f.unset.length ? { missing: [`${plural(f.unset.length, 'spot')} holding units have no capacity, so they are not in that figure.`] } : {});
}
async function planCapacity(input, ctx) {
  const spot = await tryPlain(() => realSpot(input.spot));
  const holds = Number(input.holds);
  if (!Number.isInteger(holds) || holds < 1 || holds > 500) throw new Plain(`How many units does ${spot.code} hold?`);
  const line = `${spot.code} holds ${holds}`;
  return {
    line: `remember that ${line}`, said: line, detail: { spot: spot.code, holds },
    run: () => query(`INSERT INTO manager_gf_capacity (code, holds, set_by) VALUES ($1,$2,$3)
      ON CONFLICT (code) DO UPDATE SET holds = EXCLUDED.holds, set_by = EXCLUDED.set_by, set_at = now()`, [spot.code, holds, by(ctx)])
  };
}
async function planStageDays(input) {
  const days = Number(input.days);
  if (!STAGES[input.stage]) throw new Plain(`Which stage? ${Object.keys(STAGES).join(', ')}.`);
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new Plain('After how many days is it stuck?');
  const line = `a unit ${STAGES[input.stage]} is stuck after ${plural(days, 'day')}`;
  return {
    line: `remember that ${line}`, said: line, detail: { stage: input.stage, days },
    run: async () => setSetting(STAGE_SETTING, { ...(await getSetting(STAGE_SETTING, {})), [input.stage]: days })
  };
}

// ── 29 and 32. Truck dates and renewals ─────────────────────────────────────
const ownDates = () => orEmpty(`SELECT kind, subject, subject_key, vehicle_id, done_on::text AS done_on, due_on::text AS due_on, due_km FROM manager_gf_truck_dates`);
const lastKm = async (vehicleId) => (await orEmpty(
  'SELECT max(GREATEST(COALESCE(end_km,0), COALESCE(start_km,0)))::int AS km FROM driver_shifts WHERE vehicle_id = $1', [vehicleId]))[0]?.km || null;

async function truckDates(input, ctx) {
  const today = todayOf(ctx);
  const trucks = await all('SELECT id, name FROM vehicles WHERE active = true ORDER BY name');
  const own = await ownDates();
  const plates = await orEmpty(`SELECT subject_key, expires_on::text AS d FROM manager_expiries WHERE kind = 'plate'`);
  const safety = await orEmpty(`SELECT subject_key, expires_on::text AS d FROM manager_renewals WHERE kind = 'vehicle_safety'`);
  const say = (d) => (!d ? 'not recorded' : d < today ? `OVERDUE since ${d}` : d);
  const rows = [];
  for (const v of trucks) {
    const key = fold(v.name);
    const oil = own.find((r) => r.kind === 'oil_change' && r.subject_key === key);
    const km = oil?.due_km ? await lastKm(v.id) : null;
    const oilWords = !oil ? 'not recorded' : [
      oil.due_on ? say(oil.due_on) : '', oil.due_km ? `at ${oil.due_km} km${km ? ` (last reading ${km})` : ' (no reading)'}` : '',
      !oil.due_on && !oil.due_km ? `done ${oil.done_on}, next not set` : ''
    ].filter(Boolean).join(', ');
    rows.push(`${v.name}: oil ${oilWords}; sticker ${say(plates.find((r) => r.subject_key === key)?.d)}; safety ${say(safety.find((r) => r.subject_key === key)?.d)}`);
  }
  return answer(trucks.length ? `${plural(trucks.length, 'truck')}. Dates are the ones you recorded.` : 'No truck is set up in dispatch.', rows);
}

async function planTruckDate(input, ctx) {
  const kind = input.kind;
  if (!DATE_KINDS[kind]) throw new Plain('Oil change, plate sticker, safety inspection or lease?');
  for (const k of ['due_on', 'done_on']) if (given(input[k]) && !isDay(input[k])) throw new Plain('I need the date as year, month and day.');
  const dueKm = given(input.due_km) ? Number(input.due_km) : null;
  if (dueKm != null && !(Number.isInteger(dueKm) && dueKm > 0 && dueKm < 2_000_000)) throw new Plain('That odometer reading does not look right.');
  const due = input.due_on || null;
  const done = input.done_on || null;
  if (done && done > todayOf(ctx)) throw new Plain('That done date is in the future.');
  if (kind === 'oil_change' ? !(due || done || dueKm) : !due) throw new Plain(`What date is the ${DATE_KINDS[kind]}${kind === 'oil_change' ? ' done or due' : ' due'}?`);
  let truck = null;
  let subject = text(input.vehicle, 60);
  if (kind === 'lease') {
    truck = await findTruck(input.vehicle).catch(() => null);
    if (truck && subject) subject = truck.name; else truck = null;
    if (!fold(subject)) throw new Plain('The lease of what?');
  } else {
    truck = await findTruck(input.vehicle);
    subject = truck.name;
  }
  const line = `${DATE_KINDS[kind]} for ${subject}: ${[done ? `done ${done}` : '', due ? `due ${due}` : '', dueKm ? `due at ${dueKm} km` : ''].filter(Boolean).join(', ')}`;
  // Sticker and safety live where the other renewal warnings already read them.
  const run = async () => {
    if (kind === 'plate_sticker') {
      await ensureExpirySchema();
      return query(`INSERT INTO manager_expiries (kind, subject, subject_key, expires_on, set_by) VALUES ('plate',$1,$2,$3,$4)
        ON CONFLICT (kind, subject_key) DO UPDATE SET expires_on = EXCLUDED.expires_on, set_by = EXCLUDED.set_by, set_at = now()`, [subject, fold(subject), due, by(ctx)]);
    }
    if (kind === 'safety') {
      await ensureRiskSchema();
      return query(`INSERT INTO manager_renewals (kind, subject, subject_key, expires_on, set_by) VALUES ('vehicle_safety',$1,$2,$3,$4)
        ON CONFLICT (kind, subject_key) DO UPDATE SET expires_on = EXCLUDED.expires_on, set_by = EXCLUDED.set_by, set_at = now()`, [subject, fold(subject), due, by(ctx)]);
    }
    return query(`INSERT INTO manager_gf_truck_dates (kind, subject_key, subject, vehicle_id, done_on, due_on, due_km, set_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (kind, subject_key) DO UPDATE SET done_on = EXCLUDED.done_on, due_on = EXCLUDED.due_on, due_km = EXCLUDED.due_km,
        set_by = EXCLUDED.set_by, set_at = now()`, [kind, fold(subject), subject, truck?.id || null, done, due, dueKm, by(ctx)]);
  };
  return { line: `record ${line}`, said: line, detail: { kind, subject }, run };
}

async function dueOwn(today, withinDays) {
  const out = [];
  for (const r of await ownDates()) {
    const what = `${r.subject}: ${DATE_KINDS[r.kind]}`;
    if (r.due_on && daysBetween(today, r.due_on) <= withinDays) {
      out.push({ key: `${r.kind}:${r.subject_key}:${r.due_on}:${r.due_on < today ? 'over' : 'due'}`, line: `${what} ${r.due_on < today ? 'was due' : 'due'} ${r.due_on}` });
    }
    if (r.due_km && r.vehicle_id) {
      const km = await lastKm(r.vehicle_id);
      if (km && km >= r.due_km - 500) out.push({ key: `${r.kind}:${r.subject_key}:km${r.due_km}`, line: `${what} due at ${r.due_km} km, last reading ${km}` });
    }
  }
  return out;
}

async function renewals(input, ctx) {
  const today = todayOf(ctx);
  const r = await renewalsRK({ today });
  const mine = (await ownDates()).filter((x) => x.kind === 'lease' && x.due_on);
  const dates = [
    ...r.dates.map((d) => ({ subject: d.subject, what: d.what || RENEWAL_KINDS[d.kind] || d.kind, on: d.expires_on })),
    ...mine.map((d) => ({ subject: d.subject, what: 'lease', on: d.due_on }))
  ].sort((a, b) => a.on.localeCompare(b.on));
  const soon = dates.filter((d) => daysBetween(today, d.on) <= 60);
  const missing = r.gaps.slice(0, 5).map((g) => g.text);
  if (!mine.length) missing.push('No lease date recorded.');
  if (r.notRead.length) missing.push(`Could not read: ${r.notRead.join(', ')}.`);
  return answer(soon.length ? `${plural(soon.length, 'renewal')} due within 60 days or past.` : dates.length ? 'Nothing on record is due within 60 days.' : 'No renewal dates are on record.',
    (soon.length ? soon : dates).map((d) => `${d.subject}: ${d.what} ${d.on < today ? 'EXPIRED' : 'on'} ${d.on}`), { missing });
}

// ── 30. The daily truck check ───────────────────────────────────────────────
const itemFor = (said) => {
  const q = fold(said);
  return CHECK_ITEMS.find((i) => fold(i) === q) || (q.length >= 4 ? CHECK_ITEMS.find((i) => fold(i).includes(q)) : null) || null;
};
async function checkSteps(input) {
  const truck = await findTruck(input.vehicle);
  const done = new Set((Array.isArray(input.answered) ? input.answered : []).map(itemFor).filter(Boolean));
  const next = CHECK_ITEMS.find((i) => !done.has(i));
  return {
    headline: next ? `${truck.name}: ${next}. All good?` : `That is every item on ${truck.name}. Read me anything wrong, then say yes to save.`,
    item: next || null, progress: `${done.size} of ${CHECK_ITEMS.length}`, say: 'Ask one item at a time. Save with shop_record truck_check.'
  };
}
async function planTruckCheck(input, ctx) {
  const truck = await findTruck(input.vehicle);
  const seen = new Map();
  for (const r of Array.isArray(input.results) ? input.results : []) {
    const item = itemFor(r?.item);
    if (!item || typeof r.ok !== 'boolean') continue;
    seen.set(item, { ok: r.ok, note: text(r.note, 150) });
  }
  const defects = [...seen].filter(([, r]) => !r.ok).map(([item, r]) => `${item}${r.note ? `: ${r.note}` : ''}`);
  const left = CHECK_ITEMS.filter((i) => !seen.has(i));
  // A failed item is saved at once; only a clean bill needs every item.
  if (left.length && !defects.length) throw new Plain(`Not checked yet: ${left.join(', ')}.`);
  const driver = text(input.driver, 60) || (isOwner(ctx) ? '' : text(ctx.caller, 60));
  const line = defects.length
    ? `record on ${truck.name}: ${defects.join('; ')}, and email the office${left.length ? ` (${left.length} items not checked)` : ''}`
    : `record that ${truck.name} passed all ${CHECK_ITEMS.length} items`;
  const run = async () => {
    const r = await recordInspection({ vehicle: truck.name, driver, defects, all_ok: !defects.length }, { today: todayOf(ctx), by: by(ctx), mail: ctx.mail });
    if (r.error) throw new Plain(r.error);
    return { said: `${r.said}${r.warning ? `. ${r.warning}` : ''}` };
  };
  return { line, said: line, detail: { vehicle: truck.name, defects }, run };
}

// ── 31. Tickets and tolls ───────────────────────────────────────────────────
async function planFine(input, ctx) {
  if (!['ticket', 'toll'].includes(input.kind)) throw new Plain('Is it a ticket or a toll?');
  const truck = await findTruck(input.vehicle);
  if (!isDay(input.date) || input.date > todayOf(ctx)) throw new Plain('What date was it?');
  const time = /^([01]?\d|2[0-3]):[0-5]\d$/.test(text(input.time)) ? text(input.time) : null;
  if (!time) throw new Plain('What time was it? I need it to know who had the truck.');
  const amount = given(input.amount) ? Number(input.amount) : null;
  if (amount != null && !(amount >= 0 && amount < 100000)) throw new Plain('How much is it?');
  const reference = text(input.reference, 60) || null;
  const dupe = reference ? await orEmpty('SELECT id FROM manager_gf_fines WHERE kind = $1 AND lower(reference) = lower($2)', [input.kind, reference]) : [];
  const same = await orEmpty(
    `SELECT id FROM manager_gf_fines WHERE kind = $1 AND vehicle_id = $2 AND at = ($3::date + $4::time) AT TIME ZONE 'America/Toronto'`,
    [input.kind, truck.id, input.date, time]);
  if (dupe.length || same.length) throw new Plain(`That ${input.kind} is already logged, number ${(dupe[0] || same[0]).id}.`);
  await ensureShiftSchema();
  const on = await all(
    `SELECT DISTINCT u.id, COALESCE(NULLIF(u.name,''), 'a driver with no name') AS name FROM driver_shifts s JOIN users u ON u.id = s.user_id
      WHERE s.vehicle_id = $1 AND s.driving = true
        AND s.started_at <= ($2::date + $3::time) AT TIME ZONE 'America/Toronto'
        AND COALESCE(s.ended_at, s.started_at + interval '16 hours') >= ($2::date + $3::time) AT TIME ZONE 'America/Toronto'`,
    [truck.id, input.date, time]);
  const driver = on.length === 1 ? on[0] : null;
  const who = driver ? `${driver.name} was driving` : on.length ? `more than one on shift (${on.map((d) => d.name).join(', ')}), so no driver named` : 'nobody was clocked in on it, so no driver named';
  const line = `${input.kind} on ${truck.name}, ${input.date} at ${time}${amount != null ? `, ${money(amount)}` : ''}: ${who}`;
  return {
    line: `log a ${line}. Pay is not touched`, said: `logged ${line}. Pay is not touched`,
    detail: { vehicle: truck.name, driver: driver?.name || null },
    run: () => query(
      `INSERT INTO manager_gf_fines (kind, vehicle_id, vehicle, at, amount, reference, driver_id, driver, note, recorded_by)
       VALUES ($1,$2,$3,($4::date + $5::time) AT TIME ZONE 'America/Toronto',$6,$7,$8,$9,$10,$11)`,
      [input.kind, truck.id, truck.name, input.date, time, amount == null ? null : round2(amount), reference, driver?.id || null, driver?.name || null, text(input.note, 200) || null, by(ctx)])
  };
}
async function fines(input, ctx) {
  const rows = await orEmpty(
    `SELECT kind, vehicle, driver, amount::float AS amount, to_char(at AT TIME ZONE 'America/Toronto', 'YYYY-MM-DD HH24:MI') AS at
       FROM manager_gf_fines ORDER BY manager_gf_fines.at DESC LIMIT 60`);
  const total = rows.reduce((a, r) => a + (r.amount || 0), 0);
  return answer(
    rows.length ? `${plural(rows.length, 'ticket or toll', 'tickets and tolls')} logged${isOwner(ctx) ? `, ${money(total)} in all` : ''}.` : 'No ticket or toll is logged.',
    rows.map((r) => `${r.at} ${r.kind}, ${r.vehicle}, ${r.driver || 'driver unknown'}${isOwner(ctx) && r.amount != null ? `, ${money(r.amount)}` : ''}`),
    { note: 'Nothing is taken off anyone\'s pay.' });
}

// ── 33. Training records ────────────────────────────────────────────────────
const trainingRows = () => orEmpty(`SELECT person, person_key, course, course_key, completed_on::text AS completed_on, expires_on::text AS expires_on FROM manager_gf_training ORDER BY person, course`);
const trainingLine = (r, today) => `${r.person}: ${r.course}, ${r.expires_on ? `${r.expires_on < today ? 'EXPIRED' : 'expires'} ${r.expires_on}` : `done ${r.completed_on}, no expiry recorded`}`;

async function training(input, ctx) {
  const today = todayOf(ctx);
  let rows = await trainingRows();
  if (text(input.person)) {
    const w = words(input.person);
    rows = rows.filter((r) => w.every((x) => words(r.person).includes(x)));
    return answer(rows.length ? `${plural(rows.length, 'record')} for ${text(input.person)}.` : `I have no training record for ${text(input.person)}.`,
      rows.map((r) => trainingLine(r, today)), { note: TRAINING_NOTE });
  }
  const soon = rows.filter((r) => r.expires_on && daysBetween(today, r.expires_on) <= 60);
  const staff = await orEmpty(
    `SELECT name FROM users WHERE is_driver = true AND COALESCE(name,'') <> ''
     UNION SELECT name FROM employees WHERE active = true AND COALESCE(name,'') <> ''`);
  const have = new Set(rows.map((r) => r.person_key));
  const none = staff.map((s) => s.name).filter((n) => !have.has(fold(n))).sort();
  return answer(soon.length ? `${plural(soon.length, 'training record')} expired or due within 60 days.` : rows.length ? 'No recorded training is due within 60 days.' : 'No training is recorded.',
    (soon.length ? soon : rows).map((r) => trainingLine(r, today)),
    { ...(none.length ? { nothingOnFileFor: none.slice(0, 10) } : {}), note: `${TRAINING_NOTE} A WSIB clearance date goes in with risk_record.` });
}
async function planTraining(input, ctx) {
  const person = text(input.person, 80);
  const course = text(input.course, 100);
  if (!fold(person)) throw new Plain('Who took it?');
  if (!fold(course)) throw new Plain('Which course?');
  const done = input.done_on || null;
  const expires = input.expires_on || null;
  for (const d of [done, expires]) if (d && !isDay(d)) throw new Plain('I need the date as year, month and day.');
  if (!done && !expires) throw new Plain('When was it done, or when does it expire?');
  if (done && done > todayOf(ctx)) throw new Plain('That done date is in the future.');
  if (done && expires && expires < done) throw new Plain('It expires before it was done. Check the dates.');
  const line = `${person}: ${course}${done ? `, done ${done}` : ''}${expires ? `, expires ${expires}` : ', no expiry given'}`;
  return {
    line: `record training, ${line}`, said: `recorded ${line}`, detail: { person, course },
    run: () => query(
      `INSERT INTO manager_gf_training (person_key, course_key, person, course, completed_on, expires_on, note, set_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (person_key, course_key) DO UPDATE SET completed_on = COALESCE(EXCLUDED.completed_on, manager_gf_training.completed_on),
         expires_on = EXCLUDED.expires_on, note = EXCLUDED.note, set_by = EXCLUDED.set_by, set_at = now()`,
      [fold(person), fold(course), person, course, done, expires, text(input.note, 200) || null, by(ctx)])
  };
}

// ── 34. Rising bills ────────────────────────────────────────────────────────
const BILL = /utilit|hydro|enbridge|alectra|elexicon|phone|internet|rogers|bell|telus|fido|koodo|software|subscription|hosting|google|microsoft|adobe|vercel|twilio|resend|anthropic|openai|elevenlabs|shopify|intuit|quickbooks|zoom|insurance|security/i;

// Three finished months in a row, each higher than the one before: a creep a single jump check misses.
async function creeping(today) {
  await (await import('./finance')).ensureFinanceSchema();
  const rows = await all(
    `SELECT to_char(incurred_on,'YYYY-MM') AS month, COALESCE(category,'') AS category,
            COALESCE(NULLIF(payee_override,''), NULLIF(payee,''), NULLIF(vendor,''), '') AS vendor,
            (amount + COALESCE(tax,0))::float AS amount
       FROM expenses WHERE incurred_on > $1::date - 130 AND incurred_on <= $1::date AND amount > 0`, [today]);
  const months = [];
  let m = `${today.slice(0, 7)}-01`;
  for (let i = 0; i < 3; i += 1) { m = `${addDays(m, -1).slice(0, 7)}-01`; months.unshift(m.slice(0, 7)); }
  const groups = new Map();
  for (const r of rows) {
    if (!BILL.test(`${r.category} ${r.vendor}`)) continue;
    const key = fold(r.vendor).replace(/\d+/g, '') || fold(r.category);
    const g = groups.get(key) || { key, who: r.vendor || r.category, totals: new Map() };
    g.totals.set(r.month, (g.totals.get(r.month) || 0) + r.amount);
    groups.set(key, g);
  }
  const out = [];
  for (const g of groups.values()) {
    const [a, b, c] = months.map((x) => g.totals.get(x));
    if (!(a > 0 && b > a && c > b && c >= a * 1.1 && c - a >= 10)) continue;
    out.push({ key: `${g.key}:${months[2]}`, line: `${text(g.who, 50)}: ${money(a)}, then ${money(b)}, then ${money(c)}` });
  }
  return out;
}
async function bills(input, ctx) {
  if (!isOwner(ctx)) throw new Plain(OWNER_ONLY);
  const today = todayOf(ctx);
  const missing = [];
  const up = await creeping(today);
  const jumps = await billJumpsRK({ today }).then((r) => r.jumps).catch((e) => { missing.push(`Jumps could not be checked (${e?.message || 'no reason'}).`); return []; });
  const rows = [
    ...jumps.map((j) => `Jumped: ${text(j.who, 50)} ${money(j.total)} in ${j.month}, usually ${money(j.usual)}`),
    ...up.map((u) => `Creeping up: ${u.line}`)
  ];
  return answer(rows.length ? `${plural(rows.length, 'bill')} going up.` : 'I see no bill going up in the expense records.', rows,
    { ...(missing.length ? { missing } : {}), note: 'Includes tax. Only what is in the expense records.' });
}

// ── Scheduled emails: each problem once ─────────────────────────────────────
const mark = (key) => createHash('sha1').update(String(key)).digest('base64url').slice(0, 10);
async function onceEach(job, problems, subject, { to = SERVICE_EMAIL, intro = '', link = '/admin' } = {}) {
  if (!problems.length) return [];
  const sent = new Set((await orEmpty('SELECT ref FROM manager_auto_sends WHERE job = $1', [job])).flatMap((r) => String(r.ref).split('.')));
  const take = problems.filter((p) => !sent.has(mark(p.key))).slice(0, 30);
  if (!take.length) return [];
  return [{
    ref: take.map((p) => mark(p.key)).join('.'), channel: 'email', to, subject, label: subject,
    body: take.map((p) => p.line).join('\n'),
    html: `${intro ? `<p>${esc(intro)}</p>` : ''}<ul>${take.map((p) => `<li>${esc(p.line)}</li>`).join('')}</ul><p><a href="${SITE_URL}${link}">Open it</a></p>`
  }];
}

export const PLANS_GF = {
  async gf_stuck(ctx = {}) {
    if (!hasDb()) return [];
    // Cleaning and repair already have their own email (floor_stuck).
    let rows;
    try { ({ rows } = await stuckUnits(ctx)); }
    catch (e) {
      if (/is not set/.test(e.message)) return []; // RS Ops is not connected here: nothing to check
      throw e;
    }
    return onceEach('gf_stuck', rows.filter((u) => u.stage !== 'cleaning' && u.stage !== 'repair')
      .map((u) => ({ key: `${u.id}:${u.stage}:${u.since}`, line: stuckLine(u) })), 'Units stuck in one stage');
  },
  async gf_count(ctx = {}) {
    if (!hasDb()) return [];
    const c = await countFacts(ctx);
    const problems = [
      ...(!c.todays && c.pick ? [{ key: `count:${c.today}`, line: `Count ${c.pick.code} today (${plural(c.pick.count, 'unit')} on record)` }] : []),
      ...c.open.map((o) => ({ key: `diff:${o.id}:${c.today}`, line: openLine(o) }))
    ];
    return onceEach('gf_count', problems, `Shelf count ${c.today}`, { link: '/admin/warehouse' });
  },
  async gf_space(ctx = {}) {
    if (!hasDb()) return [];
    const f = await spaceFacts();
    if (!f.full.length) return [];
    const week = addDays(todayOf(ctx), -((new Date(`${todayOf(ctx)}T12:00:00Z`).getUTCDay() + 6) % 7));
    const clear = await toClear(f.full.map((s) => s.code));
    return onceEach('gf_space', [
      ...f.full.map((s) => ({ key: `${week}:${s.code}`, line: `${s.code}: ${s.count} of ${s.holds}` })),
      ...clear.map((line) => ({ key: `${week}:clear:${line}`, line }))
    ], 'The floor is nearly full', { link: '/admin/warehouse' });
  },
  async gf_load(ctx = {}) {
    if (!hasDb()) return [];
    const day = addDays(todayOf(ctx), 1);
    const r = await runToolFL('floor_help', { report: 'load', date: day }, { now: nowOf(ctx) });
    if (r.error || !r.runs?.length) return [];
    return onceEach('gf_load', r.runs.filter((x) => x.load.length).map((x) => ({
      key: `${day}:${x.driver}`,
      line: `${x.driver}, load in this order: ${x.load.map((l) => `${l.load}. ${l.item}${l.from ? ` from ${l.from}` : ''} (drop ${l.drop})`).join('; ')}`
    })), `Loading order for ${day}`, { to: dispatchDesk(), intro: 'Last drop goes on first.', link: '/admin/dispatch' });
  },
  async gf_truck_dates(ctx = {}) {
    if (!hasDb()) return [];
    return onceEach('gf_truck_dates', await dueOwn(todayOf(ctx), 14), 'Truck service and leases coming due', { link: '/admin/dispatch' });
  },
  async gf_training(ctx = {}) {
    if (!hasDb()) return [];
    const today = todayOf(ctx);
    const due = (await trainingRows()).filter((r) => r.expires_on && daysBetween(today, r.expires_on) <= 30);
    return onceEach('gf_training', due.map((r) => ({
      key: `${r.person_key}:${r.course_key}:${r.expires_on}:${r.expires_on < today ? 'over' : 'due'}`, line: trainingLine(r, today)
    })), 'Training running out', { intro: TRAINING_NOTE });
  },
  async gf_bills(ctx = {}) {
    if (!hasDb()) return [];
    return onceEach('gf_bills', await creeping(todayOf(ctx)), 'Bills creeping up', { intro: 'Three months in a row, tax included.', link: '/admin/financial' });
  }
};

// ── Doors ───────────────────────────────────────────────────────────────────
const READ = {
  bench, stuck, donors, count, space, truck_dates: truckDates, truck_check_steps: checkSteps, fines, renewals, training, bills
};
const PLAN = {
  count_result: planCount, set_spot_capacity: planCapacity, set_stage_days: planStageDays, truck_date: planTruckDate,
  truck_check: planTruckCheck, log_fine: planFine, training: planTraining
};
const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('manager grow floor failed', e?.message || e);
  return { error: `I could not work that out from the records (${e?.message || 'unknown error'}).` };
};
async function planAction(input, ctx) {
  if (!Object.hasOwn(PLAN, input.action)) throw new Plain(`Which one? ${ACTIONS.join(', ')}.`);
  if (!hasDb()) throw new Plain('I cannot reach the records right now.');
  return PLAN[input.action](input, ctx);
}

export async function readBackGF(name, input = {}, ctx = {}) {
  if (name !== 'shop_record') return name;
  try { return (await planAction(input, { caller: 'Owner', ...ctx })).line; }
  catch (e) { return `change nothing, because: ${failed(e).error}`; }
}
export async function precheckGF(name, input = {}, ctx = {}) {
  if (name !== 'shop_record') return null;
  try { await planAction(input, { caller: 'Owner', ...ctx }); return null; }
  catch (e) { return failed(e); }
}
export async function runToolGF(name, input = {}, ctx = {}, said = async () => {}) {
  if (!NAMES_GF.has(name)) return { error: 'Unknown tool.' };
  if (!hasDb()) return { error: 'I cannot reach the records right now.' };
  try {
    if (name === 'shop_check') {
      if (!Object.hasOwn(READ, input.report)) return { error: `Which one? ${REPORTS.join(', ')}.` };
      return await READ[input.report](input, ctx);
    }
    const p = await planAction(input, ctx);
    if (ctx.dry) return { ok: true, said: `I would ${p.line}` };
    await ensureGrowFloorSchema();
    const r = await p.run();
    const out = r?.said || p.said;
    await said(ctx.callId, ctx.dept, name, out, { action: input.action, ...(p.detail || {}) });
    return { ok: true, said: out };
  } catch (e) { return failed(e); }
}
