// The Manager and the team: a draft week, sick calls, a daily record per person,
// interview questions, truck checks, delivery-client prospects, which ads sold,
// new-arrival drafts, auctions to watch, where deliveries go, and Friday's summary.
//
// Two tools: team_insight only READS; team_record writes down what he said and
// runs after his yes. Nothing here messages a customer, places a call, publishes,
// scores a person or an applicant, or touches anybody's pay. The only message a
// tool sends is a truck defect to the dispatch desk, and the read-back says so.
//
// Do NOT import manager-auto* or manager-tools* here: they merge these in.
import { query, hasDb } from './db';
import { torontoToday, money, supplierKey, leadSourceLabel, dispatchDesk, productPath, modelUrl, SERVICE_EMAIL } from './constants';
import { SITE_URL } from './site';
import { SALE } from './exec-sql';
import { findStaff } from './staff-texts';
import { openTasks } from './manager-chase';
import { addPosts } from './manager-marketing';
import { compareAround, openPromises } from './manager-brain-company';

const TZ = `AT TIME ZONE 'America/Toronto'`;
const n = (v) => Number(v) || 0;
const clean = (v, max = 300) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const fold = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`));
const addDays = (iso, d) => new Date(Date.parse(`${iso}T12:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);
const daysFrom = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400_000);
const mondayOf = (iso) => addDays(iso, -((new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7));
const weekdayName = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(`${iso}T12:00:00Z`));
const hhmm = (ts) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ts));
const plural = (k, w, many) => `${k} ${k === 1 ? w : (many || `${w}s`)}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const answer = (headline, rows = [], extra = {}, max = 8) => {
  const more = rows.length - max;
  return { headline, rows: rows.slice(0, max), ...(more > 0 ? { moreRows: more } : {}), ...extra };
};
const attempt = async (missing, label, fn, fallback = null) => {
  try { return await fn(); } catch (e) {
    console.error(`team read failed: ${label}`, e?.message || e);
    if (missing && !missing.includes(label)) missing.push(label);
    return fallback;
  }
};
const all = async (sql, p) => (await query(sql, p)).rows;
const one = async (sql, p) => (await query(sql, p)).rows[0];

// Not memoised (a fresh test database would be skipped). Mirrors migration 0109.
export async function ensureTeamSchema() {
  if (!hasDb()) return;
  await query(`
    CREATE TABLE IF NOT EXISTS manager_absences (
      id serial PRIMARY KEY, who text NOT NULL, who_email text, day date NOT NULL,
      recorded_by text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (who, day));
    CREATE TABLE IF NOT EXISTS manager_hiring_notes (
      id serial PRIMARY KEY, applicant text NOT NULL, role text, note text NOT NULL,
      recorded_by text, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_truck_checks (
      id serial PRIMARY KEY, vehicle text NOT NULL, vehicle_id int, driver text, day date NOT NULL,
      defects text[] NOT NULL DEFAULT '{}', recorded_by text, created_at timestamptz NOT NULL DEFAULT now(),
      fixed_at timestamptz, fixed_note text);
    CREATE TABLE IF NOT EXISTS manager_auctions (
      id serial PRIMARY KEY, name text NOT NULL, on_date date NOT NULL, note text,
      status text NOT NULL DEFAULT 'watching', recorded_by text, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_arrivals_seen (
      sku text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now());
  `);
}

// Employees and drivers, one entry per person (matched by email, then by name).
async function team(missing) {
  const people = [];
  const add = (r, kind) => {
    const email = String(r.email || '').toLowerCase();
    const name = r.name || email;
    let p = people.find((x) => (email && x.emails.has(email)) || fold(x.name) === fold(name));
    if (!p) { p = { name, emails: new Set(), driverIds: [], role: null, employee: false, driver: false }; people.push(p); }
    if (email) p.emails.add(email);
    if (kind === 'driver') { p.driver = true; p.driverIds.push(r.id); }
    else { p.employee = true; p.role = r.role_label || p.role; }
  };
  (await attempt(missing, 'the staff list', () => all('SELECT id, name, email, role_label FROM employees WHERE active'), [])).forEach((r) => add(r, 'employee'));
  (await attempt(missing, 'the driver list', () => all('SELECT id, name, email FROM users WHERE is_driver'), [])).forEach((r) => add(r, 'driver'));
  return people.sort((a, b) => a.name.localeCompare(b.name));
}
const personFor = (people, email, name) => people.find((p) => p.emails.has(String(email || '').toLowerCase())) || people.find((p) => fold(p.name) === fold(name));

async function onePerson(who) {
  const term = clean(who, 80);
  if (!term) return { error: 'Who is it?' };
  const { matches } = await findStaff(term);
  if (!matches.length) return { error: `I have no staff member or driver called ${term}.` };
  const exact = matches.filter((m) => fold(m.name) === fold(term));
  const set = exact.length ? exact : matches;
  if (new Set(set.map((m) => fold(m.name))).size > 1) return { error: `Which one: ${set.map((m) => m.name).join(', ')}?` };
  const people = await team([]);
  const p = personFor(people, set[0].email, set[0].name);
  return p ? { person: p, people } : { error: `I have no staff member or driver called ${term}.` };
}

const absentOn = async (day) => {
  await ensureTeamSchema();
  return all('SELECT who, who_email FROM manager_absences WHERE day = $1::date', [day]);
};
const isAbsent = (list, p) => list.some((a) => fold(a.who) === fold(p.name) || p.emails.has(String(a.who_email || '').toLowerCase()));

// ── 30. A draft of next week ────────────────────────────────────────────────
const median = (list) => [...list].sort()[Math.floor((list.length - 1) / 2)];
const HISTORY_WEEKS = 6;

export async function draftSchedule({ today = torontoToday() } = {}) {
  const missing = [];
  const thisMonday = mondayOf(today);
  const next = addDays(thisMonday, 7);
  const from = addDays(thisMonday, -7 * HISTORY_WEEKS);
  const report = await attempt(missing, 'clocked hours', async () => (await import('./hours')).hoursReport({ from, to: addDays(thisMonday, -1) }));
  const people = await team(missing);
  const seen = new Map(); // person -> day -> { start, end }
  for (const s of report?.shifts || []) {
    if (s.status === 'open' || s.status === 'too_long') continue;
    const p = personFor(people, s.email, s.person); // somebody no longer here is left out
    if (!p) continue;
    if (!seen.has(p)) seen.set(p, new Map());
    const days = seen.get(p);
    const a = hhmm(s.start); const b = hhmm(s.end);
    const prev = days.get(s.day);
    days.set(s.day, { start: prev && prev.start < a ? prev.start : a, end: prev && prev.end > b ? prev.end : b });
  }
  const week = Array.from({ length: 7 }, (_, i) => ({ date: addDays(next, i), people: [] }));
  const thin = [];
  for (const p of people) {
    const days = seen.get(p);
    if (!days) { thin.push(p.name); continue; }
    const firstWeek = mondayOf([...days.keys()].sort()[0]);
    const weeks = Math.round(daysFrom(firstWeek, thisMonday) / 7);
    if (weeks < 2) { thin.push(p.name); continue; }
    for (let i = 0; i < 7; i += 1) {
      const hits = [...days].filter(([d]) => daysFrom(mondayOf(d), d) === i).map(([, v]) => v);
      if (hits.length >= 2 && hits.length / weeks >= 0.5) week[i].people.push({ person: p, start: median(hits.map((h) => h.start)), end: median(hits.map((h) => h.end)), times: hits.length, weeks });
    }
  }
  const stops = await attempt(missing, 'booked stops', () => all(
    `SELECT job_date::text AS d, count(*)::int AS k FROM jobs WHERE job_date BETWEEN $1::date AND $2::date AND status <> 'cancelled' GROUP BY 1`, [next, addDays(next, 6)]), []);
  for (const d of week) {
    const away = await attempt(null, 'absences', () => absentOn(d.date), []);
    d.away = d.people.filter((x) => isAbsent(away, x.person)).map((x) => x.person.name);
    d.people = d.people.filter((x) => !d.away.includes(x.person.name));
    d.stops = stops.find((s) => s.d === d.date)?.k || 0;
    d.drivers = d.people.filter((x) => x.person.driver).length;
  }
  return { week, thin, missing, from: next };
}

async function scheduleDraft({ today }) {
  const s = await draftSchedule({ today });
  const any = s.week.some((d) => d.people.length);
  return answer(
    any ? `Draft for the week of ${weekdayName(s.from)}, from the last ${HISTORY_WEEKS} weeks of clock-ins.` : 'There is not enough clock history to draft a week.',
    any ? s.week.map((d) => `${weekdayName(d.date)}: ${d.people.map((x) => `${x.person.name} ${x.start}-${x.end}`).join(', ') || 'nobody usually works'}${d.stops ? `. ${plural(d.stops, 'stop')} booked${d.drivers ? '' : ' and no driver in the draft'}` : ''}${d.away.length ? `. Off sick: ${d.away.join(', ')}` : ''}`) : [],
    {
      draftOnly: 'This is a draft. Nothing is saved or sent to anybody.',
      ...(s.thin.length ? { notEnoughHistory: s.thin.join(', ') } : {}),
      note: 'It copies habits. It does not know holidays, time off asked for, or how busy next week will be beyond the stops already booked.',
      missing: s.missing
    });
}

// ── 31. A sick call ─────────────────────────────────────────────────────────
export async function coverFor(person, day, people) {
  const missing = [];
  const emails = [...person.emails];
  const stops = person.driverIds.length ? await attempt(missing, 'stops', () => all(
    `SELECT job_number, customer_name, city, window_start::text AS w, (driver2_id IS NOT NULL) AS paired FROM jobs
      WHERE job_date = $1::date AND status NOT IN ('done','failed','cancelled') AND (driver_id = ANY($2::int[]) OR driver2_id = ANY($2::int[]))
      ORDER BY seq NULLS LAST, window_start NULLS LAST, id`, [day, person.driverIds]), []) : [];
  const tasks = (await attempt(missing, 'tasks', () => openTasks({ today: day }), []))
    .filter((t) => n(t.days_late) >= 0 && (emails.includes(String(t.owner_email || '').toLowerCase()) || fold(t.owner_name) === fold(person.name)));
  const follow = await attempt(missing, 'follow-ups', () => all(
    'SELECT title FROM customer_tasks WHERE done_at IS NULL AND due_on <= $1::date AND lower(owner_email) = ANY($2::text[]) ORDER BY due_on', [day, emails]), []);
  const leads = await attempt(missing, 'leads', () => all(
    `SELECT COALESCE(company, contact_name) AS name, next_step FROM leads WHERE stage NOT IN ('won','lost') AND next_step_at <= $1::date AND lower(owner_email) = ANY($2::text[]) ORDER BY next_step_at`, [day, emails]), []);
  const promises = (await attempt(missing, 'promises', () => openPromises({ today: day }), []))
    .filter((p) => p.days_late >= 0 && fold(p.who) === fold(person.name));

  const away = await attempt(missing, 'absences', () => absentOn(day), []);
  const others = people.filter((p) => p !== person && !isAbsent(away, p));
  let drivers = [];
  if (stops.length) {
    const load = await attempt(missing, 'the board', () => all(
      `SELECT u.id, count(*)::int AS k FROM jobs j JOIN users u ON u.id = j.driver_id OR u.id = j.driver2_id
        WHERE j.job_date = $1::date AND j.status <> 'cancelled' GROUP BY 1`, [day]), []);
    drivers = others.filter((p) => p.driver)
      .map((p) => ({ name: p.name, stops: load.filter((l) => p.driverIds.includes(l.id)).reduce((a, l) => a + l.k, 0) }))
      .sort((a, b) => a.stops - b.stops);
  }
  const sameRole = person.role ? others.filter((p) => p.employee && fold(p.role) === fold(person.role)) : [];

  const rows = [
    ...stops.map((s) => `Stop ${s.job_number || ''} ${s.customer_name || ''}${s.city ? `, ${s.city}` : ''}${s.w ? ` from ${s.w.slice(0, 5)}` : ''}${s.paired ? ' (two on this one)' : ''}`.replace(/\s+/g, ' ')),
    ...tasks.map((t) => `Task: ${t.title}`),
    ...follow.map((f) => `Follow-up: ${f.title}`),
    ...leads.map((l) => `Lead: ${l.name}${l.next_step ? `, ${l.next_step}` : ''}`),
    ...promises.map((p) => `Promise: ${p.what}`)
  ];
  const cover = [];
  if (stops.length) cover.push(drivers.length ? `Drivers for the stops: ${drivers.slice(0, 4).map((d) => `${d.name} (${d.stops ? `${plural(d.stops, 'stop')} already` : 'nothing booked'})`).join(', ')}.` : 'No other driver is on the list for the stops.');
  if (rows.length > stops.length) cover.push(sameRole.length ? `Same role: ${sameRole.map((p) => p.name).join(', ')}.` : 'Nobody else has the same role on file.');
  return { rows, cover, missing };
}

const sickDay = (input, today) => {
  const day = input.day ? String(input.day) : today;
  if (!isDay(day) || day < addDays(today, -7) || day > addDays(today, 60)) return null;
  return day;
};

const coverAnswer = (person, day, c, lead) => answer(
  `${lead}${c.rows.length ? `${person.name} has ${plural(c.rows.length, 'thing')} on ${weekdayName(day)}.` : `I find nothing booked or due for ${person.name} on ${weekdayName(day)}.`}`,
  c.rows,
  { whoCouldCover: c.cover, missing: c.missing, note: 'Nothing has been reassigned. I only know who has less booked, not who is free or willing. Work that is not recorded does not show.' }, 15);

async function coverReport({ today, input }) {
  const day = sickDay(input, today);
  if (!day) return { error: 'Which day?' };
  const found = await onePerson(input.who);
  if (found.error) return found;
  return coverAnswer(found.person, day, await coverFor(found.person, day, found.people), '');
}

async function sickCall(input, { today, by }) {
  const day = sickDay(input, today);
  if (!day) return { error: 'Which day?' };
  const found = await onePerson(input.who);
  if (found.error) return found;
  const { person } = found;
  await ensureTeamSchema();
  // Only that they are off. No illness or medical detail is stored.
  await query('INSERT INTO manager_absences (who, who_email, day, recorded_by) VALUES ($1,$2,$3::date,$4) ON CONFLICT (who, day) DO NOTHING',
    [person.name, [...person.emails][0] || null, day, by]);
  const out = coverAnswer(person, day, await coverFor(person, day, found.people), 'Recorded. ');
  return { ok: true, said: `${person.name} recorded off sick on ${day}`, ...out, law: 'Ontario: you cannot require a doctor\'s note for job-protected sick leave.' };
}

// ── 32. The day, per person ─────────────────────────────────────────────────
export async function scorecardFigures({ day }) {
  const missing = [];
  const people = await team(missing);
  const rows = new Map(people.map((p) => [p, {}]));
  const put = (email, name, key, value) => {
    const p = personFor(people, email, name);
    if (p && n(value)) rows.get(p)[key] = n(rows.get(p)[key]) + n(value);
  };
  const hours = await attempt(missing, 'clocked hours', async () => (await import('./hours')).hoursReport({ from: day, to: day }));
  for (const h of hours?.people || []) {
    put(h.email, h.person, 'hours', h.hours);
    put(h.email, h.person, 'open', h.open);
  }
  const each = async (label, sql, keys) => {
    for (const r of await attempt(missing, label, () => all(sql, [day]), [])) for (const k of keys) put(r.email, r.name, k, r[k]);
  };
  await each('stops', `SELECT u.email, u.name, count(*) FILTER (WHERE j.status = 'done')::int AS done, count(*) FILTER (WHERE j.status = 'failed')::int AS failed
      FROM jobs j JOIN users u ON u.id = j.driver_id OR u.id = j.driver2_id WHERE j.job_date = $1::date GROUP BY u.id, u.email, u.name`, ['done', 'failed']);
  await each('lead activity', `SELECT lower(by_email) AS email, max(by_name) AS name, count(*)::int AS touches FROM lead_activities WHERE (occurred_at ${TZ})::date = $1::date GROUP BY 1`, ['touches']);
  await each('invoices', `SELECT lower(created_by) AS email, max(created_by_name) AS name, count(*)::int AS invoices FROM invoices WHERE COALESCE(channel,'manual') <> 'web' AND status <> 'void' AND (created_at ${TZ})::date = $1::date GROUP BY 1`, ['invoices']);
  await each('unit moves', `SELECT lower(moved_by) AS email, max(moved_by_name) AS name, count(*)::int AS moves FROM unit_moves WHERE (moved_at ${TZ})::date = $1::date GROUP BY 1`, ['moves']);
  await each('tasks', `SELECT lower(owner_email) AS email, max(owner_name) AS name, count(*)::int AS tasks FROM manager_tasks WHERE status = 'done' AND (done_at ${TZ})::date = $1::date GROUP BY 1`, ['tasks']);
  await each('follow-ups', `SELECT lower(done_by) AS email, NULL AS name, count(*)::int AS followups FROM customer_tasks WHERE (done_at ${TZ})::date = $1::date GROUP BY 1`, ['followups']);
  // Sales: count and value before tax. Never cost, profit or pay.
  for (const r of await attempt(missing, 'sales', () => all(
    `SELECT o.sales_rep AS name, count(*)::int AS sales, COALESCE(sum(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)),0)::float AS value
       FROM orders o WHERE ${SALE('o')} AND COALESCE(o.sales_rep,'') <> '' AND (o.created_at ${TZ})::date = $1::date GROUP BY 1`, [day]), [])) {
    const first = people.filter((p) => fold(p.name.split(' ')[0]) === fold(r.name));
    const name = personFor(people, null, r.name)?.name || (first.length === 1 ? first[0].name : r.name);
    put(null, name, 'sales', r.sales);
    put(null, name, 'value', r.value);
  }
  return { list: people.map((p) => ({ name: p.name, ...rows.get(p) })), missing };
}

const scoreLine = (r) => {
  const bits = [
    r.hours && `${r.hours.toFixed(1)}h clocked`, r.open && 'still clocked in',
    (r.done || r.failed) && `${n(r.done)} stops done${r.failed ? `, ${r.failed} failed` : ''}`,
    r.touches && plural(r.touches, 'lead touch', 'lead touches'), r.invoices && plural(r.invoices, 'invoice'),
    r.moves && plural(r.moves, 'unit move'), r.tasks && `${plural(r.tasks, 'task')} closed`, r.followups && `${plural(r.followups, 'follow-up')} done`,
    r.sales && `${plural(r.sales, 'sale')}, ${money(r.value || 0)} before tax`
  ].filter(Boolean);
  return `${r.name}: ${bits.join(', ') || 'nothing recorded'}`;
};

async function scorecard({ today, input }) {
  const day = input.day ? String(input.day) : today;
  if (!isDay(day) || day > today) return { error: 'Which day? It cannot be in the future.' };
  const { list, missing } = await scorecardFigures({ day });
  const named = input.who ? list.filter((r) => fold(r.name).includes(fold(input.who))) : list;
  if (input.who && !named.length) return { error: `I have nobody called ${clean(input.who, 60)}.` };
  return answer(
    list.length ? `What is on record for ${weekdayName(day)}${day === today ? ' so far' : ''}.` : 'I have nobody on the staff list.',
    named.map(scoreLine),
    { missing, note: 'Nothing recorded is not the same as did nothing. This is not a score or a ranking, and nobody\'s pay comes from it.' }, 20);
}

// ── 33. Hiring: the same questions for everyone, and his own notes ──────────
const COMMON = [
  'Tell me about your last job and why you are looking.',
  'Which days and hours can you work, and when could you start?',
  'Tell me about a time something went wrong at work. What did you do?',
  'What would your last supervisor say you do well, and what would they want you to work on?'
];
const ROLE_QUESTIONS = {
  driver: ['What class of licence do you hold, and what vehicles have you driven?', 'How do you get a heavy appliance up a flight of stairs?', 'A customer says you scratched their floor. What do you do on the spot?'],
  sales: ['Sell me a fridge with a dent in the side.', 'How do you follow up with somebody who said "let me think about it"?', 'A buyer sends a payment screenshot and wants the unit now. What do you do?'],
  warehouse: ['What experience do you have moving heavy goods safely?', 'You cannot find a unit the system says is in a spot. What do you do?', 'How do you keep track of what you have done in a day?'],
  tech: ['Which appliances can you diagnose, and what licences or certificates do you hold?', 'Walk me through a washer that will not drain.', 'When do you stop and say a job is not yours to do?']
};
const roleOf = (v) => { const s = clean(v, 40).toLowerCase(); return /driv|deliver/.test(s) ? 'driver' : /sale|rep/.test(s) ? 'sales' : /tech|repair/.test(s) ? 'tech' : /ware|clean|floor|helper/.test(s) ? 'warehouse' : null; };
const HIRING_LAW = [
  'I only check applicants against the job points you set, and you decide. I do not interview them.',
  'Ontario, since January 2026, employers with 25 or more employees: a public job posting must say if AI is used to screen, assess or select applicants, give the pay or a range, say whether the job is vacant now, and not require Canadian experience; interviewed applicants must be told the outcome within 45 days. Check how many employees you count.',
  'For every employer, the Human Rights Code: do not ask or note age, origin, religion, family plans, disability or the like.'
];

async function hiring({ input }) {
  await ensureTeamSchema();
  const name = clean(input.who, 80);
  if (name) {
    const notes = await all(`SELECT applicant, role, note, (created_at ${TZ})::date::text AS day FROM manager_hiring_notes WHERE lower(applicant) LIKE '%' || lower($1) || '%' ORDER BY id DESC LIMIT 40`, [name]);
    return answer(notes.length ? `Your notes on ${name}.` : `You have no notes on ${name}.`, notes.map((x) => `${x.day} ${x.applicant}${x.role ? ` (${x.role})` : ''}: ${x.note}`), { rules: HIRING_LAW }, 12);
  }
  const role = roleOf(input.role);
  return answer(role ? `Ask every ${role} applicant these, in this order.` : 'Questions for any applicant. Name the role for the extra three.',
    [...COMMON, ...(role ? ROLE_QUESTIONS[role] : [])], { rules: HIRING_LAW, next: 'Afterwards tell me your notes and I will keep them.' }, 8);
}

async function hiringNote(input, { by }) {
  const who = clean(input.who, 80);
  const note = clean(input.note, 1500);
  if (!who) return { error: 'Which applicant?' };
  if (!note) return { error: 'What is your note?' };
  await ensureTeamSchema();
  await query('INSERT INTO manager_hiring_notes (applicant, role, note, recorded_by) VALUES ($1,$2,$3,$4)', [who, roleOf(input.role), note, by]);
  return { ok: true, said: `your note on ${who} is saved` };
}

// ── 34. Truck checks ────────────────────────────────────────────────────────
export const CHECK_ITEMS = ['Brakes', 'Tires and wheels', 'Steering', 'Lights and signals', 'Mirrors and glass', 'Horn and wipers', 'Fluid leaks', 'Liftgate or ramp', 'Straps and load restraints', 'Insurance, ownership and safety papers'];
const SAFETY = /brake|steer|tire|tyre|wheel|light|signal|liftgate|ramp|leak|coupl|suspension/i;
const TRUCK_LAW = 'If a truck is over 4,500 kg registered gross weight, Ontario requires its own daily inspection report. This note does not replace it.';

async function findVehicle(name) {
  const list = await all('SELECT id, name, plate FROM vehicles WHERE active ORDER BY name');
  const q = fold(name);
  const hits = q ? list.filter((v) => fold(v.name) === q) : [];
  const loose = hits.length ? hits : list.filter((v) => q && (fold(v.name).includes(q) || fold(v.plate) === q));
  const pick = loose.length ? loose : (!q && list.length === 1 ? list : []);
  if (pick.length === 1) return { vehicle: pick[0] };
  return { error: list.length ? `Which truck: ${list.map((v) => v.name).join(', ')}?` : 'No truck is set up in dispatch yet.' };
}

/** Also usable by a driver screen later. `ok` true means he SAID nothing is wrong. */
export async function recordInspection(input, { today = torontoToday(), by = 'Owner', mail } = {}) {
  const defects = (Array.isArray(input.defects) ? input.defects : []).map((d) => clean(d, 200)).filter(Boolean).slice(0, 15);
  if (!defects.length && input.all_ok !== true) return { error: 'Was anything wrong? Name the defects, or say everything was fine.' };
  await ensureTeamSchema();
  const v = await findVehicle(input.vehicle);
  if (v.error) return v;
  const driver = clean(input.driver, 80) || null;
  const row = await one('INSERT INTO manager_truck_checks (vehicle, vehicle_id, driver, day, defects, recorded_by) VALUES ($1,$2,$3,$4::date,$5,$6) RETURNING id',
    [v.vehicle.name, v.vehicle.id, driver, today, defects, by]);
  if (!defects.length) return { ok: true, id: row.id, said: `${v.vehicle.name} checked, nothing wrong reported`, note: TRUCK_LAW };
  const serious = defects.some((d) => SAFETY.test(d));
  const send = mail || (await import('./email')).sendEmail;
  const r = await Promise.resolve(send({
    to: dispatchDesk(), subject: `Truck defect: ${v.vehicle.name}`,
    html: `<p>${esc(v.vehicle.name)}, ${esc(today)}${driver ? `, reported by ${esc(driver)}` : ''}.</p><ul>${defects.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>${serious ? '<p><b>Looks safety related. Have it checked before it goes out.</b></p>' : ''}`
  })).catch((e) => ({ ok: false, error: e?.message }));
  return {
    ok: true, id: row.id,
    said: `check ${row.id}: ${v.vehicle.name} has ${plural(defects.length, 'defect')}, ${r?.ok ? 'the office has been emailed' : 'but the email to the office did NOT go, so tell them'}`,
    ...(serious ? { warning: 'Looks safety related. Have it checked before it goes out.' } : {}),
    officeTold: !!r?.ok, note: TRUCK_LAW
  };
}

const openDefects = async () => {
  await ensureTeamSchema();
  return all(`SELECT id, vehicle, driver, day::text AS day, defects FROM manager_truck_checks WHERE fixed_at IS NULL AND cardinality(defects) > 0 ORDER BY day, id`);
};
const defectLine = (c) => `${c.id}: ${c.vehicle}, ${c.day}: ${c.defects.join('; ')}`;

async function inspections({ today }) {
  const open = await openDefects();
  const todays = await all('SELECT DISTINCT vehicle FROM manager_truck_checks WHERE day = $1::date', [today]);
  return answer(open.length ? `${plural(open.length, 'truck check')} with defects not marked fixed.` : 'No open truck defects are on record.', open.map(defectLine),
    { checkedToday: todays.map((t) => t.vehicle), checklist: CHECK_ITEMS, note: TRUCK_LAW });
}

async function defectFixed(input) {
  await ensureTeamSchema();
  const row = await one('UPDATE manager_truck_checks SET fixed_at = now(), fixed_note = $2 WHERE id = $1 AND fixed_at IS NULL AND cardinality(defects) > 0 RETURNING id, vehicle',
    [Math.trunc(n(input.id)), clean(input.note) || null]);
  return row ? { ok: true, said: `${row.vehicle} defects on check ${row.id} are marked fixed` } : { error: 'There is no open defect with that number.' };
}

// ── 35. Delivery clients to go after, from our own leads ────────────────────
const DELIVERY_SEGMENTS = ['retailer', 'logistics', 'property_management', 'builder', 'storage_moving'];
const TEMP = { hot: 3, warm: 2, cold: 1 };

export async function b2bProspects() {
  const missing = [];
  const leads = await all(
    `SELECT id, company, contact_name, email, phone, segment, temperature, stage, owner_email, interest_tags, first_touch_at, source
       FROM leads WHERE stage NOT IN ('won','lost') AND COALESCE(company,'') <> ''
        AND (side = 'rs' OR 'delivery' = ANY(interest_tags) OR segment = ANY($1::text[]))
      ORDER BY id LIMIT 500`, [DELIVERY_SEGMENTS]);
  const clients = new Set((await attempt(missing, 'the client list', () => all('SELECT name FROM clients'), [])).map((c) => supplierKey(c.name)));
  const rank = (l) => ((l.interest_tags || []).includes('delivery') ? 100 : 0) + (DELIVERY_SEGMENTS.includes(l.segment) ? 10 : 0) + (TEMP[l.temperature] || 0);
  return { leads: leads.filter((l) => !clients.has(supplierKey(l.company))).sort((a, b) => rank(b) - rank(a) || a.id - b.id), missing };
}

export async function draftPitch(lead, { rep, repPhone } = {}) {
  const c = await import('./sales-content');
  const seg = c.SEGMENT_PITCHES.find((s) => s.key === lead.segment && !s.hold && s.email);
  const subject = seg ? seg.email.subject : 'delivery and installation, scheduled and photographed';
  const body = seg ? seg.email.body
    : `Hi {first_name}, {rep_name} at RS Solutions. We deliver, install and haul away appliances across the GTA, scheduled within 2–3 days, and every drop is photographed and signed for.\n\nIf {company} has a delivery coming up, send me the item and the address and I will quote it.\n\n{rep_name} · RS Solutions · 1135 Squires Beach Rd, Pickering · reply STOP to unsubscribe`;
  const fill = (t) => t
    .replaceAll('{first_name}', clean(lead.contact_name, 60).split(' ')[0] || 'there')
    .replaceAll('{company}', lead.company || 'your company')
    .replaceAll('{rep_name}', clean(rep, 60) || '[your name]')
    .replaceAll('{rep_phone}', clean(repPhone, 30) || '[your phone]');
  return { to: lead.email || null, phone: lead.phone || null, subject: fill(subject), body: fill(body) };
}

async function prospects({ input }) {
  const { leads, missing } = await b2bProspects();
  if (!leads.length) return answer('No open business lead fits delivery work. I only look at leads already in the tracker.', [], { missing });
  const chosen = input.id ? leads.find((l) => l.id === Number(input.id)) : leads[0];
  if (!chosen) return { error: 'That lead is not on the delivery prospect list.' };
  return answer(`${plural(leads.length, 'open business lead')} could be delivery clients. Draft below is for ${chosen.company}.`,
    leads.map((l) => `${l.id}: ${l.company}, ${(l.segment || 'segment not set').replace(/_/g, ' ')}, ${l.temperature}${l.first_touch_at ? '' : ', never contacted'}${l.owner_email ? `, with ${l.owner_email.split('@')[0]}` : ', unassigned'}`),
    { draft: await draftPitch(chosen, { rep: input.rep }), missing, draftOnly: 'Nothing is sent. Check you may email them (anti-spam law) before anybody does. Leads only; I do not search outside our records.' });
}

// ── 36. Which ads turned into sales ─────────────────────────────────────────
export async function adSales({ today = torontoToday(), days = 30 } = {}) {
  const d = Math.min(180, Math.max(1, Math.round(n(days) || 30)));
  const from = addDays(today, -(d - 1));
  const missing = [];
  const VALUE = `(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0))::float`;
  const orders = await attempt(missing, 'sales', () => all(
    `SELECT o.id, o.lead_source, ${VALUE} AS value, NULLIF(to_jsonb(o)->>'utm_campaign','') AS campaign
       FROM orders o WHERE ${SALE('o')} AND (o.created_at ${TZ})::date BETWEEN $1::date AND $2::date`, [from, today]), []);
  // A lead that carries an ad mark, matched to a later sale on email or phone. Earliest lead gets the sale.
  const matched = await attempt(missing, 'ad leads', () => all(
    `SELECT DISTINCT ON (o.id) o.id, COALESCE(NULLIF(l.utm_campaign,''), NULLIF(l.utm_source,''), l.source) AS ad
       FROM orders o JOIN leads l
         ON ((COALESCE(l.email,'') <> '' AND lower(o.email) = lower(l.email))
          OR (length(regexp_replace(COALESCE(l.phone,''), '\\D', '', 'g')) >= 10
              AND right(regexp_replace(COALESCE(o.phone,''), '\\D', '', 'g'), 10) = right(regexp_replace(l.phone, '\\D', '', 'g'), 10)))
        AND l.created_at <= o.created_at + interval '1 day' AND l.created_at > o.created_at - interval '90 days'
      WHERE ${SALE('o')} AND (o.created_at ${TZ})::date BETWEEN $1::date AND $2::date
        AND (COALESCE(l.utm_campaign,'') <> '' OR COALESCE(l.utm_source,'') <> '' OR l.source IN ('google_ads','social'))
      ORDER BY o.id, l.created_at`, [from, today]), []);
  const spend = await attempt(missing, 'ad spend', () => all(
    `SELECT channel, COALESCE(sum(amount),0)::float AS v FROM ad_spend WHERE spent_on BETWEEN $1::date AND $2::date GROUP BY 1 ORDER BY 2 DESC`, [from, today]), []);
  const byAd = new Map();
  const stated = new Map();
  let total = 0; let tied = 0;
  const via = new Map(matched.map((m) => [m.id, m.ad]));
  const bump = (map, key, v) => { const x = map.get(key) || { k: 0, v: 0 }; map.set(key, { k: x.k + 1, v: x.v + v }); };
  for (const o of orders) {
    total += o.value;
    const ad = o.campaign || via.get(o.id);
    if (ad) { tied += o.value; bump(byAd, ad, o.value); }
    bump(stated, o.lead_source || 'none', o.value);
  }
  const sorted = (m) => [...m].sort((a, b) => b[1].v - a[1].v);
  return { days: d, orders: orders.length, total, tied, byAd: sorted(byAd), stated: sorted(stated), spend, missing };
}

async function adReport({ today, input }) {
  const a = await adSales({ today, days: input.days });
  if (!a.orders) return answer(`No sales are on record in the last ${a.days} days.`, [], { missing: a.missing, spend: a.spend });
  const none = a.stated.find(([k]) => k === 'none')?.[1];
  return answer(
    `Of ${money(a.total)} in sales before tax in ${a.days} days, ${money(a.tied)} can be tied to a campaign or ad lead and ${money(a.total - a.tied)} cannot.`,
    [
      ...a.byAd.map(([k, x]) => `Ad "${k}": ${plural(x.k, 'sale')}, ${money(x.v)}`),
      ...a.stated.filter(([k]) => k !== 'none').map(([k, x]) => `Staff or checkout said ${leadSourceLabel(k) || k}: ${plural(x.k, 'sale')}, ${money(x.v)}`),
      ...(none ? [`Source not recorded: ${plural(none.k, 'sale')}, ${money(none.v)}`] : [])
    ],
    {
      spend: a.spend.map((s) => `${s.channel}: ${money(s.v)}`), missing: a.missing,
      note: 'Not tied does not mean the ad did nothing: Marketplace messages, calls and walk-ins carry no ad mark. The two views overlap, so do not add them. "Website" is how they bought, not which ad.'
    }, 12);
}

// ── 37. New arrivals onto the approval board. Publishes nothing. ────────────
const BASELINE = '__baseline__';
const POSTS_A_DAY = 3;

export async function arrivalDrafts({ today = torontoToday(), skus = null } = {}) {
  await ensureTeamSchema();
  const { getAvailable } = await import('./inventory');
  const { decorate } = await import('./pricing');
  const { hasRealImage } = await import('./images');
  const units = (await decorate((await getAvailable()).filter((u) => !u.comingSoon && !u.marketplace && !u.vesta))).filter((u) => n(u.price) > 0);
  const seen = new Set((await all('SELECT sku FROM manager_arrivals_seen')).map((r) => r.sku));
  const wanted = skus?.length ? new Set(skus.map((s) => String(s).trim().toUpperCase())) : null;
  if (!wanted && !seen.has(BASELINE)) return { baseline: [...units.map((u) => u.id), BASELINE], posts: [], noPhoto: 0 };
  const fresh = units.filter((u) => (wanted ? wanted.has(String(u.id).toUpperCase()) : !seen.has(u.id)));
  const groups = new Map();
  let noPhoto = 0;
  for (const u of fresh) {
    if (!hasRealImage(u)) { noPhoto += 1; continue; } // stays unseen until it has a picture
    const key = u.model ? `${fold(u.make)}|${fold(u.model)}` : u.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(u);
  }
  const picked = [...groups.values()].map((g) => g.sort((a, b) => a.price - b.price)).sort((a, b) => a[0].price - b[0].price).slice(0, POSTS_A_DAY);
  const abs = (src) => (/^https:/.test(src) ? src : `${SITE_URL}${src.startsWith('/') ? '' : '/'}${src}`);
  const posts = picked.map((g) => {
    const u = g[0];
    const name = [u.make, u.model].filter(Boolean).join(' ') || u.title;
    return {
      ref: `arrival-${u.id}`.slice(0, 60), brand: 'Bargain Bay', channel: 'Facebook and Instagram',
      title: `New arrival: ${name}`,
      caption: `Just in: ${u.title || name}\n${u.condition}. ${g.length > 1 ? 'From ' : ''}${money(u.price)} + HST\nPickup in Pickering or delivery across the GTA.\n${SITE_URL}${modelUrl(u)}`,
      image_url: abs(u.image), planned_for: today, skus: g.map((x) => x.id)
    };
  });
  return { baseline: null, posts, noPhoto };
}

const markSeen = (skus) => query('INSERT INTO manager_arrivals_seen (sku) SELECT unnest($1::text[]) ON CONFLICT (sku) DO NOTHING', [skus]);

async function putOnBoard(draft) {
  await ensureTeamSchema();
  if (draft.baseline) { await markSeen(draft.baseline); return { added: 0, baseline: draft.baseline.length - 1 }; }
  const r = await addPosts(draft.posts);
  const used = draft.posts.flatMap((p) => p.skus);
  if (used.length) await markSeen(used);
  return { added: r.added };
}

async function arrivals({ today }) {
  const d = await arrivalDrafts({ today });
  if (d.baseline) return answer('New-arrival tracking has not started. The first run only notes what is already on sale.', [], { next: 'team_record propose_posts starts it, or name the units to draft.' });
  return answer(d.posts.length ? `${plural(d.posts.length, 'new-arrival post')} I could put on the approval board.` : 'No new arrivals with a photo to propose.',
    d.posts.map((p) => `${p.title}: ${p.caption.split('\n')[1]}`), { ...(d.noPhoto ? { noPhoto: `${plural(d.noPhoto, 'new unit')} left out for want of a photo.` } : {}), note: 'Nothing is published by me.' });
}

async function proposePosts(input, { today }) {
  const skus = (Array.isArray(input.skus) ? input.skus : []).map((s) => clean(s, 60)).filter(Boolean);
  const d = await arrivalDrafts({ today, skus });
  if (skus.length && !d.posts.length) return { error: d.noPhoto ? 'Those units have no photo yet.' : 'None of those units is on sale.' };
  if (!d.baseline && !d.posts.length) return { error: 'There are no new arrivals with a photo to propose.' };
  const r = await putOnBoard(d);
  return {
    ok: true,
    said: d.baseline ? `noted the ${plural(r.baseline, 'unit')} already on sale; new ones from here can be proposed` : `${plural(r.added, 'post')} put on the approval board, nothing published`
  };
}

// ── 38. Auctions and liquidation sales he wants watched ─────────────────────
export async function upcomingAuctions({ today = torontoToday() } = {}) {
  await ensureTeamSchema();
  return all(`SELECT id, name, on_date::text AS on_date, note, (on_date - $1::date)::int AS days FROM manager_auctions
               WHERE status = 'watching' AND on_date >= $1::date - 3 ORDER BY on_date, id LIMIT 100`, [today]);
}
const auctionLine = (a) => `${a.id}: ${a.name}, ${weekdayName(a.on_date)}${a.days === 0 ? ' (today)' : a.days === 1 ? ' (tomorrow)' : a.days < 0 ? ' (passed)' : ` (in ${a.days} days)`}${a.note ? `. ${a.note}` : ''}`;

async function auctions({ today }) {
  const list = await upcomingAuctions({ today });
  return answer(list.length ? `${plural(list.length, 'sale')} on the watch list.` : 'The watch list is empty.', list.map(auctionLine),
    { note: 'Only what you told me. I do not read auction sites, so dates and lots are as you gave them.' }, 10);
}

const auctionInput = (i, today) => {
  const name = clean(i.name, 120);
  if (!name) return { error: 'What is the sale called?' };
  if (!isDay(i.day)) return { error: 'What date is it?' };
  if (i.day < today) return { error: 'That date has passed.' };
  return { name, day: i.day, note: clean(i.note, 300) || null };
};
async function addAuction(input, { today, by }) {
  const a = auctionInput(input, today);
  if (a.error) return a;
  await ensureTeamSchema();
  const dup = await one(`SELECT id FROM manager_auctions WHERE status = 'watching' AND lower(name) = lower($1) AND on_date = $2::date`, [a.name, a.day]);
  if (dup) return { error: `That is already on the list as number ${dup.id}.` };
  const row = await one('INSERT INTO manager_auctions (name, on_date, note, recorded_by) VALUES ($1,$2::date,$3,$4) RETURNING id', [a.name, a.day, a.note, by]);
  return { ok: true, said: `${a.name} on ${a.day} is on the watch list as number ${row.id}` };
}
async function dropAuction(input) {
  await ensureTeamSchema();
  const row = await one(`UPDATE manager_auctions SET status = 'dropped' WHERE id = $1 AND status = 'watching' RETURNING name`, [Math.trunc(n(input.id))]);
  return row ? { ok: true, said: `${row.name} is off the watch list` } : { error: 'There is no sale on the list with that number.' };
}

// ── 39. Where deliveries go, for a second location ──────────────────────────
const WAREHOUSE = [43.8231, -79.0640]; // Squires Beach Rd, approximate
const CITY = {
  pickering: [43.838, -79.087], ajax: [43.851, -79.020], whitby: [43.898, -78.943], oshawa: [43.897, -78.866], bowmanville: [43.913, -78.688],
  scarborough: [43.776, -79.232], toronto: [43.653, -79.383], 'north york': [43.762, -79.411], etobicoke: [43.621, -79.513], markham: [43.856, -79.337],
  'richmond hill': [43.883, -79.440], vaughan: [43.836, -79.498], newmarket: [44.059, -79.461], mississauga: [43.589, -79.644], brampton: [43.732, -79.762],
  oakville: [43.468, -79.688], milton: [43.518, -79.877], burlington: [43.326, -79.799], hamilton: [43.256, -79.871], kitchener: [43.452, -80.493],
  waterloo: [43.464, -80.520], cambridge: [43.362, -80.314], guelph: [43.545, -80.248], brantford: [43.139, -80.264], barrie: [44.389, -79.690],
  peterborough: [44.309, -78.320], 'st catharines': [43.159, -79.247], 'niagara falls': [43.090, -79.085]
};
const km = (a, b) => {
  const rad = (x) => (x * Math.PI) / 180;
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
};
const cityKey = (c) => String(c || '').toLowerCase().replace(/,.*$/, '').replace(/\./g, '').replace(/\s+/g, ' ').trim();

export async function deliveryMap({ today = torontoToday(), days = 180 } = {}) {
  const d = Math.min(365, Math.max(30, Math.round(n(days) || 180)));
  const rows = await all(
    `SELECT city, lat::float AS lat, lng::float AS lng, (COALESCE(to_jsonb(j)->>'pickup_address','') <> '') AS elsewhere
       FROM jobs j WHERE status = 'done' AND type <> 'return_to_base' AND job_date BETWEEN $1::date AND $2::date`, [addDays(today, -d), today]);
  const cities = new Map();
  let unplaced = 0; let elsewhere = 0;
  for (const r of rows) {
    if (r.elsewhere) elsewhere += 1;
    const key = cityKey(r.city);
    const xy = r.lat && r.lng ? [r.lat, r.lng] : CITY[key];
    if (!xy) { unplaced += 1; continue; }
    const name = key || 'city not recorded';
    const c = cities.get(name) || { name, k: 0, lat: 0, lng: 0 };
    c.k += 1; c.lat += xy[0]; c.lng += xy[1];
    cities.set(name, c);
  }
  const list = [...cities.values()].map((c) => {
    const xy = [c.lat / c.k, c.lng / c.k];
    return { name: c.name.replace(/\b\w/g, (x) => x.toUpperCase()), stops: c.k, km: Math.round(km(WAREHOUSE, xy)), xy };
  }).sort((a, b) => b.stops - a.stops);
  const far = list.filter((c) => c.km > 50);
  // The far town with the most stops within 30 km of it.
  const clusters = far.map((c) => ({ around: c.name, stops: far.filter((o) => km(c.xy, o.xy) <= 30).reduce((a, o) => a + o.stops, 0), km: c.km })).sort((a, b) => b.stops - a.stops);
  return { days: d, total: rows.length, placed: rows.length - unplaced, unplaced, elsewhere, far: far.reduce((a, c) => a + c.stops, 0), cluster: clusters[0] || null, cities: list };
}

async function secondLocation({ today, input }) {
  const m = await deliveryMap({ today, days: input.days });
  if (m.placed < 20) return answer(`Only ${plural(m.placed, 'finished stop')} with a place in ${m.days} days. That is too few to judge a second location.`, m.cities.map((c) => `${c.name}: ${plural(c.stops, 'stop')}, ${c.km} km`));
  return answer(
    `${m.far} of ${m.placed} finished stops in ${m.days} days were more than 50 km from Pickering${m.cluster ? `; the biggest far group is ${m.cluster.stops} around ${m.cluster.around}, ${m.cluster.km} km out` : ''}.`,
    m.cities.map((c) => `${c.name}: ${plural(c.stops, 'stop')}, about ${c.km} km`),
    {
      ...(m.elsewhere ? { startedElsewhere: `${plural(m.elsewhere, 'stop')} were picked up somewhere else, so Pickering distance overstates their drive.` } : {}),
      ...(m.unplaced ? { unplaced: `${plural(m.unplaced, 'stop')} had no place I could map.` } : {}),
      cannotKnow: 'Distances are straight lines, not drive time. I do not know rents, zoning, parking and loading, who would staff it, customers you lost to distance, or whether this work will last (one client can be most of a town).'
    });
}

// ── 40. Friday, in a minute ─────────────────────────────────────────────────
export async function weeklyState({ today = torontoToday() } = {}) {
  const missing = [];
  const rows = [];
  const cmp = await attempt(missing, 'the week\'s figures', () => compareAround(addDays(today, -7), 7));
  const get = (k) => cmp?.lines.find((l) => l.key === k);
  const vs = (l, f = String) => `${f(l.after)} (week before ${f(l.before)})`;
  const cash = (v) => money(Math.round(v));
  const sales = get('sales');
  if (sales) rows.push(`Sales before tax: ${vs(sales, cash)}.`);
  const profit = get('profit');
  if (profit) rows.push(`Gross profit: ${vs(profit, cash)}.`);
  const stops = get('stops');
  const failed = get('failed');
  if (stops || failed) rows.push(`Deliveries: ${stops?.after || 0} done, ${failed?.after || 0} failed.`);
  const leads = get('leads');
  if (leads) rows.push(`New leads: ${vs(leads)}.`);
  for (const m of cmp?.missing || []) if (!missing.includes(m)) missing.push(m);
  const owed = await attempt(missing, 'money owed to us', () => one(
    `SELECT COALESCE(sum(i.total - COALESCE((SELECT sum(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0)),0)::float AS v
       FROM invoices i WHERE i.status IN ('open','partial') AND i.due_date < $1::date`, [today]));
  if (owed?.v > 0) rows.push(`Past due to collect: ${money(owed.v)}.`);
  const roll = await attempt(null, 'bank', async () => (await import('./bankroll')).bankrollSummary(today));
  if (roll?.bankKnown) rows.push(`Bank: ${money(n(roll.total))}.`);
  else missing.push('the bank balance');
  const trouble = [];
  const late = (await attempt(missing, 'tasks', () => openTasks({ today }), [])).filter((t) => n(t.days_late) > 0).length;
  if (late) trouble.push(plural(late, 'overdue task'));
  const defects = await attempt(missing, 'truck checks', openDefects, []);
  if (defects.length) trouble.push(`open truck defects on ${[...new Set(defects.map((x) => x.vehicle))].join(', ')}`);
  if (trouble.length) rows.push(`Watch: ${trouble.join('; ')}.`);
  const soon = (await attempt(missing, 'the auction list', () => upcomingAuctions({ today }), [])).filter((a) => a.days >= 0 && a.days <= 7);
  if (soon.length) rows.push(`Sales to watch next week: ${soon.map((a) => `${a.name} ${weekdayName(a.on_date)}`).join(', ')}.`);
  return { rows, missing };
}

async function weekly({ today }) {
  const s = await weeklyState({ today });
  return answer(s.rows.length ? 'State of the company, last seven days.' : 'There is nothing on record for the week.', s.rows,
    { missing: s.missing, note: 'From the records only. Say headline then rows, about a minute.' }, 10);
}

// ── The two tools ───────────────────────────────────────────────────────────
const REPORTS = {
  schedule_draft: scheduleDraft, cover: coverReport, scorecard, hiring, truck_checks: inspections, b2b_prospects: prospects,
  ad_sales: adReport, arrival_posts: arrivals, auctions, second_location: secondLocation, weekly_state: weekly
};
const ACTIONS = {
  sick_call: sickCall, hiring_note: hiringNote, truck_check: (i, c) => recordInspection(i, c), defect_fixed: defectFixed,
  add_auction: addAuction, drop_auction: dropAuction, propose_posts: proposePosts
};

const str = (description) => ({ type: 'string', description });
const numb = (description) => ({ type: 'number', description });
const pick = (values, description) => ({ type: 'string', enum: values, description });

export const TOOLS_TM = [
  {
    name: 'team_insight',
    description: 'Read only. schedule_draft; cover (who has what, if somebody is off); scorecard; hiring (questions, his notes); truck_checks; b2b_prospects; ad_sales; arrival_posts; auctions; second_location; weekly_state.',
    input_schema: {
      type: 'object',
      properties: {
        report: pick(Object.keys(REPORTS), 'Which one.'),
        who: str('cover, scorecard: staff name. hiring: applicant.'),
        day: str('cover, scorecard: YYYY-MM-DD. Default today.'),
        role: str('hiring: driver, sales, warehouse or tech.'),
        id: numb('b2b_prospects: which lead to draft for.'),
        rep: str('b2b_prospects: name to sign the draft.'),
        days: numb('ad_sales (default 30), second_location (default 180).')
      },
      required: ['report']
    }
  },
  {
    name: 'team_record',
    description: 'Write down what he said: sick_call, hiring_note (his words only), truck_check (defects email the office), defect_fixed, add_auction, drop_auction, propose_posts (approval board only). After his yes.',
    input_schema: {
      type: 'object',
      properties: {
        action: pick(Object.keys(ACTIONS), 'What to record.'),
        who: str('sick_call: staff name. hiring_note: applicant.'),
        day: str('sick_call: default today. add_auction: the sale date. YYYY-MM-DD.'),
        role: str('hiring_note.'),
        note: str('hiring_note, defect_fixed, add_auction.'),
        vehicle: str('truck_check: truck name.'),
        driver: str('truck_check: who checked it.'),
        defects: { type: 'array', items: { type: 'string' }, description: 'truck_check: each thing wrong.' },
        all_ok: { type: 'boolean', description: 'truck_check: true only if he said nothing was wrong.' },
        name: str('add_auction.'),
        id: numb('defect_fixed: check number. drop_auction: list number.'),
        skus: { type: 'array', items: { type: 'string' }, description: 'propose_posts: only if he names units.' }
      },
      required: ['action']
    }
  }
];
export const NAMES_TM = new Set(TOOLS_TM.map((t) => t.name));
export const GATED_TM = new Set(['team_record']);

export async function readBackTM(name, input = {}) {
  if (name !== 'team_record') return name;
  const who = clean(input.who, 80) || 'somebody';
  switch (input.action) {
    case 'sick_call': return `record ${who} off sick ${input.day ? `on ${input.day}` : 'today'}`;
    case 'hiring_note': return `save your note on ${who}: ${clean(input.note, 300)}`;
    case 'truck_check': {
      const list = (Array.isArray(input.defects) ? input.defects : []).map((d) => clean(d, 100)).filter(Boolean);
      const truck = clean(input.vehicle, 60) || 'the truck';
      return list.length ? `record these defects on ${truck} and email the office: ${list.join('; ')}` : `record that ${truck} was checked with nothing wrong`;
    }
    case 'defect_fixed': {
      const c = (await openDefects().catch(() => [])).find((x) => x.id === Number(input.id));
      return `mark ${c ? `${c.vehicle}: ${c.defects.join('; ')}` : `check ${input.id}`} as fixed`;
    }
    case 'add_auction': return `watch ${clean(input.name, 120) || 'a sale'} on ${input.day || 'a date you have not given'}`;
    case 'drop_auction': {
      const a = (await upcomingAuctions().catch(() => [])).find((x) => x.id === Number(input.id));
      return `take ${a ? a.name : `number ${input.id}`} off the watch list`;
    }
    case 'propose_posts': return `put new-arrival drafts${input.skus?.length ? ` for ${input.skus.join(', ')}` : ''} on the approval board; nothing is published`;
    default: return 'record something for the team';
  }
}

export async function runToolTM(name, input = {}, ctx = {}, said = async () => {}) {
  if (!NAMES_TM.has(name)) return { error: 'Unknown tool.' };
  if (!hasDb()) return { error: 'I cannot reach the records right now.' };
  const today = torontoToday(ctx.now || new Date());
  try {
    if (name === 'team_insight') {
      const report = Object.hasOwn(REPORTS, input.report) ? REPORTS[input.report] : null;
      return report ? await report({ today, input }) : { error: 'Which report do you want?' };
    }
    const act = Object.hasOwn(ACTIONS, input.action) ? ACTIONS[input.action] : null;
    if (!act) return { error: 'What should I record?' };
    if (ctx.dry) return { ok: true, said: `would ${await readBackTM(name, input)}` };
    const r = await act(input, { today, by: ctx.caller || 'Owner', mail: ctx.mail });
    if (r.ok) await said(ctx.callId, ctx.dept, input.action, r.said, {});
    return r;
  } catch (e) {
    console.error(`${name} failed`, e?.message || e);
    return { error: 'I could not work that out from the records.' };
  }
}

// ── Automatic jobs. All OFF until switched on. Plans only read. ─────────────
export const JOBS_TM = {
  arrival_posts: { label: 'Morning: new-arrival drafts onto the approval board', audience: 'office', defaultOn: false, hours: [8, 12], cap: 1 },
  auction_reminder: { label: 'Auctions you are watching: three days before and on the day', audience: 'owner', defaultOn: false, hours: [8, 12], cap: 5 },
  friday_state: { label: 'Friday: one-minute state of the company', audience: 'owner', defaultOn: false, hours: [16, 21], cap: 1, weekday: 'Fri' }
};

const message = (ref, subject, lines, extra = {}) => ({
  ref, channel: 'email', to: SERVICE_EMAIL, subject, label: subject, body: lines.join('\n'),
  html: `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`, ...extra
});

async function arrivalPlan({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const d = await arrivalDrafts({ today });
  if (d.baseline) {
    return [message(`baseline-${today}`, 'New-arrival drafts are on', [`I noted the ${plural(d.baseline.length - 1, 'unit')} already on sale. From tomorrow only new ones are drafted.`], { draft: d })];
  }
  if (!d.posts.length) return [];
  return [message(today, `${plural(d.posts.length, 'new-arrival post')} waiting for your yes`,
    [...d.posts.map((p) => p.title), 'They are on the approval board. Nothing is published.'], { draft: d })];
}

async function auctionPlan({ now = new Date() } = {}) {
  const list = await upcomingAuctions({ today: torontoToday(now) });
  return list.filter((a) => a.days >= 0 && a.days <= 3).map((a) =>
    message(`${a.id}:${a.on_date}:${a.days === 0 ? 'day' : 'soon'}`, `${a.name} is ${a.days === 0 ? 'today' : a.days === 1 ? 'tomorrow' : `in ${a.days} days`}`, [auctionLine(a)]));
}

async function fridayPlan({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const s = await weeklyState({ today });
  if (!s.rows.length) return [];
  return [message(today, 'State of the company this week', [...s.rows, ...(s.missing.length ? [`Not read: ${s.missing.join(', ')}.`] : [])])];
}

export const PLANS_TM = { arrival_posts: arrivalPlan, auction_reminder: auctionPlan, friday_state: fridayPlan };
// Runs after a message actually went (manager-auto's after()): that is when the drafts reach the board.
export const AFTER_TM = { arrival_posts: (item) => putOnBoard(item.draft) };
