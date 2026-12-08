// The Manager on the floor: talks a cleaner or tech through intake, suggests a
// cosmetic grade from photos, says what to load first, flags deliveries likely to
// fail, keeps the list of tools and supplies running low, and plans parts for
// the repairs coming up.
//
// TWO tools, so the phone prompt stays small. `floor_help` only reads.
// `floor_record` writes to this file's own three tables (and a line on a stop's
// history) after his yes. NOTHING here marks a unit tested, clean or sellable,
// writes a Condition, moves a unit or part, places an order, or rings or texts a
// customer: there is no function in this file that could.
//
// Do NOT import manager-auto* from here: they merge JOBS_FL and PLANS_FL in.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { readTrackerRows, sheetsConfigured } from './sheets';
import { ensureJobSchema, noteJobEvent, FAIL_REASONS } from './jobs';
import { reorderReport } from './reorder';
import { torontoToday, formatPhone, SERVICE_EMAIL } from './constants';
import { SITE_URL } from './site';
import { normalizeMake } from './make';
import { normalizeCategory } from './category';
import { searchStockUnits, isSoldStatus, modelsMatch } from './stock-match';
import { specFor, sizeLine } from './model-specs';

const REPORTS = ['intake', 'grade', 'load', 'fail_risk', 'supplies', 'parts_plan'];
const ACTIONS = ['intake_note', 'supply_set', 'supply_low', 'supply_ok', 'supply_remove', 'customer_confirmed'];
const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description = '') => ({ type: 'string', description });
const numb = (description = '') => ({ type: 'number', description });
const ANSWERS = {
  type: 'array', description: 'intake: every step answered so far, in the person\'s own words.',
  items: S({ step: str('The step key you were given.'), answer: str() }, ['step', 'answer'])
};

export const TOOLS_FL = [
  {
    name: 'floor_help',
    description: 'Read only. intake: next step for a cleaner or tech. grade: cosmetic grade from photos. load: what goes on each truck first. fail_risk: deliveries likely to fail. supplies: running low. parts_plan: parts to buy.',
    input_schema: S({
      report: { type: 'string', enum: REPORTS },
      unit: str('intake, grade: SKU or model.'), role: { type: 'string', enum: ['cleaner', 'tech'] },
      category: str('intake: if the unit is not found.'), answers: ANSWERS,
      date: str('load, fail_risk: YYYY-MM-DD.'), driver: str('load: one truck only.'), days: numb('fail_risk: days ahead (2).')
    }, ['report'])
  },
  {
    name: 'floor_record',
    description: 'Write after his yes: intake notes, a tool or supply (count, low level, low, restocked, remove), or that a customer confirmed a stop. Marks nothing tested or sellable. Contacts nobody.',
    input_schema: S({
      action: { type: 'string', enum: ACTIONS },
      unit: str('intake_note: SKU.'), role: { type: 'string', enum: ['cleaner', 'tech'] }, answers: ANSWERS,
      item: str('supply: its name.'), count: numb('supply_set: how many now.'), low_at: numb('supply_set: say it is low at this many.'),
      kind: { type: 'string', enum: ['tool', 'consumable'] },
      job_number: str('customer_confirmed.'), note: str()
    }, ['action'])
  }
];
export const NAMES_FL = new Set(TOOLS_FL.map((t) => t.name));
export const GATED_FL = new Set(['floor_record']);

export const JOBS_FL = {
  fl_fail_risk: { label: 'Afternoon: deliveries likely to fail, with the call to make', audience: 'office', defaultOn: false, hours: [14, 19], cap: 1 },
  fl_supplies_low: { label: 'Weekly: tools and supplies running low', audience: 'office', defaultOn: true, hours: [8, 12], cap: 1, weekday: 'Mon' },
  fl_parts_plan: { label: 'Weekly: parts to buy for the repairs coming up', audience: 'office', defaultOn: false, hours: [8, 12], cap: 1, weekday: 'Mon' }
};

// ── Small helpers ───────────────────────────────────────────────────────────
class Plain extends Error {}
const text = (v) => String(v ?? '').trim();
const up = (v) => text(v).toUpperCase();
const fold = (v) => text(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const words = (v) => text(v).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const given = (v) => v !== undefined && v !== null && v !== '';
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(text(d)) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`));
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const hm = (t) => (t ? String(t).slice(0, 5) : null);
const digits = (v) => text(v).replace(/\D/g, '').slice(-10);
const missingTable = (e) => /does not exist/i.test(e?.message || '');
const orEmpty = async (sql, params) => {
  try { return (await query(sql, params)).rows; } catch (e) { if (missingTable(e)) return []; throw e; }
};
const needDb = () => { if (!hasDb()) throw new Plain('The database is not connected.'); };
const who = (ctx) => ctx.by || ctx.caller || 'Manager (on the owner\'s instruction)';

export async function ensureFloorMoreSchema() {
  await query(`CREATE TABLE IF NOT EXISTS manager_intake_notes (
    id serial PRIMARY KEY, sku text NOT NULL, role text NOT NULL, answers jsonb NOT NULL,
    recorded_by text, recorded_at timestamptz NOT NULL DEFAULT now())`);
  await query(`CREATE TABLE IF NOT EXISTS manager_supplies (
    key text PRIMARY KEY, name text NOT NULL, kind text NOT NULL DEFAULT 'consumable',
    qty numeric(10,1), low_at numeric(10,1), flagged boolean NOT NULL DEFAULT false, note text,
    updated_by text, updated_at timestamptz NOT NULL DEFAULT now())`);
  await query(`CREATE TABLE IF NOT EXISTS manager_stop_confirms (
    job_id int NOT NULL, job_date date NOT NULL, note text, confirmed_by text,
    confirmed_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (job_id, job_date))`);
}

// ── Finding a unit ──────────────────────────────────────────────────────────
async function trackerRows(ctx) {
  if (ctx.readTracker) return ctx.readTracker();
  if (!sheetsConfigured()) throw new Error('it is not connected');
  return readTrackerRows();
}

async function findUnit(said, ctx) {
  let rows;
  try { rows = await trackerRows(ctx); }
  catch (e) { throw new Plain(`I could not read the tracker (${e?.message || 'no reason given'}).`); }
  const units = rows.map((r) => {
    const make = normalizeMake(text(r.make)) || '';
    const model = text(r.model);
    return {
      sku: text(r.sku), make, model, serial: text(r.serial), status: text(r.status),
      category: normalizeCategory(text(r.category), { title: text(r.description), model }) || '', description: text(r.description)
    };
  });
  let hits = units.filter((u) => up(u.sku) === up(said));
  if (!hits.length) {
    const found = searchStockUnits(units.map((u) => ({
      id: u.sku, description: u.description, model: u.model, u,
      search: `${u.make} ${u.model} ${u.category} ${u.description} ${u.sku}`.toLowerCase()
    })), said, { limit: 6 });
    hits = found.ignored.length ? [] : found.units.map((x) => x.u);
    const here = hits.filter((u) => !isSoldStatus(u.status));
    if (here.length) hits = here;
  }
  if (!hits.length) return null;
  if (hits.length > 1) throw new Plain(`More than one unit matches: ${hits.map((u) => `${u.sku} (${[u.make, u.model, u.category].filter(Boolean).join(' ')})`).join('; ')}. Which SKU?`);
  return hits[0];
}

// ── 26. Voice-guided intake ─────────────────────────────────────────────────
const START = [
  ['sticker', 'Find the model sticker. Read me the model and the serial.'],
  ['damage', 'Walk all the way round. Any dents, scratches, cracks or rust? Say where. Say none if none.'],
  ['missing', 'Anything missing: shelves, racks, knobs, hoses, cord, trim?'],
  ['photos', 'Take the front photo in RS Ops, plus one of each mark and one inside. Done?']
];
const KINDS = [
  ['dishwasher', /dish ?washer/i], ['microwave', /microwave/i], ['hood', /hood/i], ['laundry', /laundry|combo|all.in.one/i],
  ['fridge', /fridge|refrigerator|freezer/i], ['dryer', /dryer/i], ['washer', /washer/i], ['range', /range|stove|oven|cooktop/i]
];
const kindOf = (s) => (KINDS.find(([, re]) => re.test(text(s))) || ['other'])[0];
const CLEAN = {
  fridge: [['inside', 'Shelves and bins out. Let cold glass warm up before hot water. Wash them and the liner. Any smell or mould left?'], ['seals', 'Open every fold of the door seals, wipe and dry. Any tears?']],
  washer: [['boot', 'Pull the detergent drawer and the door seal fold. Clean and dry both. Any mould left?'], ['filter', 'Open the pump filter with a tray under it and clear it. What was in it?']],
  dryer: [['lint', 'Wash the lint filter, vacuum its housing, clear the rear vent. Done?'], ['drum', 'Wipe the drum and door seal. Any marks left?']],
  laundry: [['boot', 'Detergent drawer, door seals and filters, washer and dryer. Done, and any mould left?']],
  range: [['top', 'Grates, caps and top. Clear blocked burner holes with a pin. Dry knobs fully before refitting. Done?'], ['oven', 'Oven cavity, racks, door glass and drawer. Anything cracked or torn?']],
  dishwasher: [['filter', 'Take out the filter and spray arms, clear them. Done?'], ['edges', 'Door edge, seal and racks. Any rust or missing wheels?']],
  microwave: [['inside', 'Turntable out, wash the inside. Leave the waveguide cover in place. Any burn marks or rust?']],
  hood: [['filters', 'Soak the grease filters, wipe the body. Anything bent?']],
  other: [['clean', 'Clean inside and out. Anything that would not come clean?']]
};
const TEST = {
  fridge: [['cooling', 'Plugged in long enough? What temperature in the fridge and in the freezer?'], ['features', 'Ice maker, water, lights, door seals: what works and what does not?']],
  washer: [['cycle', 'Run a short cycle with water. Does it fill, agitate, drain and spin? Any leak or noise?']],
  dryer: [['cycle', 'Run it. Does it tumble and heat? Any squeal? Does it shut off by itself?']],
  laundry: [['washer', 'Washer side: fill, spin, drain, leaks?'], ['dryer', 'Dryer side: tumble and heat?']],
  range: [['heat', 'Every burner or element, one at a time. Which work? Any smell of gas: stop and ventilate.'], ['oven', 'Bake and broil: do they reach temperature? Controls and door OK?']],
  dishwasher: [['cycle', 'Run a cycle. Fill, spray, drain, dry? Any leak?']],
  microwave: [['heat', 'Heat a cup of water for one minute. Hot? Turntable, fan and light?']],
  hood: [['run', 'Fan on every speed, and the lights?']],
  other: [['run', 'Power it up. What works and what does not?']]
};
const TECH_END = [['codes', 'Any error codes?'], ['parts', 'Which parts does it need? Part numbers if you have them, or none.']];
const END = [['other', 'Anything else I should write down?']];

export function intakeScript(role, category) {
  const kind = kindOf(category);
  const middle = role === 'cleaner' ? CLEAN[kind] : [...TEST[kind], ...TECH_END];
  return [...START, ...middle, ...END].map(([key, say]) => ({ key, say }));
}

const answerMap = (list) => new Map((Array.isArray(list) ? list : [])
  .filter((a) => text(a?.step) && text(a?.answer)).map((a) => [text(a.step), text(a.answer).slice(0, 400)]));

const NOT_TESTED = 'Notes only. This does not mark it tested, clean or ready to sell: submit it in RS Ops.';

async function savedNotes(sku, role) {
  if (!hasDb()) return new Map();
  const rows = await orEmpty('SELECT answers FROM manager_intake_notes WHERE upper(sku) = $1 AND role = $2 ORDER BY id', [up(sku), role]);
  return new Map(rows.flatMap((r) => Object.entries(r.answers || {})));
}

async function intake(input, ctx) {
  if (!['cleaner', 'tech'].includes(input.role)) throw new Plain('Are you cleaning it or testing it?');
  if (!text(input.unit)) throw new Plain('Which unit? Read me the SKU off the sticker.');
  const missing = [];
  let unit = null;
  try { unit = await findUnit(input.unit, ctx); }
  catch (e) {
    if (!text(input.category) || /^More than one/.test(e.message)) throw e;
    missing.push(e.message);
  }
  if (!unit && !text(input.category)) throw new Plain(`I cannot find ${text(input.unit)} on the tracker. What kind of appliance is it?`);
  const sku = unit?.sku || text(input.unit);
  const steps = intakeScript(input.role, unit?.category || input.category);
  const done = new Map([...(await savedNotes(sku, input.role)), ...answerMap(input.answers)]);
  const next = steps.find((s) => !done.has(s.key));
  const progress = `${steps.filter((s) => done.has(s.key)).length} of ${steps.length}`;
  const onFile = unit ? { make: unit.make, model: unit.model, serial: unit.serial || null } : null;
  if (next) {
    return {
      headline: next.say, step: next.key, progress, sku, ...(next.key === 'sticker' && onFile ? { checkAgainst: onFile } : {}),
      say: 'Ask only this one step. Pass every answer back in `answers`.', missing
    };
  }
  return {
    headline: `That is every step for ${sku}. I can save the notes if you say yes. ${NOT_TESTED}`,
    step: null, progress, sku, answers: Object.fromEntries(done), missing
  };
}

// ── 27. A cosmetic grade from photos ────────────────────────────────────────
const GRADES = { A: 'no damage visible', B: 'light marks', C: 'clear scratches or a dent', D: 'heavy damage' };
const SEVERITY = ['light', 'moderate', 'heavy'];
const INSTRUCTION = 'These are photos of ONE used appliance. Report only cosmetic damage you can actually see (dents, scratches, cracks, rust, chips, missing trim). '
  + 'Reflections, smears, dust and packaging film are not damage. Do not judge whether it works. Return ONLY JSON: '
  + '{"usable": boolean, "grade": "A"|"B"|"C"|"D"|null, "damage": [{"photo": number, "where": string, "what": string, "severity": "light"|"moderate"|"heavy"}], "cannotSee": [string]} '
  + `where ${Object.entries(GRADES).map(([k, v]) => `${k} = ${v}`).join(', ')}. "photo" counts from 1. If the photos are too poor to judge, usable=false and grade=null.`;

async function askVision(content) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY is not set');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: process.env.INTAKE_MODEL || 'claude-sonnet-5', max_tokens: 2000, messages: [{ role: 'user', content }] }),
    signal: AbortSignal.timeout(60000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `the picture reader answered ${res.status}`);
  return (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
}

/**
 * photos: [{ url } | { base64, mediaType }, each with an optional slot].
 * Returns a suggestion. Writes nothing, anywhere.
 * ctx.see(content) -> model text (test seam).
 */
export async function suggestGradeFromPhotos({ photos } = {}, ctx = {}) {
  const usable = (Array.isArray(photos) ? photos : [])
    .filter((p) => (p?.base64 && /^image\//.test(p.mediaType || '')) || /^https:\/\//i.test(p?.url || ''))
    .filter((p) => !/sticker/i.test(p.slot || ''));
  if (!usable.length) return { error: 'I need at least one photo of the unit.' };
  const take = usable.slice(0, 10);
  const content = take.flatMap((p, i) => [
    { type: 'text', text: `Photo ${i + 1}${p.slot ? ` (${p.slot})` : ''}` },
    { type: 'image', source: p.base64 ? { type: 'base64', media_type: p.mediaType, data: p.base64 } : { type: 'url', url: p.url } }
  ]);
  content.push({ type: 'text', text: INSTRUCTION });
  let out;
  try {
    const raw = await (ctx.see || askVision)(content);
    out = JSON.parse(String(raw).slice(String(raw).indexOf('{'), String(raw).lastIndexOf('}') + 1));
  } catch (e) { return { error: `I could not read the photos (${e?.message || 'no reason given'}).` }; }
  const grade = out?.usable !== false && GRADES[out?.grade] ? out.grade : null;
  const damage = (Array.isArray(out?.damage) ? out.damage : []).slice(0, 12).map((d) => ({
    where: text(d?.where).slice(0, 80), what: text(d?.what).slice(0, 120),
    severity: SEVERITY.includes(d?.severity) ? d.severity : 'unclear', photo: take[Number(d?.photo) - 1]?.slot || Number(d?.photo) || null
  })).filter((d) => d.what);
  const missing = (Array.isArray(out?.cannotSee) ? out.cannotSee : []).slice(0, 6).map((s) => text(s).slice(0, 120));
  if (usable.length > take.length) missing.push(`Only the first ${take.length} of ${usable.length} photos were looked at.`);
  return {
    headline: grade
      ? `Suggested cosmetic grade ${grade} (${GRADES[grade]}) from ${plural(take.length, 'photo')}. A person decides; nothing was saved.`
      : 'I cannot suggest a grade from these photos. Nothing was saved.',
    grade, rows: damage, missing, saved: false,
    basis: 'Cosmetic only, read by AI. It says nothing about whether it works and is not the Condition. Not yet checked against real unit photos.'
  };
}

async function grade(input, ctx) {
  if (ctx.photos) return suggestGradeFromPhotos({ photos: ctx.photos }, ctx);
  if (!text(input.unit)) throw new Plain('Which unit?');
  const unit = await findUnit(input.unit, ctx).catch((e) => { if (/^More than one/.test(e.message)) throw e; return null; });
  const sku = unit?.sku || text(input.unit);
  const read = ctx.unitPhotos || (await import('./rsops-unit-photos')).rsopsUnitPhotos;
  const hit = (await read([sku])).get(up(sku));
  if (!hit?.photos?.length) throw new Plain(`I got no photos of ${sku} from RS Ops: either there are none or it could not be reached.`);
  const r = await suggestGradeFromPhotos({ photos: hit.photos }, ctx);
  if (r.error) return r;
  if (hit.stage !== 'intake') r.missing.push('These are the after-cleaning sale photos, which may not show every mark.');
  return { sku, ...r };
}

// ── 28. What to load first ──────────────────────────────────────────────────
const OPEN = `j.status NOT IN ('done','failed','cancelled') AND j.type <> 'return_to_base'`;
const BIG = /\b(fridge|refrigerator|freezer|range(?!\s*hood)|stove|wall oven|oven|washer|dryer|laundry|french door|side[- ]by[- ]side)\b/i;
const isBig = (d) => BIG.test(text(d).replace(/over[- ]the[- ]range|range\s*hood|dish ?washer|microwave oven/gi, ''));

async function openStops(from, to) {
  await ensureJobSchema();
  const { rows } = await query(
    `SELECT j.id, j.job_number, j.type, j.status, j.seq, j.driver_id, j.driver2_id, j.customer_name, j.phone, j.address, j.city, j.postal,
            j.window_start, j.window_end, j.order_id, j.notes, j.services, j.pickup_address, to_char(j.job_date, 'YYYY-MM-DD') AS day,
            c.name AS client_name, COALESCE(NULLIF(u.name,''), u.email) AS driver, COALESCE(NULLIF(u2.name,''), u2.email) AS second
       FROM jobs j LEFT JOIN clients c ON c.id = j.client_id
       LEFT JOIN users u ON u.id = j.driver_id LEFT JOIN users u2 ON u2.id = j.driver2_id
      WHERE j.job_date BETWEEN $1::date AND $2::date AND ${OPEN}
      ORDER BY j.job_date, j.driver_id NULLS LAST, j.seq NULLS LAST, j.window_start NULLS LAST, j.id`, [from, to]);
  const ids = rows.map((r) => r.id);
  const items = ids.length ? (await query('SELECT job_id, sku, description, qty, loaded_at, delivered FROM job_items WHERE job_id = ANY($1::int[]) ORDER BY id', [ids])).rows : [];
  const access = ids.length ? await orEmpty('SELECT job_id, stairs, door_width, note FROM stop_access WHERE job_id = ANY($1::int[])', [ids]) : [];
  const byJob = new Map(access.map((a) => [a.job_id, a]));
  return rows.map((r) => ({ ...r, items: items.filter((i) => i.job_id === r.id), access: byJob.get(r.id) || null }));
}

function accessWords(a) {
  if (!a) return null;
  return [a.stairs == null ? null : a.stairs === 0 ? 'no stairs' : `${a.stairs} steps`,
    a.door_width == null ? null : `door ${Number(a.door_width)} in`, a.note].filter(Boolean).join(', ') || null;
}

async function load(input, ctx) {
  needDb();
  const date = given(input.date) ? text(input.date) : torontoToday(ctx.now);
  if (!isDate(date)) throw new Plain('Which date?');
  let stops = await openStops(date, date);
  if (!stops.length) return { headline: `No open stops on ${date}.`, rows: [] };
  const loose = stops.filter((s) => !s.driver_id);
  stops = stops.filter((s) => s.driver_id);
  if (text(input.driver)) {
    const w = words(input.driver);
    const match = (n) => w.every((x) => words(n).includes(x));
    const ids = [...new Set(stops.filter((s) => match(s.driver)).map((s) => s.driver_id))];
    if (ids.length > 1) throw new Plain(`More than one driver matches ${text(input.driver)}. Which one?`);
    const id = ids[0] ?? stops.find((s) => s.second && match(s.second))?.driver_id;
    if (!id) throw new Plain(`I see no run for ${text(input.driver)} on ${date}.`);
    stops = stops.filter((s) => s.driver_id === id);
  }
  const skus = [...new Set(stops.flatMap((s) => s.items.map((i) => up(i.sku))).filter(Boolean))];
  const spots = new Map((skus.length ? await orEmpty(
    `SELECT DISTINCT ON (upper(sku)) upper(sku) AS sku, location FROM unit_moves WHERE upper(sku) = ANY($1) ORDER BY upper(sku), moved_at DESC, id DESC`, [skus]) : [])
    .map((r) => [r.sku, r.location]));
  const models = new Map((skus.length ? await orEmpty('SELECT upper(sku) AS sku, make, model, category FROM products WHERE upper(sku) = ANY($1)', [skus]) : []).map((r) => [r.sku, r]));

  const runs = [];
  for (const id of [...new Set(stops.map((s) => s.driver_id))]) {
    const run = stops.filter((s) => s.driver_id === id);
    const order = [];
    const collect = [];
    for (const [i, s] of [...run.entries()].reverse()) {
      const stop = `${s.job_number} ${s.customer_name || s.city || ''}`.trim();
      if ((s.services || []).some((x) => x === 'haul_away' || x === 'trade_in')) collect.push(`leave room: an old unit comes back from ${stop} (drop ${i + 1})`);
      if (s.pickup_address || s.type === 'pickup' || s.type === 'service_call') {
        if (s.pickup_address || s.type === 'pickup') collect.push(`${stop}: collected on the road, not loaded at the warehouse`);
        continue;
      }
      for (const it of s.items) {
        if (it.delivered === true) continue;
        const unit = models.get(up(it.sku));
        const big = isBig(`${it.description} ${unit?.category || ''}`);
        const size = unit ? sizeLine(specFor({ make: unit.make, model: unit.model, category: unit.category })) : '';
        const notes = [];
        if (big) notes.push(s.second ? `large: two people (${s.driver} and ${s.second})` : 'large: needs two people, only one is on this stop');
        const a = accessWords(s.access);
        if (a) notes.push(a);
        else if (big) notes.push('stairs and door not recorded');
        if (it.loaded_at) notes.push('already ticked as loaded');
        order.push({
          load: order.length + 1, drop: i + 1, stop, item: `${it.qty > 1 ? `${it.qty} x ` : ''}${text(it.description).slice(0, 80)}`,
          sku: it.sku || null, from: spots.get(up(it.sku)) || null, ...(size ? { size } : {}), notes: notes.join('; ') || null
        });
      }
      if (!s.items.length) collect.push(`${stop}: no items listed, check what goes`);
    }
    runs.push({
      driver: run[0].second ? `${run[0].driver} + ${run[0].second}` : run[0].driver, load: order, watch: collect,
      ...(run.some((s) => s.seq == null) ? { warning: 'The run order is not set on every stop, so this goes by time window.' } : {})
    });
  }
  const missing = ['Item weights are not recorded: "large" is by appliance type.'];
  if (loose.length) missing.push(`${plural(loose.length, 'stop')} with no driver left out: ${loose.map((s) => s.job_number).join(', ')}.`);
  return {
    headline: runs.length
      ? `${date}: ${runs.map((r) => `${r.driver} load ${r.load.length ? `${r.load[0].item} first (drop ${r.load[0].drop})` : 'nothing listed'}`).join('; ')}.`
      : `${date}: no stop has a driver yet.`,
    runs, missing, basis: 'Last drop goes on first, deepest in the truck.'
  };
}

// ── 29. Deliveries likely to fail ───────────────────────────────────────────
const place = (s) => (text(s.address) ? `${fold(s.address)}|${fold(s.postal)}` : '');

export async function failRisks({ from, to }) {
  const stops = (await openStops(from, to)).filter((s) => s.type !== 'pickup');
  const { rows: past } = await query(
    `SELECT j.job_number, j.status, j.phone, j.address, j.postal, j.city, j.order_id, j.fail_reason, to_char(j.job_date, 'YYYY-MM-DD') AS day
       FROM jobs j WHERE j.status IN ('done','failed') AND j.type <> 'return_to_base' ORDER BY j.id DESC LIMIT 5000`);
  const failed = past.filter((p) => p.status === 'failed');
  const overall = past.length ? failed.length / past.length : 0;
  const cities = new Map();
  for (const p of past) {
    const k = fold(p.city);
    if (!k) continue;
    const c = cities.get(k) || { n: 0, bad: 0 };
    c.n += 1; c.bad += p.status === 'failed' ? 1 : 0;
    cities.set(k, c);
  }
  const confirmed = new Set((await orEmpty(`SELECT job_id, to_char(job_date, 'YYYY-MM-DD') AS day FROM manager_stop_confirms`)).map((r) => `${r.job_id}|${r.day}`));
  const rows = [];
  for (const s of stops) {
    if (confirmed.has(`${s.id}|${s.day}`)) continue;
    const reasons = [];
    const ask = [];
    let score = 0;
    const phone = digits(s.phone);
    const before = failed.filter((p) => (phone.length === 10 && digits(p.phone) === phone)
      || (place(s) && place(p) === place(s)) || (s.order_id && p.order_id === s.order_id));
    if (before.length) {
      score += 3 + Math.min(2, before.length - 1);
      const last = before[0];
      reasons.push(`${plural(before.length, 'failed visit')} before for this customer or address, last ${last.day || 'undated'}: ${FAIL_REASONS[last.fail_reason] || 'no reason given'}`);
      if (last.fail_reason === 'no_answer' || last.fail_reason === 'rescheduled') ask.push('Will someone be home for the whole window?');
      if (last.fail_reason === 'no_access') ask.push('Has anything changed about the stairs and doorways? Please measure the narrowest.');
      if (last.fail_reason === 'wrong_address') ask.push('Can you read me the full address and any entry code?');
    }
    const city = cities.get(fold(s.city));
    if (city && city.n >= 10 && city.bad / city.n >= Math.max(0.15, overall * 2)) {
      score += 1;
      reasons.push(`${city.bad} of ${city.n} past stops in ${s.city} failed`);
    }
    if (phone.length < 10) { score += 2; reasons.push('no phone number on file'); }
    const big = s.items.some((i) => isBig(i.description));
    if (big && (s.access?.stairs == null || s.access?.door_width == null)) {
      score += 1; reasons.push('large unit, stairs and door width not recorded');
      ask.push('Any stairs, and how wide is the narrowest doorway?');
    }
    if (big && s.driver_id && !s.driver2_id) { score += 1; reasons.push('large unit with one person on the stop'); }
    if (!s.window_start) { score += 1; reasons.push('no time window promised'); }
    if (score < 2) continue;
    const brand = s.client_name ? 'RS Solutions' : 'Bargain Bay';
    const first = text(s.customer_name).split(/\s+/)[0] || 'there';
    const when = s.window_start ? ` between ${hm(s.window_start)} and ${hm(s.window_end) || 'later'}` : '';
    rows.push({
      id: s.id, day: s.day, stop: s.job_number, customer: s.customer_name, phone: s.phone ? formatPhone(s.phone) : null,
      risk: score >= 4 ? 'high' : 'watch', score, reasons,
      call: {
        sent: false,
        say: `Hi ${first}, ${brand} here to confirm your ${s.type === 'service_call' ? 'service visit' : 'delivery'} on ${s.day}${when}. ${(ask.length ? ask : ['Does that still work for you?']).join(' ')}`
      }
    });
  }
  rows.sort((a, b) => b.score - a.score || a.day.localeCompare(b.day));
  return { rows, stops: stops.length, closed: past.length, failedCount: failed.length };
}

async function failRisk(input, ctx) {
  needDb();
  const today = torontoToday(ctx.now);
  let from = today;
  let to = addDays(today, Math.min(14, Math.max(1, Math.round(Number(input.days) || 2))));
  if (given(input.date)) {
    if (!isDate(input.date)) throw new Plain('Which date?');
    from = to = input.date;
  }
  const r = await failRisks({ from, to });
  const history = r.closed ? `${r.failedCount} of the last ${r.closed} stops failed` : 'there is no finished-stop history yet';
  return {
    headline: r.rows.length
      ? `${plural(r.rows.length, 'stop')} of ${r.stops} to ring ahead. Worst: ${r.rows[0].stop} ${r.rows[0].customer || ''}, ${r.rows[0].reasons[0]}. I have not called or texted anyone.`
      : `Nothing stands out on the ${plural(r.stops, 'open stop')}.`,
    rows: r.rows.slice(0, 8).map(({ id, score, ...x }) => x), more: Math.max(0, r.rows.length - 8),
    basis: `Reasons from the records, not a probability (${history}). Calling or texting customers from here is off.`
  };
}

// ── 30. Tools and consumables ───────────────────────────────────────────────
const supplyKey = (name) => fold(name).replace(/(?<=[a-z]{3})s$/, '');
const isLow = (s) => s.flagged || (s.qty != null && s.low_at != null && Number(s.qty) <= Number(s.low_at));
const supplyWords = (s) => `${s.name}${s.qty != null ? `: ${Number(s.qty)} left` : s.flagged ? ': marked low' : ''}${s.note ? ` (${s.note})` : ''}`;
const supplyList = () => orEmpty('SELECT * FROM manager_supplies ORDER BY name');

async function supplies() {
  needDb();
  const all = await supplyList();
  if (!all.length) return { headline: 'Nothing is on the tools and supplies list yet. Tell me an item, how many there are and when to call it low.', rows: [] };
  const low = all.filter(isLow);
  const unwatched = all.filter((s) => !s.flagged && (s.qty == null || s.low_at == null));
  return {
    headline: low.length ? `Running low: ${low.map(supplyWords).join('; ')}.` : `Nothing is marked low out of ${plural(all.length, 'item')}.`,
    rows: low.map((s) => ({ item: s.name, kind: s.kind, count: s.qty == null ? null : Number(s.qty), lowAt: s.low_at == null ? null : Number(s.low_at), note: s.note, updated: new Date(s.updated_at).toISOString().slice(0, 10) })),
    missing: unwatched.length ? [`${plural(unwatched.length, 'item')} with no count or low level, so I cannot tell: ${unwatched.slice(0, 8).map((s) => s.name).join(', ')}`] : [],
    basis: 'Only as good as what people tell me; nothing counts these automatically.'
  };
}

// ── 31. Parts for the repairs coming up ─────────────────────────────────────
const NONE = /^(none|no|n\/?a|nil|nothing|no parts?( needed)?|tbd|unknown|-)\.?$/i;
const splitParts = (s) => text(s).split(/[;,\n+]|\band\b/i).map((p) => p.trim().replace(/\.$/, '')).filter((p) => p.length > 2 && !NONE.test(p));
const qtyOf = (phrase) => {
  const m = phrase.match(/^(\d{1,2})\s*x\s+|\s+x\s*(\d{1,2})$|^x\s*(\d{1,2})\s+/i);
  return m ? { qty: Number(m[1] || m[2] || m[3]) || 1, name: phrase.replace(m[0], ' ').trim() } : { qty: 1, name: phrase };
};
const CODE = (c) => `regexp_replace(upper(COALESCE(${c},'')), '[^A-Z0-9]', '', 'g')`;

async function catalogue() {
  const parts = await orEmpty(
    `SELECT p.id, p.part_number, p.name, p.fits,
            (SELECT COALESCE(SUM(qty),0)::int FROM part_moves m WHERE m.part_id = p.id) AS on_hand
       FROM parts p`);
  const ordered = await orEmpty(
    `SELECT l.part_id, SUM(GREATEST(l.qty - l.qty_received, 0))::int AS n FROM purchase_order_lines l
       JOIN purchase_orders o ON o.id = l.po_id WHERE l.part_id IS NOT NULL AND o.cancelled_at IS NULL GROUP BY l.part_id`);
  const onOrder = new Map(ordered.map((r) => [r.part_id, r.n]));
  return parts.map((p) => ({ ...p, onOrder: onOrder.get(p.id) || 0 }));
}

// A part number named in the words, else the whole name. Never a near miss.
function matchPart(list, phrase) {
  const said = fold(phrase);
  const byNumber = list.filter((p) => fold(p.part_number).length >= 5 && said.includes(fold(p.part_number)));
  if (byNumber.length === 1) return byNumber[0];
  const byName = list.filter((p) => fold(p.name) === said);
  return byName.length === 1 ? byName[0] : null;
}

async function historyFor(model) {
  const m = up(model).replace(/[^A-Z0-9]/g, '');
  if (m.length < 5) return [];
  const bought = await orEmpty(`SELECT c.part_name AS part, c.part_number AS number FROM unit_part_costs c JOIN products p ON upper(p.sku) = upper(c.sku)
     WHERE c.voided_at IS NULL AND position($1 IN ${CODE('p.model')}) > 0`, [m]);
  const taken = await orEmpty(`SELECT p.name AS part, p.part_number AS number FROM part_moves mv JOIN parts p ON p.id = mv.part_id JOIN products u ON upper(u.sku) = upper(mv.ref)
     WHERE mv.qty < 0 AND mv.reason <> 'adjust' AND position($1 IN ${CODE('u.model')}) > 0`, [m]);
  const count = new Map();
  for (const r of [...bought, ...taken]) {
    const k = fold(r.number) || fold(r.part);
    const c = count.get(k) || { part: r.part, number: r.number || null, times: 0 };
    c.times += 1;
    count.set(k, c);
  }
  return [...count.values()].sort((a, b) => b.times - a.times).slice(0, 3);
}

export async function partsPlan(ctx = {}) {
  const missing = [];
  const list = await catalogue();
  const demand = new Map();
  const want = (part, name, qty, ref) => {
    const k = part ? `p${part.id}` : `t${fold(name)}`;
    const d = demand.get(k) || { part, name: part?.name || name, qty: 0, refs: new Set() };
    d.qty += qty; d.refs.add(ref);
    demand.set(k, d);
  };

  const requests = await orEmpty(`SELECT id, part_id, qty, job_ref FROM part_requests WHERE status IN ('pending','approved')`);
  const asked = new Set();
  for (const r of requests) {
    const part = list.find((p) => p.id === r.part_id);
    if (!part) continue;
    want(part, part.name, r.qty, r.job_ref || `request ${r.id}`);
    if (r.job_ref) asked.add(`${part.id}|${fold(r.job_ref)}`);
  }

  const tickets = await orEmpty(
    `SELECT t.ticket_number, t.appliance,
            (SELECT j.parts_needed FROM jobs j WHERE j.ticket_id = t.id AND NULLIF(trim(j.parts_needed),'') IS NOT NULL ORDER BY j.id DESC LIMIT 1) AS needed,
            t.status
       FROM service_tickets t WHERE t.status IN ('open','awaiting_parts','scheduled')`);
  const unnamed = [];
  for (const t of tickets) {
    const phrases = splitParts(t.needed);
    if (!phrases.length) { if (t.status === 'awaiting_parts') unnamed.push(t.ticket_number); continue; }
    for (const phrase of phrases) {
      const { qty, name } = qtyOf(phrase);
      const part = matchPart(list, name);
      if (part && asked.has(`${part.id}|${fold(t.ticket_number)}`)) continue;
      want(part, name, qty, t.ticket_number);
    }
  }
  if (unnamed.length) missing.push(`Waiting for parts but none written down: ${unnamed.join(', ')}.`);

  const check = [];
  try {
    const f = ctx.floor ? await ctx.floor() : await (await import('./exec-data')).fetchFloor(ctx.fetcher || fetch, 2);
    if (!f.ok) throw new Error(f.error);
    const units = f.units.filter((u) => u.own !== false && (u.status === 'parts' || u.status === 'repair'));
    for (const u of units.slice(0, 60)) {
      const usual = await historyFor(u.model);
      const fits = list.filter((p) => u.model && (p.fits || []).some((m) => modelsMatch(m, u.model))).slice(0, 3)
        .map((p) => ({ part: p.name, number: p.part_number, onShelf: p.on_hand }));
      if (usual.length || fits.length || u.status === 'parts') {
        check.push({ unit: u.id, model: u.model || null, stage: u.status, usedBefore: usual, onShelfThatFits: fits });
      }
    }
    if (units.length) missing.push('RS Ops does not send which parts a unit needs, so workshop units show only what that model has used before.');
  } catch (e) { missing.push(`RS Ops could not be read (${e?.message || 'no reason'}), so workshop repairs are not in this.`); }

  const rows = [...demand.values()].map((d) => {
    const onShelf = d.part ? Math.max(0, d.part.on_hand) : null;
    const onOrder = d.part ? d.part.onOrder : null;
    return {
      part: d.name, number: d.part?.part_number || null, wanted: d.qty, onShelf, onOrder,
      buy: d.part ? Math.max(0, d.qty - onShelf - onOrder) : d.qty, for: [...d.refs],
      ...(d.part ? {} : { note: 'not in the parts catalogue: check the shelf and the number first' })
    };
  });
  try {
    for (const p of (await reorderReport()).below) {
      if (rows.some((r) => fold(r.part) === fold(p.name))) continue;
      rows.push({ part: p.name, number: p.partNumber || null, wanted: 0, onShelf: p.available, onOrder: p.onOrder, buy: p.orderQty, for: ['shelf below its level'] });
    }
  } catch (e) { missing.push(`The shelf levels could not be read (${e?.message || 'no reason'}).`); }
  return { buy: rows.filter((r) => r.buy > 0).sort((a, b) => b.for.length - a.for.length), covered: rows.filter((r) => r.buy === 0), check, missing };
}

async function partsReport(input, ctx) {
  needDb();
  const p = await partsPlan(ctx);
  return {
    headline: p.buy.length
      ? `Buy ${p.buy.slice(0, 4).map((r) => `${r.buy} x ${r.part}`).join(', ')}${p.buy.length > 4 ? ` and ${p.buy.length - 4} more` : ''}. Nothing has been ordered.`
      : 'I see no part that needs buying from what is written down. Nothing has been ordered.',
    rows: p.buy.slice(0, 12), alreadyCovered: p.covered.slice(0, 8), workshopToCheck: p.check.slice(0, 12), missing: p.missing,
    basis: 'From open part requests, parts written on open service calls, and shelf levels.'
  };
}

// ── Writing down ────────────────────────────────────────────────────────────
async function planIntakeNote(input, ctx) {
  if (!['cleaner', 'tech'].includes(input.role)) throw new Plain('Were these cleaning notes or testing notes?');
  if (!text(input.unit)) throw new Plain('Which unit?');
  const answers = Object.fromEntries(answerMap(input.answers));
  if (!Object.keys(answers).length) throw new Plain('There are no answers to save yet.');
  const unit = await findUnit(input.unit, ctx).catch((e) => { if (/^More than one/.test(e.message)) throw e; return null; });
  const sku = unit?.sku || up(input.unit);
  const what = `${input.role === 'tech' ? 'testing' : 'cleaning'} notes for ${sku}: ${Object.entries(answers).map(([k, v]) => `${k}, ${v}`).join('; ')}`;
  return {
    verb: `save ${what}. ${NOT_TESTED}`, line: `saved ${what}`, detail: { sku, role: input.role },
    run: () => query('INSERT INTO manager_intake_notes (sku, role, answers, recorded_by) VALUES ($1,$2,$3::jsonb,$4)', [sku, input.role, JSON.stringify(answers), who(ctx)])
  };
}

async function planSupply(input, ctx) {
  const name = text(input.item).slice(0, 80);
  const key = supplyKey(name);
  if (!key) throw new Plain('Which tool or supply?');
  const all = await supplyList();
  let old = all.find((s) => s.key === key);
  if (!old) {
    const want = words(name).map(supplyKey);
    const near = all.filter((s) => { const have = words(s.name).map(supplyKey); return want.every((w) => have.includes(w)); });
    if (near.length > 1) throw new Plain(`More than one item matches ${name}: ${near.map((s) => s.name).join(', ')}. Which one?`);
    old = near[0];
  }
  const count = given(input.count) ? Number(input.count) : null;
  const lowAt = given(input.low_at) ? Number(input.low_at) : null;
  for (const n of [count, lowAt]) if (n != null && !(n >= 0 && n <= 100000)) throw new Plain('That number does not look right.');
  const label = old?.name || name;
  const action = input.action;
  if (action === 'supply_remove') {
    if (!old) throw new Plain(`${name} is not on the list.`);
    return { verb: `take ${label} off the tools and supplies list`, line: `took ${label} off the list`, detail: { item: label }, run: () => query('DELETE FROM manager_supplies WHERE key = $1', [old.key]) };
  }
  if (action === 'supply_set' && count == null && lowAt == null && !input.kind) throw new Plain(`How many ${label} are there, and at what number is it low?`);
  const qty = count ?? (action === 'supply_set' ? old?.qty ?? null : action === 'supply_ok' ? null : old?.qty ?? null);
  const next = {
    kind: input.kind || old?.kind || 'consumable',
    qty: qty == null ? null : Number(qty),
    low: lowAt ?? (old?.low_at == null ? null : Number(old.low_at)),
    flagged: action === 'supply_low' ? true : action === 'supply_ok' || count != null ? false : !!old?.flagged,
    note: text(input.note).slice(0, 200) || (action === 'supply_ok' ? null : old?.note ?? null)
  };
  const bits = action === 'supply_low' ? `mark ${label} as running low`
    : action === 'supply_ok' ? `mark ${label} as restocked${next.qty != null ? ` at ${next.qty}` : ''}`
      : `set ${label}${count != null ? ` to ${count}` : ''}${lowAt != null ? `, low at ${lowAt}` : ''}${input.kind ? ` as a ${input.kind}` : ''}`;
  return {
    verb: `${bits}${old ? '' : ' (new on the list)'}`, line: `${bits.replace(/^mark /, 'marked ').replace(/^set /, 'set ')}`, detail: { item: label, ...next },
    run: () => query(
      `INSERT INTO manager_supplies (key, name, kind, qty, low_at, flagged, note, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (key) DO UPDATE SET kind = EXCLUDED.kind, qty = EXCLUDED.qty, low_at = EXCLUDED.low_at, flagged = EXCLUDED.flagged,
         note = EXCLUDED.note, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [old?.key || key, label, next.kind, next.qty, next.low, next.flagged, next.note, who(ctx)])
  };
}

async function planConfirm(input, ctx) {
  const { rows } = await query(`SELECT id, job_number, status, customer_name, to_char(job_date, 'YYYY-MM-DD') AS day FROM jobs WHERE upper(job_number) = upper($1)`, [text(input.job_number)]);
  const j = rows[0];
  if (!j) throw new Plain(`I cannot find a stop numbered ${text(input.job_number) || '(none given)'}.`);
  if (['done', 'failed', 'cancelled'].includes(j.status)) throw new Plain(`${j.job_number} is already ${j.status}.`);
  if (!j.day) throw new Plain(`${j.job_number} has no date yet.`);
  const note = text(input.note).slice(0, 200) || null;
  const what = `that ${j.customer_name || 'the customer'} confirmed ${j.job_number} for ${j.day}${note ? `: ${note}` : ''}`;
  return {
    verb: `write down ${what}. It drops off the ring-ahead list`, line: `noted ${what}`, detail: { job: j.job_number },
    run: async () => {
      await query(
        `INSERT INTO manager_stop_confirms (job_id, job_date, note, confirmed_by) VALUES ($1,$2,$3,$4)
         ON CONFLICT (job_id, job_date) DO UPDATE SET note = EXCLUDED.note, confirmed_by = EXCLUDED.confirmed_by, confirmed_at = now()`,
        [j.id, j.day, note, who(ctx)]);
      await noteJobEvent(j.id, 'confirmed', `Customer confirmed ${j.day}${note ? ` — ${note}` : ''}`, { name: who(ctx) });
    }
  };
}

const WRITE = {
  intake_note: planIntakeNote, supply_set: planSupply, supply_low: planSupply, supply_ok: planSupply,
  supply_remove: planSupply, customer_confirmed: planConfirm
};
const READ = { intake, grade, load, fail_risk: failRisk, supplies, parts_plan: partsReport };

// ── The scheduled emails: each problem once ─────────────────────────────────
const mark = (key) => createHash('sha1').update(String(key)).digest('base64url').slice(0, 10);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function onceEach(job, problems, subject, intro, link) {
  const done = new Set((await orEmpty('SELECT ref FROM manager_auto_sends WHERE job = $1', [job])).flatMap((r) => String(r.ref).split('.')));
  const todo = problems.filter((p) => !done.has(mark(p.key)));
  if (!todo.length) return [];
  const take = todo.slice(0, 40);
  const title = subject(take.length);
  return [{
    ref: take.map((p) => mark(p.key)).join('.'), channel: 'email', to: SERVICE_EMAIL, subject: title, label: title,
    body: take.map((p) => p.line).join('\n'),
    html: `<p>${esc(intro)}</p><ul>${take.map((p) => `<li>${esc(p.line)}</li>`).join('')}</ul>${todo.length > take.length ? `<p>${todo.length - take.length} more will follow.</p>` : ''}<p><a href="${SITE_URL}${link}">Open it</a></p>`
  }];
}

const weekOf = (iso) => addDays(iso, -((new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7));

export const PLANS_FL = {
  async fl_fail_risk(ctx = {}) {
    const today = torontoToday(ctx.now || new Date());
    const r = await failRisks({ from: addDays(today, 1), to: addDays(today, 1) });
    return onceEach('fl_fail_risk', r.rows.map((x) => ({
      key: `${x.stop}:${x.day}`, line: `${x.stop} ${x.customer || ''} ${x.phone || '(no phone)'}: ${x.reasons.join('; ')}. Say: "${x.call.say}"`
    })), (n) => `Ring ahead: ${plural(n, 'delivery', 'deliveries')} tomorrow could fail`,
    'Nobody has been called or texted. These are for a person to ring.', '/admin/dispatch');
  },
  async fl_supplies_low(ctx = {}) {
    const week = weekOf(torontoToday(ctx.now || new Date()));
    const low = (await supplyList()).filter(isLow);
    return onceEach('fl_supplies_low', low.map((s) => ({ key: `${week}:${s.key}`, line: supplyWords(s) })),
      (n) => `Running low: ${plural(n, 'item')}`, 'Tell the Manager when something is restocked.', '/admin/parts');
  },
  async fl_parts_plan(ctx = {}) {
    const week = weekOf(torontoToday(ctx.now || new Date()));
    const p = await partsPlan(ctx);
    return onceEach('fl_parts_plan', p.buy.map((r) => ({
      key: `${week}:${fold(r.part)}:${r.buy}`, line: `${r.buy} x ${r.part}${r.number ? ` (${r.number})` : ''} for ${r.for.join(', ')}${r.note ? ` - ${r.note}` : ''}`
    })), (n) => `Parts to buy: ${plural(n, 'line')}`, 'A proposal only. Nothing has been ordered.', '/admin/parts');
  }
};

// ── Entry points ────────────────────────────────────────────────────────────
const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('floor help failed', e?.message || e);
  return { error: `I could not read the records for that (${e?.message || 'unknown error'}).` };
};

async function plan(input, ctx) {
  needDb();
  const make = WRITE[input.action];
  if (!make) throw new Plain(`I can record: ${ACTIONS.join(', ')}. I cannot call or text a customer, order anything or mark a unit tested.`);
  return make(input, ctx);
}

export async function readBackFL(name, input = {}, ctx = {}) {
  if (name !== 'floor_record') return name;
  try { return (await plan(input, ctx)).verb; } catch (e) { return `record something that will not go through: ${failed(e).error}`; }
}

export async function runToolFL(name, input = {}, ctx = {}, said) {
  try {
    if (name === 'floor_help') {
      const report = READ[input.report];
      if (!report) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      return { report: input.report, ...(await report(input, ctx)) };
    }
    if (name === 'floor_record') {
      const p = await plan(input, ctx);
      if (ctx.dry) return { ok: true, said: `I would ${p.verb}` };
      await ensureFloorMoreSchema();
      await p.run();
      await said?.(ctx.callId, ctx.dept, 'floor_record', p.line, p.detail);
      return { ok: true, said: p.line };
    }
    return { error: 'Unknown tool.' };
  } catch (e) { return failed(e); }
}
