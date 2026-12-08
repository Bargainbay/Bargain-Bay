// The crew, third set: a sick call with the day reshuffled, a reminder to anyone
// still clocked in, a new driver's first day, how-to answers from what is written
// down, each person's top three, hours against stops before payroll, where the
// last answer's numbers came from, and a numbered list texted to him.
//
// Two tools: crew_help only READS; crew_action changes stops or sends a text and
// waits for his yes. Nothing here contacts a customer: the only numbers texted
// are staff numbers from the staff records and the caller's own recorded number.
// Nothing here touches pay or a shift.
//
// Do NOT statically import manager-auto*, manager-tools* or manager-call here:
// they merge these in.
import { query, hasDb } from './db';
import { torontoToday, torontoTime, phoneKey, SERVICE_EMAIL } from './constants';
import { SITE_URL } from './site';
import { findStaff, sendStaffText } from './staff-texts';
import { sendSms } from './sms';
import { callerFor } from './manager-policy';
import { openTasks } from './manager-chase';
import { openPromises } from './manager-brain-company';
import { ensureTeamSchema } from './manager-next-team';
import { claimedFigures, unverifiedFigures } from './figure-check';
import { getPlaybook } from './playbook';
import { TEAM_CHARTER, TEAM_RULES_DEPT } from './manager-charter-text';
import { returnsPolicyBrief } from './return-rules';
import { DELIVERY_SCOPE } from './delivery-scope';

const TZ = `AT TIME ZONE 'America/Toronto'`;
const clean = (v, max = 300) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const clip = (s, max) => (s.length > max ? `${s.slice(0, max - 3)}...` : s);
const fold = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const first = (s) => String(s || '').trim().split(/\s+/)[0] || 'there';
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`));
const addDays = (iso, d) => new Date(Date.parse(`${iso}T12:00:00Z`) + d * 86400_000).toISOString().slice(0, 10);
const dayWords = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(`${iso}T12:00:00Z`));
const plural = (k, w, many) => `${k} ${k === 1 ? w : (many || `${w}s`)}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const all = async (sql, p) => (await query(sql, p)).rows;
const attempt = async (missing, label, fn, fallback) => {
  try { return await fn(); } catch (e) {
    console.error(`crew read failed: ${label}`, e?.message || e);
    if (missing && !missing.includes(label)) missing.push(label);
    return fallback;
  }
};
const answer = (headline, rows = [], extra = {}, max = 10) => {
  const more = rows.length - max;
  return { headline, rows: rows.slice(0, max), ...(more > 0 ? { moreRows: more } : {}), ...extra };
};

// Not memoised (a fresh test database would be skipped). Mirrors migration 0119.
export async function ensureThirdTeamSchema() {
  if (!hasDb()) return;
  await query(`CREATE TABLE IF NOT EXISTS manager_text_lists (
    id serial PRIMARY KEY, caller text NOT NULL, call_id int, items jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now())`);
}

// ── People ──────────────────────────────────────────────────────────────────
// Employees and drivers, one entry per person (matched by email, then by name).
async function crew(missing) {
  const people = [];
  const add = (r, kind) => {
    const email = String(r.email || '').toLowerCase();
    const name = r.name || email;
    let p = people.find((x) => (email && x.emails.has(email)) || fold(x.name) === fold(name));
    if (!p) { p = { name, emails: new Set(), driverIds: [], driver: false }; people.push(p); }
    if (email) p.emails.add(email);
    if (kind === 'driver') { p.driver = true; p.driverIds.push(r.id); }
  };
  (await attempt(missing, 'the staff list', () => all('SELECT id, name, email FROM employees WHERE active'), [])).forEach((r) => add(r, 'employee'));
  (await attempt(missing, 'the driver list', () => all('SELECT id, name, email FROM users WHERE is_driver'), [])).forEach((r) => add(r, 'driver'));
  return people.sort((a, b) => a.name.localeCompare(b.name));
}

// One person by name. Never guesses between two.
function pickPerson(people, who) {
  const term = clean(who, 80);
  if (!term) return { error: 'Who is it?' };
  const exact = people.filter((p) => fold(p.name) === fold(term) || p.emails.has(term.toLowerCase()));
  const hits = exact.length ? exact : people.filter((p) => fold(p.name).includes(fold(term)) && fold(term));
  if (!hits.length) return { error: `I have no staff member or driver called ${term}.` };
  if (hits.length > 1) return { error: `Which one: ${hits.map((p) => p.name).join(', ')}?` };
  return { person: hits[0] };
}

// The number on a staff record, and nowhere else.
async function staffContact(person) {
  for (const email of person.emails) {
    const hit = (await findStaff(email)).matches.find((m) => m.email === email);
    if (hit?.phoneKey) return hit;
  }
  const named = (await findStaff(person.name)).matches.filter((m) => fold(m.name) === fold(person.name) && m.phoneKey);
  return new Set(named.map((m) => m.phoneKey)).size === 1 ? named[0] : null;
}

const absentNames = async (day) => {
  await ensureTeamSchema();
  return all('SELECT who, who_email FROM manager_absences WHERE day = $1::date', [day]);
};
const isAbsent = (list, p) => list.some((a) => fold(a.who) === fold(p.name) || p.emails.has(String(a.who_email || '').toLowerCase()));

// ── 33. A sick call, and the day reshuffled ─────────────────────────────────
const dayInRange = (value, today) => {
  const day = value ? String(value) : today;
  return isDay(day) && day >= today && day <= addDays(today, 60) ? day : null;
};
const OPEN_STOP = `j.status NOT IN ('done','failed','cancelled')`;
const stopsOn = (day) => all(
  `SELECT j.id, j.job_number, j.customer_name, j.city, j.status, j.driver_id, j.driver2_id,
          to_char(j.window_start, 'HH24:MI') AS ws, to_char(j.window_end, 'HH24:MI') AS we
     FROM jobs j WHERE j.job_date = $1::date AND ${OPEN_STOP}
    ORDER BY j.seq NULLS LAST, j.window_start NULLS LAST, j.id`, [day]);
const stopName = (s) => [s.job_number, s.customer_name, s.city].filter(Boolean).join(' ');
const overlaps = (a, b) => !!(a.ws && b.ws && a.ws < (b.we || '23:59') && b.ws < (a.we || '23:59'));
const driversList = async () => all('SELECT id, COALESCE(NULLIF(name, \'\'), email) AS name, lower(email) AS email FROM users WHERE is_driver ORDER BY 2');

export async function proposeReshuffle({ who, day, today = torontoToday() }) {
  const d = dayInRange(day, today);
  if (!d) return { error: 'Which day? Today or later.' };
  const people = await crew([]);
  const found = pickPerson(people, who);
  if (found.error) return found;
  const person = found.person;
  const stops = await stopsOn(d);
  const mine = stops.filter((s) => person.driverIds.includes(s.driver_id) || person.driverIds.includes(s.driver2_id));
  const away = await absentNames(d);
  const drivers = (await driversList()).filter((u) => !person.driverIds.includes(u.id)
    && !isAbsent(away, { name: u.name, emails: new Set([u.email]) }));
  const nameOf = new Map((await driversList()).map((u) => [u.id, u.name]));
  const load = new Map(drivers.map((u) => [u.id, stops.filter((s) => s.driver_id === u.id || s.driver2_id === u.id)]));

  const moves = [];
  const rows = [];
  const nobody = [];
  for (const s of mine) {
    const primary = person.driverIds.includes(s.driver_id);
    const mate = primary ? s.driver2_id : s.driver_id;
    const started = ['en_route', 'arrived'].includes(s.status) ? ' It is already started, so check before moving it.' : '';
    if (primary && mate && load.has(mate)) {
      moves.push({ stop: s.job_number, driver: nameOf.get(mate) });
      rows.push(`${stopName(s)}: ${nameOf.get(mate)}, already riding on it, takes it. Nobody second.${started}`);
      continue;
    }
    const best = drivers.filter((u) => u.id !== mate)
      .map((u) => ({ u, clash: load.get(u.id).filter((x) => overlaps(x, s)).length, k: load.get(u.id).length }))
      .sort((a, b) => a.clash - b.clash || a.k - b.k || a.u.name.localeCompare(b.u.name))[0];
    if (!best) { nobody.push(stopName(s)); continue; }
    moves.push({ stop: s.job_number, driver: best.u.name });
    rows.push(`${stopName(s)}${s.ws ? ` from ${s.ws}` : ''}: ${best.u.name}${primary ? ' drives' : ' rides second'} (${best.k ? `${plural(best.k, 'stop')} already` : 'nothing booked'}${best.clash ? ', times overlap' : ''}).${started}`);
    load.get(best.u.id).push(s);
  }
  return answer(
    mine.length ? `${person.name} is on ${plural(mine.length, 'stop')} on ${dayWords(d)}.` : `${person.name} has no open stop on ${dayWords(d)}.`,
    rows,
    {
      who: person.name, day: d, moves,
      ...(nobody.length ? { nobodyFor: nobody, ask: 'Nobody else can take these. Ask him whether to move them to another day.' } : {}),
      note: 'Nothing has changed. To do it, call crew_action reshuffle with this who, day and moves. I know who has less booked, not who is free or willing.'
    }, 20);
}

// Turns what was asked into exact changes. All of them are checked before any runs.
async function resolveMoves(input, today) {
  const day = dayInRange(input.day, today);
  if (!day) return { error: 'Which day? Today or later.' };
  const people = await crew([]);
  const found = pickPerson(people, input.who);
  if (found.error) return found;
  const person = found.person;
  const stops = await stopsOn(day);
  const drivers = await driversList();
  const nameOf = new Map(drivers.map((u) => [u.id, u.name]));
  const away = await absentNames(day);
  const changes = [];
  const seen = new Set();
  for (const m of Array.isArray(input.moves) ? input.moves : []) {
    const s = stops.find((x) => fold(x.job_number) === fold(m?.stop));
    if (!s) return { error: `${clean(m?.stop, 30) || 'A stop with no number'} is not an open stop on ${day}. Nothing was changed.` };
    if (seen.has(s.id)) return { error: `${s.job_number} is listed twice.` };
    seen.add(s.id);
    const primary = person.driverIds.includes(s.driver_id);
    if (!primary && !person.driverIds.includes(s.driver2_id)) return { error: `${person.name} is not on ${s.job_number}. Nothing was changed.` };
    const toDay = m.day ? String(m.day) : day;
    if (!isDay(toDay) || toDay < today) return { error: `${s.job_number}: that is not a day I can move it to.` };
    let target = null;
    const asked = clean(m.driver, 80);
    if (asked && fold(asked) !== 'none') {
      const hits = drivers.filter((u) => fold(u.name) === fold(asked));
      const loose = hits.length ? hits : drivers.filter((u) => fold(u.name).includes(fold(asked)));
      if (loose.length !== 1) return { error: loose.length ? `Which one: ${loose.map((u) => u.name).join(', ')}?` : `I have no driver called ${asked}.` };
      target = loose[0];
      if (person.driverIds.includes(target.id)) return { error: `${target.name} is the one who is off.` };
      if (toDay === day && isAbsent(away, { name: target.name, emails: new Set([target.email]) })) return { error: `${target.name} is recorded off on ${day}.` };
    }
    if (!asked && toDay === day) return { error: `${s.job_number}: say who takes it, or which day it moves to.` };
    let driverId = s.driver_id;
    let driver2Id = s.driver2_id;
    if (primary) {
      driverId = target?.id ?? null;
      driver2Id = driverId && s.driver2_id !== driverId ? s.driver2_id : null;
    } else driver2Id = target && target.id !== s.driver_id ? target.id : null;
    const who = primary
      ? (driverId ? `${nameOf.get(driverId)} drives instead of ${person.name}${driver2Id ? `, ${nameOf.get(driver2Id)} still second` : ''}` : `nobody assigned${s.driver2_id ? `, and ${nameOf.get(s.driver2_id)} comes off too` : ''}`)
      : (driver2Id ? `${nameOf.get(driver2Id)} rides second instead of ${person.name}` : `${nameOf.get(s.driver_id) || 'the driver'} goes with nobody second`);
    changes.push({ id: s.id, number: s.job_number, driverId, driver2Id, jobDate: toDay === day ? undefined : toDay, words: `${stopName(s)}: ${toDay === day ? '' : `moves to ${dayWords(toDay)}, `}${who}` });
  }
  const left = stops.filter((s) => !seen.has(s.id) && (person.driverIds.includes(s.driver_id) || person.driverIds.includes(s.driver2_id))).map(stopName);
  return { person, day, changes, left };
}

const reshuffleWords = (r) => `record ${r.person.name} off sick on ${r.day}${r.changes.length
  ? ` and make ${plural(r.changes.length, 'change')}: ${r.changes.map((c, i) => `${i + 1}, ${c.words}`).join('; ')}`
  : ', changing no stops'}${r.left.length ? `. Still on ${r.person.name} after this: ${r.left.join('; ')}` : ''}`;

async function doReshuffle(input, { today, by }) {
  const r = await resolveMoves(input, today);
  if (r.error) return r;
  await ensureTeamSchema();
  await query('INSERT INTO manager_absences (who, who_email, day, recorded_by) VALUES ($1,$2,$3::date,$4) ON CONFLICT (who, day) DO NOTHING',
    [r.person.name, [...r.person.emails][0] || null, r.day, by]);
  const { assignJob } = await import('./jobs');
  const done = [];
  const failed = [];
  for (const c of r.changes) {
    try {
      await assignJob(c.id, { driverId: c.driverId, driver2Id: c.driver2Id, ...(c.jobDate ? { jobDate: c.jobDate } : {}) }, by);
      done.push(c.words);
    } catch (e) { failed.push(`${c.number}: ${e?.message || 'did not change'}`); }
  }
  return {
    ok: true,
    said: `${r.person.name} recorded off sick on ${r.day}, ${plural(done.length, 'stop')} changed${failed.length ? `, ${failed.length} NOT changed` : ''}`,
    changed: done, ...(failed.length ? { failed } : {}), ...(r.left.length ? { stillTheirs: r.left } : {}),
    note: 'No customer and no driver has been told. The drivers see it in their app.'
  };
}

// ── 34. Anyone still clocked in ─────────────────────────────────────────────
// Other things already do part of this: lib/work-presence asks "still working?"
// from 8pm, the Tech Manager texts its own list past a limit, and the office gets
// a nightly email. This covers the rest: on his say-so at any time, and (if
// switched on) between 6 and 8pm, and never on top of one of those.
export const REMIND_AFTER_HOURS = 8;
export const AUTO_AFTER_HOURS = 9;
const QUIET_HOURS_AFTER_A_REMINDER = 3;

export async function openClocks({ now = new Date(), missing = [] } = {}) {
  const staff = await attempt(missing, 'the staff clock', () => all(
    `SELECT s.id, s.started_at, COALESCE(NULLIF(e.name,''), e.email) AS name, lower(e.email) AS email, to_jsonb(e)->>'company' AS company
       FROM staff_shifts s JOIN employees e ON e.id = s.employee_id WHERE s.ended_at IS NULL`), []);
  const drivers = await attempt(missing, 'the driver clock', () => all(
    `SELECT s.id, s.started_at, COALESCE(NULLIF(u.name,''), u.email) AS name, lower(u.email) AS email
       FROM driver_shifts s JOIN users u ON u.id = s.user_id WHERE s.ended_at IS NULL`), []);
  const list = [...staff.map((r) => ({ ...r, kind: 'staff' })), ...drivers.map((r) => ({ ...r, kind: 'driver' }))];
  for (const s of list) {
    s.hours = Math.max(0, (now - new Date(s.started_at)) / 3600_000);
    const contact = await staffContact({ name: s.name, emails: new Set(s.email ? [s.email] : []) });
    s.contact = contact;
    const texted = await attempt(null, 'earlier reminders', () => all(
      `SELECT 1 FROM staff_texts WHERE nudge = 'shift_open' AND status = 'sent' AND at > $3::timestamptz - ($4::int * interval '1 hour')
          AND (lower(COALESCE(to_email,'')) = $1 OR (to_phone IS NOT NULL AND to_phone = $2)) LIMIT 1`,
      [s.email || '', contact?.phoneKey || '', now.toISOString(), QUIET_HOURS_AFTER_A_REMINDER]), []);
    const asked = await attempt(null, 'the still-working question', () => all(
      `SELECT 1 FROM shift_checkins WHERE kind = $1 AND shift_id = $2
          AND (asked_at > $3::timestamptz - interval '3 hours' OR (answer = 'yes' AND answered_at > $3::timestamptz - interval '1 hour')) LIMIT 1`,
      [s.kind, s.id, now.toISOString()]), []);
    s.hold = !contact ? 'no number on file' : texted.length ? 'already reminded' : asked.length ? 'already asked if still working' : null;
  }
  return list.sort((a, b) => b.hours - a.hours);
}
const sinceWords = (s, now) => {
  const d = new Date(s.started_at);
  const day = torontoToday(d);
  return day === torontoToday(now) ? torontoTime(d) : `${dayWords(day)} ${torontoTime(d)}`;
};
const clockPlace = (s) => (s.kind === 'driver' ? 'the driver app (dispatch.rssolutions.ca/driver)'
  : s.company === 'rs_solutions' ? 'RS Ops' : 'bargainbay.ca/clock');
export const remindText = (s, now = new Date()) =>
  `Hi ${first(s.name)}, you are still clocked in since ${sinceWords(s, now)}. If you have finished, clock out on ${clockPlace(s)} and tell the office the time you really stopped. If you are still working, ignore this.`;

async function remindTargets(input, { now }) {
  let list = await openClocks({ now });
  if (clean(input.who)) {
    list = list.filter((s) => fold(s.name).includes(fold(input.who)));
    if (!list.length) return { error: `${clean(input.who, 60)} is not clocked in.` };
    if (new Set(list.map((s) => fold(s.name))).size > 1) return { error: `Which one: ${list.map((s) => s.name).join(', ')}?` };
  } else {
    const min = Number.isFinite(Number(input.hours)) && input.hours !== undefined && input.hours !== '' ? Math.max(0, Number(input.hours)) : REMIND_AFTER_HOURS;
    list = list.filter((s) => s.hours >= min);
  }
  const send = [];
  const held = [];
  for (const s of list) {
    if (s.hold) held.push(`${s.name}: ${s.hold}`);
    else if (!send.some((x) => x.contact.phoneKey === s.contact.phoneKey)) send.push(s);
  }
  return { send, held };
}

async function stillClockedIn({ now }) {
  const missing = [];
  const list = await openClocks({ now, missing });
  return answer(list.length ? `${plural(list.length, 'shift')} still open.` : missing.length ? 'I could not read the clocks.' : 'Nobody is clocked in.',
    list.map((s) => `${s.name}: ${s.hours.toFixed(1)} hours, since ${sinceWords(s, now)} on ${s.kind === 'driver' ? 'the driver app' : 'the staff clock'}${s.hold ? ` (${s.hold})` : ''}`),
    { missing, note: 'Being clocked in is not proof they forgot. I never close a shift.' }, 20);
}

async function doRemind(input, { now, by, send }) {
  const t = await remindTargets(input, { now });
  if (t.error) return t;
  if (!t.send.length) return { error: t.held.length ? `Nobody to text. ${t.held.join('; ')}.` : 'Nobody has been clocked in that long.' };
  const sent = [];
  const not = [...t.held];
  for (const s of t.send) {
    const r = await send({ to: s.contact, body: remindText(s, now), kind: 'nudge', nudge: 'shift_open', subject: `${s.kind}:${s.id}`, sentBy: `Manager (AI), asked by ${by}` });
    if (r?.ok) sent.push(s.name); else not.push(`${s.name}: ${r?.reason || 'did not send'}`);
  }
  if (!sent.length) return { error: `No text went. ${not.join('; ')}.` };
  return { ok: true, said: `reminded ${sent.join(', ')} to clock out`, ...(not.length ? { notTexted: not } : {}) };
}

// ── 35. A new driver's first day ────────────────────────────────────────────
export const FIRST_DAY = [
  'Sign in at dispatch.rssolutions.ca/driver with your mobile number and the six-digit code we text you. Add the app to your home screen when it offers.',
  'Start your shift. Say whether you are driving or riding. If driving, pick the van and enter the odometer.',
  'Before you leave the van, read the stop: time window, white glove or threshold, cash to collect, trade-in or haul-away.',
  'Tap On the way, then Arrived.',
  'Close the stop: signature, photos, the damage questions, and whether their old unit is on the van. Money you take is reported; the office confirms it.',
  'If you cannot complete a stop, pick the reason and tell dispatch straight away.',
  'If you buy fuel, add it in the app with a photo of the receipt.',
  'When you finish, end your shift (with the odometer if you drove).'
];
const SAFETY = 'Safety: two people and a dolly for fridges, ranges, washers and dryers. Never carry up stairs alone. Gas smell: stop, get out, call the utility.';

async function findDriver(who) {
  const term = clean(who, 80);
  if (!term) return { error: 'Which driver?' };
  const list = await driversList();
  const exact = list.filter((u) => fold(u.name) === fold(term));
  const hits = exact.length ? exact : list.filter((u) => fold(u.name).includes(fold(term)));
  if (!hits.length) return { error: `${term} is not set up as a driver yet. Add them with their mobile number first.` };
  return hits.length > 1 ? { error: `Which one: ${hits.map((u) => u.name).join(', ')}?` } : { driver: hits[0] };
}

async function firstDay({ today, input }) {
  const found = await findDriver(input.who);
  if (found.error) return found;
  const u = found.driver;
  const missing = [];
  const row = (await attempt(missing, 'the account', () => all('SELECT phone, to_jsonb(u)->>\'driver_last_seen\' AS seen, to_jsonb(u)->>\'hourly_rate\' AS rate FROM users u WHERE id = $1', [u.id]), []))[0] || {};
  const shifts = (await attempt(missing, 'their shifts', () => all(
    `SELECT count(*)::int AS k, count(*) FILTER (WHERE ended_at IS NULL)::int AS open FROM driver_shifts WHERE user_id = $1`, [u.id]), []))[0];
  const stops = (await attempt(missing, 'their stops', () => all(
    `SELECT count(*) FILTER (WHERE job_date = $2::date AND status <> 'cancelled')::int AS today, count(*) FILTER (WHERE status = 'done')::int AS done
       FROM jobs WHERE driver_id = $1 OR driver2_id = $1`, [u.id, today]), []))[0];
  const todo = [];
  if (!phoneKey(row.phone)) todo.push('No mobile number on file, so they cannot sign in.');
  if (phoneKey(row.phone) && !row.seen) todo.push('They have never opened the driver app.');
  if (!row.rate) todo.push('No hourly rate is set for them.');
  if (shifts && !shifts.k) todo.push('They have not started a shift yet.');
  if (stops && !stops.today) todo.push('No stop is on their day today. Assign one, or pair them as second on somebody\'s run.');
  return answer(todo.length ? `${u.name}: ${plural(todo.length, 'thing')} still to do.` : `${u.name} is set up: ${plural(stops?.today || 0, 'stop')} today, ${stops?.done || 0} done so far.`,
    todo, { steps: FIRST_DAY, safety: SAFETY, missing, note: 'Go through the steps one at a time. crew_action text_first_day texts them the list.' });
}

const firstDayText = (name) => `Hi ${first(name)}, your first day:\n${FIRST_DAY.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n${SAFETY}`;

async function doFirstDayText(input, { by, send }) {
  const found = await findDriver(input.who);
  if (found.error) return found;
  const u = found.driver;
  const contact = await staffContact({ name: u.name, emails: new Set([u.email]) });
  if (!contact) return { error: `${u.name} has no number on file.` };
  const r = await send({ to: contact, body: firstDayText(u.name), kind: 'manual', nudge: 'first_day', sentBy: `Manager (AI), asked by ${by}` });
  return r?.ok ? { ok: true, said: `texted ${u.name} the first-day steps` } : { error: `The text did not go (${r?.reason || 'send failed'}).` };
}

// ── 36. How we do things, from what is written ──────────────────────────────
const STOP = new Set(('a an and are as at be but by can could do does for from get gets got handle has have how i if in is it its me my of on or our '
  + 'procedure process rule policy should somebody someone staff that the their them then there they this to us we what when where which who why will with would you your happens go goes need needs').split(' '));
const SAME = { refrigerator: 'fridge', range: 'stove', refund: 'return', haulaway: 'haul', hauling: 'haul', delivering: 'delivery', deliver: 'delivery' };
const stem = (w) => {
  const s = SAME[w] || w;
  const t = s.length > 4 ? s.replace(/(ing|ies|es|ed|s)$/, '') : s;
  return SAME[t] || t;
};
const words = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)).map(stem);

function passages(source, text) {
  const out = [];
  let head = '';
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#{1,6}\s/.test(line) || (/^[A-Z0-9 ,&'/()-]{4,}:?$/.test(line))) { head = line.replace(/^#+\s*/, '').replace(/:$/, ''); continue; }
    const body = line.replace(/^([-*•>]|\d+[.)])\s+/, '');
    if (body.length > 8) out.push({ source, head, text: clip(body, 400) });
  }
  return out;
}

const BOOKS = [['global', 'company playbook'], ['delivery_dispatch', 'delivery playbook'], ['sales', 'sales playbook'], ['customer_service', 'customer service playbook'],
  ['technical_manager', 'technical playbook'], ['hr', 'HR playbook'], [TEAM_RULES_DEPT, 'rules you told the team']];

export async function writtenPassages(missing = []) {
  const out = [];
  for (const [dept, label] of BOOKS) {
    out.push(...passages(label, await attempt(missing, `the ${label}`, () => getPlaybook({ dept, fresh: true }), '')));
  }
  const posts = await attempt(missing, 'team board notices', () => all(
    `SELECT title, body, author_name, (created_at ${TZ})::date::text AS day FROM team_messages WHERE kind = 'post' AND deleted_at IS NULL ORDER BY id DESC LIMIT 200`), []);
  for (const p of posts) out.push(...passages(`team notice "${p.title || 'untitled'}" by ${p.author_name}, ${p.day}`, p.body).map((x) => ({ ...x, head: `${p.title || ''} ${x.head}`.trim() })));
  out.push(...passages('team rules built into the system', TEAM_CHARTER));
  out.push(...passages('returns policy', returnsPolicyBrief()).map((x) => ({ ...x, head: 'returns' })));
  out.push(...passages('what delivery includes', [DELIVERY_SCOPE.included, DELIVERY_SCOPE.extrasIntro, ...DELIVERY_SCOPE.extras].join('\n')).map((x) => ({ ...x, head: 'delivery' })));
  return out;
}

async function howTo({ input }) {
  const asked = [...new Set(words(input.question))];
  if (!asked.length) return { error: 'What do you want to know how to do?' };
  const missing = [];
  const need = asked.length === 1 ? 1 : Math.max(2, Math.ceil(asked.length * 0.6));
  const hits = (await writtenPassages(missing)).map((p) => {
    const inText = new Set(words(p.text));
    const inHead = new Set(words(p.head));
    const found = asked.filter((w) => inText.has(w) || inHead.has(w));
    // A heading alone is not an answer: the line itself must touch the question.
    return { p, score: asked.some((w) => inText.has(w)) ? found.length : 0 };
  }).filter((x) => x.score >= need).sort((a, b) => b.score - a.score);
  if (!hits.length) {
    return answer('There is no written procedure for that.', [], {
      rule: 'Say exactly that. Do not answer from your own knowledge or guess. Offer to write one down in the playbook once he tells you how it is done.', missing
    });
  }
  return answer('This is what is written.', hits.slice(0, 5).map((x) => `${x.p.source}: ${x.p.text}`), {
    rule: 'Say only what these lines say, and where it is written. If they do not answer the question, say there is no written procedure for it.', missing
  });
}

// ── 37. Each person's top three ─────────────────────────────────────────────
export async function topThree({ today = torontoToday(), missing = [] } = {}) {
  const people = await crew(missing);
  const tasks = await attempt(missing, 'tasks', () => openTasks({ today }), []);
  const promises = await attempt(missing, 'promises', () => openPromises({ today }), []);
  const follow = await attempt(missing, 'follow-ups', () => all(
    `SELECT title, lower(owner_email) AS email, ($1::date - due_on)::int AS late FROM customer_tasks WHERE done_at IS NULL AND due_on <= $1::date ORDER BY due_on, id`, [today]), []);
  const leads = await attempt(missing, 'leads', () => all(
    `SELECT COALESCE(NULLIF(company,''), contact_name) AS name, next_step, lower(owner_email) AS email, (first_touch_at IS NULL) AS fresh
       FROM leads WHERE stage NOT IN ('won','lost') AND owner_email IS NOT NULL AND (first_touch_at IS NULL OR next_step_at <= $1::date)
      ORDER BY (first_touch_at IS NULL) DESC, next_step_at NULLS LAST, id`, [today]), []);
  const stops = await attempt(missing, 'stops', () => stopsOn(today), []);
  const away = await attempt(missing, 'absences', () => absentNames(today), []);
  const late = (d) => (Number(d) > 0 ? ` (${plural(Number(d), 'day')} late)` : '');
  return people.filter((p) => !isAbsent(away, p)).map((p) => {
    const mine = (email) => p.emails.has(String(email || '').toLowerCase());
    const items = []; // [rank, words]
    const run = stops.filter((s) => p.driverIds.includes(s.driver_id) || p.driverIds.includes(s.driver2_id));
    if (run.length) items.push([0, `Run ${plural(run.length, 'stop')}, first ${stopName(run[0])}${run[0].ws ? ` from ${run[0].ws}` : ''}`]);
    for (const t of tasks) if (Number(t.days_late) >= 0 && (mine(t.owner_email) || fold(t.owner_name) === fold(p.name))) items.push([Number(t.days_late) > 0 ? 1 : 3, `${t.title}${late(t.days_late)}`]);
    for (const x of promises) if (x.days_late >= 0 && (mine(x.who_email) || fold(x.who) === fold(p.name))) items.push([x.days_late > 0 ? 2 : 4, `You promised: ${x.what}${late(x.days_late)}`]);
    for (const l of leads) if (mine(l.email)) items.push(l.fresh ? [3.5, `Call new lead ${l.name}`] : [6, `Lead ${l.name}${l.next_step ? `: ${l.next_step}` : ''}`]);
    for (const f of follow) if (mine(f.email)) items.push([5, `Follow up: ${f.title}${late(f.late)}`]);
    return { person: p, name: p.name, jobs: items.sort((a, b) => a[0] - b[0]).slice(0, 3).map((x) => clip(x[1], 140)), total: items.length };
  });
}
const topText = (r) => `Morning ${first(r.name)}. Your top ${r.jobs.length === 1 ? 'job' : r.jobs.length} today:\n${r.jobs.map((j, i) => `${i + 1}. ${j}`).join('\n')}`;

async function topThreeReport({ today, input }) {
  const missing = [];
  let list = await topThree({ today, missing });
  if (clean(input.who)) {
    list = list.filter((r) => fold(r.name).includes(fold(input.who)));
    if (!list.length) return { error: `I have nobody working today called ${clean(input.who, 60)}.` };
  }
  const withJobs = list.filter((r) => r.jobs.length);
  const none = list.filter((r) => !r.jobs.length).map((r) => r.name);
  return answer(withJobs.length ? `Top three for ${plural(withJobs.length, 'person', 'people')}.` : 'Nothing dated or booked is on record for today.',
    withJobs.map((r) => `${r.name}: ${r.jobs.join('; ')}`),
    { ...(none.length ? { nothingRecorded: none.join(', ') } : {}), missing, note: 'Only what is written down: stops, tasks, promises, follow-ups and leads. Somebody with nothing here may still have work.' }, 20);
}

const textedToday = async (key, today) => (await attempt(null, 'earlier texts', () => all(
  `SELECT 1 FROM staff_texts WHERE nudge = 'top_three' AND status = 'sent' AND to_phone = $1 AND (at ${TZ})::date = $2::date LIMIT 1`, [key, today]), [])).length > 0;

async function topTargets(input, { today }) {
  let list = (await topThree({ today })).filter((r) => r.jobs.length);
  if (clean(input.who)) {
    list = list.filter((r) => fold(r.name).includes(fold(input.who)));
    if (!list.length) return { error: `There is nothing recorded for ${clean(input.who, 60)} today.` };
  }
  const send = [];
  const held = [];
  for (const r of list) {
    const contact = await staffContact(r.person);
    if (!contact) held.push(`${r.name}: no number on file`);
    else if (await textedToday(contact.phoneKey, today)) held.push(`${r.name}: already sent today`);
    else send.push({ ...r, contact });
  }
  return { send, held };
}

async function doTopThree(input, { today, by, send }) {
  const t = await topTargets(input, { today });
  if (t.error) return t;
  if (!t.send.length) return { error: t.held.length ? `Nobody to text. ${t.held.join('; ')}.` : 'Nothing is recorded for anybody today.' };
  const sent = [];
  const not = [...t.held];
  for (const r of t.send) {
    const out = await send({ to: r.contact, body: topText(r), kind: 'plan', nudge: 'top_three', subject: `top:${today}`, sentBy: `Manager (AI), asked by ${by}` });
    if (out?.ok) sent.push(r.name); else not.push(`${r.name}: ${out?.reason || 'did not send'}`);
  }
  if (!sent.length) return { error: `No text went. ${not.join('; ')}.` };
  return { ok: true, said: `texted ${sent.join(', ')} their top jobs`, ...(not.length ? { notTexted: not } : {}) };
}

// ── 38. Hours against stops, before payroll ─────────────────────────────────
const REVIEW_HOURS = 14; // payroll-week holds a longer shift until somebody confirms it
const SLACK_MIN = 30;
const IDLE_HOURS = 4;

export async function hoursCheck({ week, today = torontoToday() } = {}) {
  const { hoursReport, weekRange } = await import('./hours');
  let range = weekRange(-1, today);
  if (isDay(week)) range = weekRange(0, week);
  const missing = [];
  const rep = await hoursReport(range);
  const stops = await attempt(missing, 'the stops', () => all(
    `SELECT j.job_number, j.job_date::text AS day, j.time_in, j.time_out, u.id AS uid, COALESCE(NULLIF(u.name,''), u.email) AS name, lower(u.email) AS email
       FROM jobs j JOIN users u ON u.id = j.driver_id OR u.id = j.driver2_id
      WHERE j.job_date BETWEEN $1::date AND $2::date AND j.status IN ('done','failed')`, [range.from, range.to]), []);
  const same = (s, x) => (s.email && s.email === x.email) || fold(s.person) === fold(x.name);
  const flags = [];
  const soft = [];

  const groups = new Map();
  for (const s of stops) {
    const k = `${s.uid}|${s.day}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  for (const list of groups.values()) {
    const { name, day } = list[0];
    const shifts = rep.shifts.filter((s) => s.day === day && same(s, list[0]));
    if (!shifts.length) { flags.push(`${name}, ${dayWords(day)}: ${plural(list.length, 'stop')} closed but no shift clocked.`); continue; }
    if (shifts.some((s) => !s.end)) continue; // named below as still open
    const from = Math.min(...shifts.map((s) => +new Date(s.start)));
    const to = Math.max(...shifts.map((s) => +new Date(s.end)));
    const ins = list.map((s) => s.time_in && +new Date(s.time_in)).filter(Boolean);
    const outs = list.map((s) => s.time_out && +new Date(s.time_out)).filter(Boolean);
    if (ins.length && Math.min(...ins) < from - SLACK_MIN * 60000) flags.push(`${name}, ${dayWords(day)}: arrived at a stop at ${torontoTime(new Date(Math.min(...ins)))}, before clocking in at ${torontoTime(new Date(from))}.`);
    if (outs.length && Math.max(...outs) > to + SLACK_MIN * 60000) flags.push(`${name}, ${dayWords(day)}: closed a stop at ${torontoTime(new Date(Math.max(...outs)))}, after clocking out at ${torontoTime(new Date(to))}. A late close-out looks the same.`);
    else if (outs.length === list.length && (to - Math.max(...outs)) > IDLE_HOURS * 3600_000) soft.push(`${name}, ${dayWords(day)}: clocked out ${((to - Math.max(...outs)) / 3600_000).toFixed(1)} hours after the last stop.`);
  }
  for (const s of rep.shifts) {
    const when = `${s.person}, ${dayWords(s.day)}`;
    if (s.status === 'open') { if (s.day < today) flags.push(`${when}: never clocked out.`); continue; }
    if (s.status === 'too_long' || s.hours > REVIEW_HOURS) flags.push(`${when}: shift of ${Number(s.hours).toFixed(1)} hours${s.edited ? ', already looked at by the office' : ', check it'}.`);
    if (s.status === 'no_rate') flags.push(`${when}: no hourly rate, so it comes to nothing.`);
    if (s.source === 'driver' && !stops.some((x) => x.day === s.day && same(s, x))) soft.push(`${when}: on the driver app for ${Number(s.hours).toFixed(1)} hours with no stop closed.`);
  }
  for (const w of rep.warnings) if (/SAME time/.test(w)) flags.push(w);
  return { ...range, flags, soft, missing, shifts: rep.shifts.length, stops: stops.length, unfinished: range.to >= today };
}

async function hoursCheckReport({ today, input }) {
  const h = await hoursCheck({ week: input.week, today });
  return answer(
    h.flags.length ? `${plural(h.flags.length, 'thing')} to fix before paying ${dayWords(h.from)} to ${dayWords(h.to)}.`
      : h.missing.length ? 'I could not check all of it.' : h.shifts ? `Nothing stands out in ${plural(h.shifts, 'shift')} against ${plural(h.stops, 'stop')}.` : `No shifts are on record for ${dayWords(h.from)} to ${dayWords(h.to)}.`,
    h.flags,
    {
      ...(h.soft.length ? { worthALook: h.soft.slice(0, 10) } : {}), missing: h.missing,
      note: `${h.unfinished ? 'That week is not over. ' : ''}Nothing was changed. Fix shifts on the Payroll page. Being on the clock with no stop can be warehouse work.`
    }, 15);
}

// ── 39. Where did that number come from? ────────────────────────────────────
const contentText = (c) => (Array.isArray(c) ? c.filter((p) => p.type === 'text').map((p) => p.text).join(' ') : String(c || '')).trim();

// The saved log, cut into turns: what he said, what was looked up, what was said.
export function turnsOf(log = []) {
  const turns = [];
  const byId = new Map();
  let t = null;
  for (const m of log) {
    if (m.role === 'user' && typeof m.content === 'string') { t = { asked: m.content.replace(/\n\([\s\S]*\)\s*$/, ''), tools: [], said: [] }; turns.push(t); continue; }
    if (!t) { t = { asked: '', tools: [], said: [] }; turns.push(t); }
    if (m.role === 'assistant') {
      const said = contentText(m.content);
      if (said && t.said[t.said.length - 1] !== said) t.said.push(said);
      for (const c of Array.isArray(m.content) ? m.content : []) {
        if (c.type !== 'tool_use') continue;
        const row = { name: c.name, input: c.input || {}, result: null };
        byId.set(c.id, row); t.tools.push(row);
      }
    } else if (Array.isArray(m.content)) {
      for (const c of m.content) if (c.type === 'tool_result' && byId.has(c.tool_use_id)) byId.get(c.tool_use_id).result = String(c.content || '');
    }
  }
  return turns;
}

const parsed = (s) => { try { return JSON.parse(s); } catch { return s; } };
const brief = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map(brief).join('; ')
  : v && typeof v === 'object' ? Object.entries(v).filter(([, x]) => x !== null && x !== '' && typeof x !== 'object').map(([k, x]) => `${k} ${x}`).join(', ') : String(v));
const numbersIn = (s) => (String(s).match(/\d[\d,]*(\.\d+)?/g) || []).map((x) => Number(x.replace(/,/g, '')));

// The smallest record holding the figure.
function holding(node, matches) {
  if (node && typeof node === 'object') {
    for (const child of Object.values(node)) {
      if (child && typeof child === 'object') { const hit = holding(child, matches); if (hit) return hit; }
    }
    for (const child of Object.values(node)) {
      if (child !== null && typeof child !== 'object' && numbersIn(child).some(matches)) return Array.isArray(node) ? String(child) : brief(node);
    }
    return null;
  }
  return numbersIn(node).some(matches) ? String(node) : null;
}

function matcher(f) {
  const slack = f.about || f.step >= 100 ? Math.max(0.5, (f.step || 1) / 2) : 0.5;
  return (n) => Math.abs(n - f.value) <= slack;
}

async function sources({ input, ctx }) {
  const call = (await all('SELECT id, log, issues, caller FROM manager_calls WHERE id = $1', [Number(ctx.callId) || 0]))[0];
  if (!call) return { error: 'I do not have this call on record.' };
  const isAsking = (t) => t.tools.length && t.tools.every((x) => x.name === 'crew_help' && x.input.report === 'sources');
  const answered = (log) => turnsOf(log || []).filter((t) => t.said.length && !isAsking(t));
  let log = call.log || [];
  let issues = call.issues;
  let earlier = false;
  if (!answered(log).length) {
    const prev = (await all(`SELECT log, issues FROM manager_calls WHERE id < $1 AND turns > 0 AND COALESCE(caller,'Owner') = $2 AND trigger <> 'rehearsal'
        AND started_at > now() - interval '2 days' ORDER BY id DESC LIMIT 1`, [call.id, call.caller || 'Owner']))[0];
    if (prev) { log = prev.log || []; issues = prev.issues; earlier = true; }
  }
  const turns = answered(log);
  const last = turns[turns.length - 1];
  if (!last) return answer('I have no earlier answer to trace.', []);
  const lookups = turnsOf(log).flatMap((t) => t.tools).filter((x) => x.result && !(x.name === 'crew_help' && x.input.report === 'sources')).reverse();
  const places = [
    ...lookups.map((x) => ({ from: `the ${x.name.replace(/_/g, ' ')} lookup`, data: parsed(x.result) })),
    { from: 'the list of problems loaded at the start of the call', data: issues?.list || [] }
  ];
  const said = last.said.join(' ');
  let figures = claimedFigures(said);
  if (clean(input.figure)) {
    const asked = claimedFigures(input.figure);
    figures = asked.length ? asked : numbersIn(input.figure).map((value) => ({ raw: clean(input.figure, 40), value, step: 1 }));
    if (!figures.length) return { error: 'Which number?' };
  }
  const rows = [];
  const unmatched = [];
  for (const f of figures.slice(0, 6)) {
    const test = matcher(f);
    let found = null;
    for (const p of places) { const hit = holding(p.data, test); if (hit) { found = `${f.raw}: from ${p.from}: ${clip(hit, 220)}`; break; } }
    if (found) rows.push(found); else unmatched.push(f.raw);
  }
  const used = last.tools.map((x) => {
    const args = brief(x.input);
    return `${x.name.replace(/_/g, ' ')}${args ? ` (${args})` : ''}: ${clip(brief(parsed(x.result ?? 'no result kept')) || String(x.result), 220)}`;
  });
  return answer(
    rows.length ? 'Here is where it came from.' : used.length ? 'These are the lookups behind that answer.' : 'I made no lookup for that answer, and I cannot show a record for it.',
    rows.length ? rows : used,
    {
      ...(earlier ? { from: 'your previous call' } : {}), answerBeingTraced: clip(said, 300), ...(rows.length && used.length ? { lookups: used } : {}),
      ...(unmatched.length ? { noRecordFor: unmatched, warn: 'Say plainly you cannot show a record for these; they may be your own arithmetic or wrong.' } : {}),
      note: 'Only the last few turns are kept. A matching number shows the source of the number, not that it was attached to the right thing.'
    }, 8);
}

// ── 40. A numbered list to his own phone ────────────────────────────────────
// A text from a number in MANAGER_CALLERS to the operations number goes to the
// Manager (app/api/sms/inbound). The list is also written into that text thread,
// so "2" arrives with the list in front of it.
const MAX_ITEMS = 12;
const LISTS_PER_CALL = 3;
const listItems = (input) => (Array.isArray(input.items) ? input.items : []).map((s) => clean(s, 160).replace(/^\d+[.)]\s*/, '')).filter(Boolean).slice(0, MAX_ITEMS);

async function ownNumber(callId) {
  const call = (await all('SELECT id, to_number, caller, issues FROM manager_calls WHERE id = $1', [Number(callId) || 0]))[0];
  const tail = String(call?.to_number || '').replace(/\D/g, '').slice(-10);
  if (!call || tail.length !== 10) return null;
  const who = callerFor(tail);
  return who ? { call, tail, to: `+1${tail}`, name: who.name } : null;
}

async function seedTextThread(own, body) {
  const entry = JSON.stringify([{ role: 'user', content: '(they said nothing)' }, { role: 'assistant', content: body }]);
  const updated = await query(
    `UPDATE manager_calls SET log = log || $2::jsonb, ended_at = now(), pending = NULL
      WHERE id = (SELECT id FROM manager_calls WHERE trigger = 'text' AND caller = $1
                    AND COALESCE(ended_at, started_at) > now() - interval '6 hours' ORDER BY id DESC LIMIT 1)
      RETURNING id`, [own.name, entry]);
  if (updated.rows.length) return;
  await query(
    `INSERT INTO manager_calls (to_number, trigger, status, issues, caller, log, answered_at, ended_at)
     VALUES ($1, 'text', 'answered', $2::jsonb, $3, $4::jsonb, now(), now())`,
    [own.to, JSON.stringify({ list: own.call.issues?.list || [], hidden: 0 }), own.name, entry]);
}

async function doTextList(input, { callId, send }) {
  const items = listItems(input);
  if (!items.length) return { error: 'What goes on the list?' };
  await (await import('./manager-call')).ensureManagerSchema();
  const own = await ownNumber(callId);
  if (!own) return { error: 'I do not have your recorded number on this line, so I have sent nothing.' };
  await ensureThirdTeamSchema();
  const sentAlready = (await all('SELECT count(*)::int AS k FROM manager_text_lists WHERE call_id = $1', [own.call.id]))[0].k;
  if (sentAlready >= LISTS_PER_CALL) return { error: 'I have sent enough lists on this call.' };
  const log = (await all('SELECT log, issues FROM manager_calls WHERE id = $1', [own.call.id]))[0];
  const doubt = unverifiedFigures(items.join('\n'), [JSON.stringify(log.log || []), JSON.stringify(log.issues || {})]).length > 0;
  const body = `${items.map((s, i) => `${i + 1}. ${s}`).join('\n')}\nReply with a number.${doubt ? '\n(I could not match every figure here to the records.)' : ''}`;
  const r = await send({ to: own.to, body: clip(body, 1500) });
  if (!r?.ok) return { error: `The text did not go (${r?.reason || r?.error || 'send failed'}).` };
  await query('INSERT INTO manager_text_lists (caller, call_id, items) VALUES ($1,$2,$3::jsonb)', [own.name, own.call.id, JSON.stringify(items)]);
  await seedTextThread(own, `I texted you this list:\n${body}`).catch((e) => console.error('text thread seed failed', e?.message || e));
  return { ok: true, said: `texted you ${plural(items.length, 'item')}; reply with a number` };
}

async function textedList({ input, ctx }) {
  await ensureThirdTeamSchema();
  const row = (await all(`SELECT items FROM manager_text_lists WHERE caller = $1 AND created_at > now() - interval '3 days' ORDER BY id DESC LIMIT 1`, [ctx.caller || 'Owner']))[0];
  if (!row) return answer('I have not texted you a list in the last three days.', []);
  const items = row.items || [];
  const k = Math.trunc(Number(input.number) || 0);
  if (!k) return answer(`The last list had ${plural(items.length, 'item')}.`, items.map((s, i) => `${i + 1}. ${s}`), {}, MAX_ITEMS);
  if (!items[k - 1]) return { error: `The list only had ${items.length}.` };
  return answer(`Number ${k}: ${items[k - 1]}`, [], { rule: 'That says which item he means, not what to do with it. Look it up, and ask before changing anything.' });
}

// ── The two tools ───────────────────────────────────────────────────────────
const REPORTS = {
  reshuffle: ({ today, input }) => proposeReshuffle({ who: input.who, day: input.day, today }),
  still_clocked_in: stillClockedIn, first_day: firstDay, how_to: howTo, top_three: topThreeReport,
  hours_check: hoursCheckReport, sources, texted_list: textedList
};
const ACTIONS = {
  reshuffle: doReshuffle, remind_clocked_in: doRemind, text_first_day: doFirstDayText, send_top_three: doTopThree, text_my_list: doTextList
};

const str = (description) => ({ type: 'string', description });
const pick = (values, description) => ({ type: 'string', enum: values, description });

export const TOOLS_TV = [
  {
    name: 'crew_help',
    description: 'Read only. reshuffle (sick call: proposed new crew); still_clocked_in; first_day (new driver); how_to (only what is written); top_three; hours_check (before payroll); sources (where a number came from); texted_list (a bare number replying to a list).',
    input_schema: {
      type: 'object',
      properties: {
        report: pick(Object.keys(REPORTS), 'Which one.'),
        who: str('reshuffle, first_day, top_three: staff name.'),
        day: str('reshuffle: YYYY-MM-DD, default today.'),
        question: str('how_to: his question.'),
        week: str('hours_check: any day in the week, default last week.'),
        figure: str('sources: the number he asked about.'),
        number: { type: 'number', description: 'texted_list: the number he replied.' }
      },
      required: ['report']
    }
  },
  {
    name: 'crew_action',
    description: 'After his yes. reshuffle (record sick and change those stops); remind_clocked_in, text_first_day, send_top_three (text STAFF); text_my_list (numbered list to HIS phone). Never a customer.',
    input_schema: {
      type: 'object',
      properties: {
        action: pick(Object.keys(ACTIONS), 'What to do.'),
        who: str('Staff name. reshuffle: who is off.'),
        day: str('reshuffle: the day, default today.'),
        moves: {
          type: 'array', description: 'reshuffle: one per stop, from crew_help.',
          items: { type: 'object', properties: { stop: str('Job number.'), driver: str('Who takes the seat, or "none".'), day: str('Only to move the stop to another day.') }, required: ['stop'] }
        },
        hours: { type: 'number', description: 'remind_clocked_in: on the clock at least this long, default 8.' },
        items: { type: 'array', items: { type: 'string' }, description: 'text_my_list: only things you read to him.' }
      },
      required: ['action']
    }
  }
];
export const NAMES_TV = new Set(TOOLS_TV.map((t) => t.name));
export const GATED_TV = new Set(['crew_action']);

// Asked before the read-back, so a bad name is raised before he is asked for a yes.
export async function precheckTV(name, input = {}, { now = new Date() } = {}) {
  if (name !== 'crew_action' || !hasDb()) return null;
  const today = torontoToday(now);
  try {
    let r = null;
    if (input.action === 'reshuffle') r = await resolveMoves(input, today);
    else if (input.action === 'remind_clocked_in') r = await remindTargets(input, { now });
    else if (input.action === 'send_top_three') r = await topTargets(input, { today });
    else if (input.action === 'text_first_day') r = await findDriver(input.who);
    else if (input.action === 'text_my_list' && !listItems(input).length) r = { error: 'What goes on the list?' };
    if (r?.error) return { error: r.error };
    if (r?.send && !r.send.length) return { error: r.held.length ? `Nobody to text. ${r.held.join('; ')}.` : 'There is nobody to text.' };
  } catch (e) { console.error('crew precheck failed', e?.message || e); }
  return null;
}

export async function readBackTV(name, input = {}, { now = new Date() } = {}) {
  if (name !== 'crew_action') return name;
  const today = torontoToday(now);
  const who = clean(input.who, 80);
  try {
    switch (input.action) {
      case 'reshuffle': {
        const r = await resolveMoves(input, today);
        return r.error ? `change nothing, because: ${r.error}` : reshuffleWords(r);
      }
      case 'remind_clocked_in': {
        const t = await remindTargets(input, { now });
        if (t.error || !t.send.length) return 'remind nobody: there is nobody to text';
        return `text ${t.send.map((s) => `${s.name} (${s.hours.toFixed(1)} hours)`).join(', ')} to clock out`;
      }
      case 'send_top_three': {
        const t = await topTargets(input, { today });
        if (t.error || !t.send.length) return 'text nobody: there is nothing to send';
        return `text these people their top jobs for today: ${t.send.map((r) => `${r.name} (${r.jobs.join('; ')})`).join('. ')}`;
      }
      case 'text_first_day': return `text ${who || 'the new driver'} the first-day steps`;
      case 'text_my_list': return `text your own phone this numbered list: ${listItems(input).map((s, i) => `${i + 1}, ${s}`).join('; ')}`;
      default: return 'do something for the crew';
    }
  } catch (e) {
    console.error('crew read-back failed', e?.message || e);
    return `${String(input.action || 'do that').replace(/_/g, ' ')}${who ? ` for ${who}` : ''}`;
  }
}

export async function runToolTV(name, input = {}, ctx = {}, said = async () => {}) {
  if (!NAMES_TV.has(name)) return { error: 'Unknown tool.' };
  if (String(ctx.caller || '').startsWith('staff:')) return { error: 'That is only for the owner\'s line.' };
  if (!hasDb()) return { error: 'I cannot reach the records right now.' };
  const now = ctx.now || new Date();
  const today = torontoToday(now);
  try {
    if (name === 'crew_help') {
      const report = Object.hasOwn(REPORTS, input.report) ? REPORTS[input.report] : null;
      return report ? await report({ today, now, input, ctx }) : { error: 'Which one do you want?' };
    }
    const act = Object.hasOwn(ACTIONS, input.action) ? ACTIONS[input.action] : null;
    if (!act) return { error: 'What should I do?' };
    if (ctx.dry) return { ok: true, said: `practice only, nothing sent or saved: would ${await readBackTV(name, input, { now })}` };
    const send = input.action === 'text_my_list' ? (ctx.send || sendSms) : (ctx.sendStaff || sendStaffText);
    const r = await act(input, { today, now, by: ctx.caller || 'Owner', callId: ctx.callId, send });
    if (r.ok) await said(ctx.callId, ctx.dept, input.action, r.said, {});
    return r;
  } catch (e) {
    console.error(`${name} failed`, e?.message || e);
    return { error: 'I could not work that out from the records.' };
  }
}

// ── Automatic jobs. All OFF until switched on. Plans only read. ─────────────
export const JOBS_TV = {
  clock_reminder: { label: 'Early evening: text staff still clocked in after nine hours', audience: 'staff', defaultOn: false, hours: [18, 20], cap: 15 },
  morning_top_three: { label: 'Morning: text each person their top three jobs', audience: 'staff', defaultOn: false, hours: [7, 10], cap: 20 },
  payroll_hours_check: { label: 'Monday: hours against stops before payroll', audience: 'office', defaultOn: false, hours: [8, 12], cap: 1, weekday: 'Mon' }
};

async function clockPlan({ now = new Date() } = {}) {
  const list = (await openClocks({ now })).filter((s) => s.hours >= AUTO_AFTER_HOURS && !s.hold);
  return list.filter((s, i) => list.findIndex((x) => x.contact.phoneKey === s.contact.phoneKey) === i).map((s) => ({
    ref: `${s.kind}:${s.id}`, channel: 'sms', to: s.contact.phoneKey, label: `${s.name}: still clocked in`, body: remindText(s, now),
    staff: s.contact, nudge: 'shift_open'
  }));
}

async function topPlan({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const t = await topTargets({}, { today });
  return (t.send || []).map((r) => ({
    ref: `${today}:${r.contact.phoneKey}`, channel: 'sms', to: r.contact.phoneKey, label: `${r.name}: top jobs`, body: topText(r),
    staff: r.contact, nudge: 'top_three'
  }));
}

async function payrollPlan({ now = new Date() } = {}) {
  const h = await hoursCheck({ today: torontoToday(now) });
  if (!h.flags.length) return [];
  const title = `${plural(h.flags.length, 'thing')} to fix before payroll`;
  const lines = [...h.flags, ...h.soft];
  return [{
    ref: h.from, channel: 'email', to: SERVICE_EMAIL, subject: title, label: title, body: lines.join('\n'),
    html: `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul><p><a href="${SITE_URL}/admin/payroll">Open Payroll</a></p>`
  }];
}

export const PLANS_TV = { clock_reminder: clockPlan, morning_top_three: topPlan, payroll_hours_check: payrollPlan };

// manager-auto sends without logging to staff_texts; this puts it on the record,
// which is also what stops a second reminder from anywhere else.
const logSent = (item) => query(
  `INSERT INTO staff_texts (kind, nudge, subject, sent_by, to_name, to_email, to_phone, body, status)
   VALUES ('plan',$1,$2,'Manager (AI)',$3,$4,$5,$6,'sent')`,
  [item.nudge, item.ref, item.staff.name, item.staff.email || null, item.staff.phoneKey, clip(item.body, 1500)]);
export const AFTER_TV = { clock_reminder: logSent, morning_top_three: logSent };
