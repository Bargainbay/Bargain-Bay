// The Manager standing in for the day while he is away: open it, run it, cover the
// gaps, chase what stalls, close it, and handle a broken truck, an injury or an
// outage.
//
// TWO tools. `standin_day` only reads. `standin_do` changes things and runs after
// a yes. The scheduled jobs are OFF by default and do nothing unless vacation
// mode is on; the two that MOVE stops also need the `move_work` permission.
//
// Nothing here messages a customer, moves money, or touches anyone's pay or
// shift. Texts go to staff only (lib/staff-texts). A rental, tow or insurer is
// only ever one HE gave me; none is guessed.
//
// Already existed and is reused, not rebuilt: plan_day (ops_insight), the sick
// call reshuffle (crew_help / crew_action), late_rescue, assign_task and
// close_task, finish_stop and close_stale_stops, confirm_door_money.
//
// Do NOT import manager-auto* or manager-tools* here: they merge these in.
import { cardPaymentsOn } from './clover';
import { query, hasDb } from './db';
import { torontoToday, money, round2, dispatchDesk, SERVICE_EMAIL } from './constants';
import { SITE_URL } from './site';
import { ensureJobSchema, assignJob } from './jobs';
import { ensureShiftSchema } from './shifts';
import { activeMandate, allowedTo } from './manager-mandate';
import { openTasks, assignTask, taskText, ensureTaskSchema } from './manager-chase';
import { findStaff, staffByEmail, sendStaffText } from './staff-texts';
import { ensureTeamSchema } from './manager-next-team';
import { proposeReshuffle } from './manager-third-team';
import { runToolOPSQ } from './manager-brain-ops';
import { getExecConfig } from './exec';
import { logAction } from './manager-actions';
import { sendEmail } from './email';

const TOPICS = ['open_day', 'runs', 'cover', 'stalled', 'close_day', 'breakdown', 'incident', 'outage', 'reach'];
const ACTIONS = ['assign_runs', 'move_run', 'reassign_task', 'chase_task', 'tell_second', 'close_day', 'report_breakdown', 'log_incident', 'add_note', 'log_outage', 'outage_over', 'set_contact'];
const ROLES = ['rental', 'tow', 'mechanic', 'insurer', 'hosting', 'payments', 'phones'];
const SYSTEMS = ['website', 'payments', 'phones'];
const BY = 'Manager (AI)';
const MAX_ROWS = 8;
const TZ = `AT TIME ZONE 'America/Toronto'`;
const OPEN = `j.status NOT IN ('done','failed','cancelled')`;
const STARTED = ['on_the_way', 'arrived'];

const str = (description) => ({ type: 'string', description });
const numb = (description) => ({ type: 'number', description });
const pick = (values, description) => ({ type: 'string', enum: values, description });

export const TOOLS_VD = [
  {
    name: 'standin_day',
    description: 'Read only, for standing in while he is away. open_day (who is in, what is due, gaps and cover); runs (today\'s runs and how they are going); cover (who is late or off and holding stops); stalled (tasks and stops that need a push); close_day (cash, open stops, loose ends); breakdown (a truck is down); incident (injury or accident steps); outage (website, payments or phones); reach (who to go to if he cannot be reached). For a full re-routed plan use ops_insight; for a sick call use crew_help reshuffle.',
    input_schema: {
      type: 'object',
      properties: {
        topic: pick(TOPICS, 'Which one.'),
        date: str('YYYY-MM-DD. runs only; default today.'),
        driver: str('breakdown: whose truck.'),
        kind: pick(['injury', 'accident'], 'incident.'),
        system: pick(SYSTEMS, 'outage.')
      },
      required: ['topic']
    }
  },
  {
    name: 'standin_do',
    description: 'Read back first, runs after a yes. assign_runs (give today\'s unassigned stops to who is in); move_run (a late driver or broken truck: move their unstarted stops to another driver or day); reassign_task; chase_task (text its owner now); tell_second (text the named second person); close_day (record cash counted, give loose ends an owner); report_breakdown; log_incident; add_note (to an incident, breakdown or outage); log_outage; outage_over; set_contact (HIS line only: who to ring for rental, tow and so on). Never contacts a customer.',
    input_schema: {
      type: 'object',
      properties: {
        action: pick(ACTIONS, 'What to do.'),
        date: str('YYYY-MM-DD. assign_runs, move_run. Default today.'),
        crews: { type: 'array', items: { type: 'string' }, description: 'assign_runs: only if he names who is working.' },
        driver: str('move_run, report_breakdown: whose stops or truck.'),
        to: str('move_run: the driver who takes them.'),
        to_day: str('move_run: or the day they move to, YYYY-MM-DD.'),
        id: numb('Task number (reassign_task, chase_task) or record number (add_note).'),
        who: str('reassign_task, close_day: staff name. log_incident: who was hurt or involved.'),
        message: str('tell_second.'),
        what: str('What happened, in their words.'),
        where: str('Where it happened.'),
        kind: pick(['injury', 'accident'], 'log_incident.'),
        system: pick(SYSTEMS, 'log_outage, outage_over.'),
        cash_counted: numb('close_day: cash actually in hand, if somebody counted it.'),
        role: pick(ROLES, 'set_contact.'),
        name: str('set_contact: company or person.'),
        detail: str('set_contact: how to reach them, as he says it.')
      },
      required: ['action']
    }
  }
];
export const NAMES_VD = new Set(TOOLS_VD.map((t) => t.name));
export const GATED_VD = new Set(['standin_do']);

export const JOBS_VD = {
  vd_open_day: { label: 'While he is away: the morning opening (who is in, what is due, gaps)', audience: 'office', defaultOn: true, hours: [8, 11], cap: 2 },
  vd_assign_runs: { label: 'While he is away: give unassigned stops to the drivers who are in', audience: 'office', defaultOn: true, hours: [8, 13], cap: 1 },
  vd_cover: { label: 'While he is away: move the stops of anyone recorded off', audience: 'office', defaultOn: true, hours: [7, 16], cap: 1 },
  vd_stalled: { label: 'While he is away: escalate tasks and stops that stalled', audience: 'office', defaultOn: true, hours: [13, 18], cap: 2 },
  vd_close_day: { label: 'While he is away: the evening close and loose ends', audience: 'office', defaultOn: true, hours: [19, 22], cap: 1 }
};

// ── Small helpers ───────────────────────────────────────────────────────────
class Plain extends Error {}
const text = (v, max = 300) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const fold = (v) => text(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const words = (v) => text(v).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`));
const addDays = (iso, k) => new Date(Date.parse(`${iso}T12:00:00Z`) + k * 86400_000).toISOString().slice(0, 10);
const nowOf = (ctx) => ctx.now || new Date();
const clockNow = (now) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
const all = async (sql, params) => (await query(sql, params)).rows;
const answer = (headline, rows = [], extra = {}) => ({
  headline, rows: rows.slice(0, MAX_ROWS), ...(rows.length > MAX_ROWS ? { more: rows.length - MAX_ROWS } : {}), ...extra
});
const stopName = (s) => [s.job_number, s.customer_name, s.city].filter(Boolean).join(' ');

export async function ensureVacDaySchema() {
  if (!hasDb()) return;
  await query(`
    CREATE TABLE IF NOT EXISTS manager_vd_events (
      id serial PRIMARY KEY, kind text NOT NULL, day date NOT NULL, who text, what text NOT NULL, place text,
      recorded_by text, opened_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz);
    CREATE TABLE IF NOT EXISTS manager_vd_notes (
      id serial PRIMARY KEY, event_id integer NOT NULL REFERENCES manager_vd_events(id), note text NOT NULL,
      by_name text, at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_vd_contacts (
      role text PRIMARY KEY, name text NOT NULL, detail text, set_by text, set_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_vd_closes (
      day date PRIMARY KEY, cash_counted numeric(10,2), cash_reported numeric(10,2) NOT NULL DEFAULT 0,
      loose jsonb NOT NULL DEFAULT '[]'::jsonb, owner_name text, note text, recorded_by text, at timestamptz NOT NULL DEFAULT now());
  `);
}
async function ensureAll() {
  await ensureJobSchema();
  await ensureShiftSchema();
  await ensureTeamSchema();
  await ensureTaskSchema();
  await ensureVacDaySchema();
}

// ── The facts of a day ──────────────────────────────────────────────────────
const drivers = () => all(`SELECT id, COALESCE(NULLIF(name, ''), email) AS name, lower(email) AS email FROM users WHERE is_driver = true ORDER BY 2`);

// A name is matched as whole words, never guessed.
function oneDriver(list, said) {
  const w = words(said);
  if (!w.length) throw new Plain('Which driver?');
  let hit = list.filter((d) => words(d.name).join(' ') === w.join(' '));
  if (!hit.length) hit = list.filter((d) => { const have = new Set(words(d.name)); return w.every((x) => have.has(x)); });
  if (!hit.length) throw new Plain(`I have no driver called ${text(said, 60)}.`);
  if (hit.length > 1) throw new Plain(`More than one driver matches: ${hit.map((d) => d.name).join(', ')}. Which one?`);
  return hit[0];
}

const stopsOn = (day) => all(
  `SELECT j.id, j.job_number, j.type, j.status, j.customer_name, j.city, j.driver_id, j.driver2_id,
          to_char(j.window_start, 'HH24:MI') AS ws, to_char(j.window_end, 'HH24:MI') AS we
     FROM jobs j WHERE j.job_date = $1::date AND j.status <> 'cancelled'
    ORDER BY j.seq NULLS LAST, j.window_start NULLS LAST, j.id`, [day]);
const isOpen = (s) => !['done', 'failed', 'cancelled'].includes(s.status);

// A shift left open since yesterday is not somebody at work now.
async function onShift(now) {
  const since = new Date(now.getTime() - 14 * 3600_000).toISOString();
  const d = await all(
    `SELECT u.id, COALESCE(NULLIF(u.name, ''), u.email) AS name, lower(u.email) AS email, s.driving
       FROM driver_shifts s JOIN users u ON u.id = s.user_id WHERE s.ended_at IS NULL AND s.started_at > $1 ORDER BY 2`, [since]);
  const s = await all(
    `SELECT COALESCE(NULLIF(e.name, ''), e.email) AS name, lower(e.email) AS email
       FROM staff_shifts s JOIN employees e ON e.id = s.employee_id WHERE s.ended_at IS NULL AND s.started_at > $1 ORDER BY 1`, [since]);
  return { drivers: d, staff: s };
}

const absentOn = (day) => all('SELECT who, lower(who_email) AS email FROM manager_absences WHERE day = $1::date ORDER BY who', [day]);
const isAbsent = (list, p) => list.some((a) => fold(a.who) === fold(p.name) || (a.email && a.email === p.email));

async function dayFacts(now) {
  const today = torontoToday(now);
  const [stops, list, shift, absent] = await Promise.all([stopsOn(today), drivers(), onShift(now), absentOn(today)]);
  const open = stops.filter(isOpen);
  const time = clockNow(now);
  const inIds = new Set(shift.drivers.map((d) => d.id));
  const holding = list.map((d) => ({ ...d, stops: open.filter((s) => s.driver_id === d.id || s.driver2_id === d.id) })).filter((d) => d.stops.length);
  const off = holding.filter((d) => isAbsent(absent, d));
  const notIn = holding.filter((d) => !inIds.has(d.id) && !isAbsent(absent, d));
  // Late means their first promised time has come (or it is past ten with no promise).
  const late = notIn.filter((d) => {
    if (d.stops.some((s) => STARTED.includes(s.status))) return false;
    const first = d.stops.map((s) => s.ws).filter(Boolean).sort()[0] || '10:00';
    return time >= first;
  });
  return {
    today, time, stops, open, list, shift, absent, off, notIn, late,
    unassigned: open.filter((s) => !s.driver_id),
    overdue: open.filter((s) => s.we && s.we < time)
  };
}

const doorCash = async (day) => round2(Number((await all(
  `SELECT COALESCE(sum(amount), 0)::float AS s FROM job_collections
    WHERE lower(method) = 'cash' AND status <> 'rejected' AND (collected_at ${TZ})::date = $1::date`, [day]))[0].s));
const unconfirmed = () => all(
  `SELECT c.amount::float AS amount, c.method, c.by_name, j.job_number FROM job_collections c JOIN jobs j ON j.id = c.job_id
    WHERE c.status = 'pending' ORDER BY c.collected_at, c.id`);
const followUpsDue = async (day) => Number((await all(
  'SELECT count(*)::int AS n FROM customer_tasks WHERE done_at IS NULL AND due_on <= $1::date', [day]))[0].n);
const staleBefore = (day) => all(
  `SELECT j.job_number, j.customer_name, j.city, to_char(j.job_date, 'YYYY-MM-DD') AS day FROM jobs j
    WHERE j.job_date < $1::date AND ${OPEN} ORDER BY j.job_date, j.id LIMIT 100`, [day]);
const openEvents = () => all(`SELECT id, kind, who, what FROM manager_vd_events WHERE closed_at IS NULL AND kind IN ('breakdown','outage') ORDER BY id`);

// ── 37. The second person ───────────────────────────────────────────────────
async function secondPerson(now) {
  const m = await activeMandate(now);
  const name = text(m?.second_name, 80);
  if (!m) return { mandate: null, name: null, why: 'Vacation mode is not on, so no second person is named.' };
  if (!name) return { mandate: m, name: null, why: 'You named nobody as second.' };
  const { matches } = await findStaff(name);
  const hit = matches.length === 1 ? matches[0] : matches.find((p) => fold(p.name) === fold(name)) || null;
  if (!hit) return { mandate: m, name, staff: null, why: matches.length > 1 ? `More than one staff member matches ${name}.` : `${name} is not in the staff records, so I cannot text them.` };
  if (!hit.phoneKey) return { mandate: m, name: hit.name, staff: null, why: `${hit.name} has no phone number on file.` };
  return { mandate: m, name: hit.name, staff: hit };
}
const secondLine = (s) => (s.staff ? `If you cannot reach him, go to ${s.name}. I can text them.` : s.name ? `Second person is ${s.name}. ${s.why}` : s.why);

async function reach(input, ctx) {
  const s = await secondPerson(nowOf(ctx));
  const covers = Object.entries(s.mandate?.covers || {}).map(([area, who]) => `${who} looks after ${area}`);
  return answer(secondLine(s), covers, {
    ...(s.mandate?.interrupt ? { interruptHimFor: s.mandate.interrupt } : {}),
    ...(!s.name ? { fix: 'He names one on his own line with vacation_set (second).' } : {}),
    note: 'Being second gives nobody new access. In danger, call 911 first.'
  });
}

// ── 1. Open the day ─────────────────────────────────────────────────────────
async function openDay(input, ctx) {
  const now = nowOf(ctx);
  const f = await dayFacts(now);
  const tasks = (await openTasks({ today: f.today })).filter((t) => Number(t.days_late) >= 0);
  const money$ = await unconfirmed();
  const follow = await followUpsDue(f.today);
  const stale = await staleBefore(f.today);
  const second = await secondPerson(now);
  const names = [...new Set([...f.shift.drivers, ...f.shift.staff].map((p) => p.name))];
  const rows = [
    names.length ? `In now: ${names.join(', ')}` : 'Nobody is clocked in yet.',
    ...(f.absent.length ? [`Recorded off: ${f.absent.map((a) => a.who).join(', ')}`] : [])
  ];
  for (const d of f.off) {
    const p = await proposeReshuffle({ who: d.name, day: f.today, today: f.today }).catch(() => null);
    const to = [...new Set((p?.moves || []).map((m) => m.driver))];
    rows.push(`GAP: ${d.name} is off with ${plural(d.stops.length, 'stop')}. ${to.length ? `Could go to ${to.join(' and ')}.` : 'Nobody free to take them.'}`);
  }
  for (const d of f.notIn) rows.push(`${f.late.includes(d) ? 'GAP' : 'Not in yet'}: ${d.name} has ${plural(d.stops.length, 'stop')} and is not clocked in.`);
  if (f.unassigned.length) rows.push(`GAP: ${plural(f.unassigned.length, 'stop')} with no driver: ${f.unassigned.map((s) => s.job_number).join(', ')}`);
  if (tasks.length) rows.push(`Tasks due: ${tasks.slice(0, 3).map((t) => `${t.owner_name}, ${t.title}${Number(t.days_late) > 0 ? ` (${t.days_late} days late)` : ''}`).join('; ')}${tasks.length > 3 ? `, and ${tasks.length - 3} more` : ''}`);
  if (follow) rows.push(`${plural(follow, 'customer follow-up')} due.`);
  if (money$.length) rows.push(`${money(money$.reduce((a, c) => a + c.amount, 0))} reported at the door, not confirmed.`);
  if (stale.length) rows.push(`${plural(stale.length, 'stop')} from earlier days still open.`);
  for (const e of await openEvents()) rows.push(`Still open: ${e.kind} ${e.who || ''}, ${e.what}`);
  const gaps = rows.filter((r) => r.startsWith('GAP')).length;
  const covers = Object.entries(second.mandate?.covers || {}).map(([a, p]) => `${p}: ${a}`);
  return {
    headline: `${f.today}: ${plural(names.length, 'person', 'people')} in, ${plural(f.open.length, 'stop')} open, ${plural(tasks.length, 'task')} due, ${gaps ? plural(gaps, 'gap') : 'no gap found'}.`,
    rows: rows.slice(0, 12), ...(covers.length ? { covers } : {}), second: secondLine(second),
    note: 'I know who is clocked in and who was recorded off, not who is on the way. Sales and warehouse have no shift plan on record.'
  };
}

// ── 2. The runs ─────────────────────────────────────────────────────────────
async function runs(input, ctx) {
  const now = nowOf(ctx);
  const today = torontoToday(now);
  const date = input.date || today;
  if (!isDay(date)) throw new Plain('Which date?');
  const stops = await stopsOn(date);
  const list = await drivers();
  const time = clockNow(now);
  if (!stops.length) return answer(`Nothing on the board for ${date}.`);
  const rows = [];
  for (const d of list) {
    const mine = stops.filter((s) => s.driver_id === d.id);
    if (!mine.length) continue;
    const open = mine.filter(isOpen);
    const behind = date === today ? open.filter((s) => s.we && s.we < time) : [];
    rows.push(`${d.name}: ${mine.length - open.length} of ${mine.length} closed${open[0] ? `, next ${stopName(open[0])}` : ''}${behind.length ? `. PAST WINDOW: ${behind.map((s) => s.job_number).join(', ')}` : ''}`);
  }
  const loose = stops.filter((s) => isOpen(s) && !s.driver_id);
  if (loose.length) rows.push(`No driver: ${loose.map(stopName).join('; ')}`);
  return answer(`${date}: ${plural(stops.filter(isOpen).length, 'stop')} open of ${stops.length}, ${loose.length} with no driver.`, rows, {
    next: 'To fill the blanks: standin_do assign_runs. To re-route the whole day: ops_insight plan_day. A truck behind: ops_insight late_rescue.'
  });
}

// Which of the day's blanks would go to whom. Only blanks: nobody's run is taken off them.
async function planAssign(input, ctx) {
  const now = nowOf(ctx);
  const today = torontoToday(now);
  const date = input.date || today;
  if (!isDay(date) || date < today) throw new Plain('Which day? Today or later.');
  const stops = await stopsOn(date);
  const loose = stops.filter((s) => isOpen(s) && !s.driver_id && s.type !== 'return_to_base');
  if (!loose.length) throw new Plain(`Every open stop on ${date} already has a driver.`);
  const list = await drivers();
  const absent = await absentOn(date);
  let crews = Array.isArray(input.crews) && input.crews.length ? input.crews : null;
  if (!crews && date === today) {
    const inNow = (await onShift(now)).drivers.filter((d) => d.driving !== false && !isAbsent(absent, d));
    if (!inNow.length) throw new Plain(`No driver is clocked in, so I do not know who can take ${plural(loose.length, 'stop')}. Say who is working.`);
    crews = inNow.map((d) => d.name);
  }
  const p = await runToolOPSQ('ops_insight', { report: 'plan_day', date, ...(crews ? { crews } : {}) }, { now });
  if (p.error) throw new Plain(p.error);
  // Blanks go only to people who are working. The plan also carries anyone already
  // on the day (off or not in), so a blank it gave them goes to the lightest run instead.
  const named = crews ? new Set(crews.map((c) => oneDriver(list, String(c).split(/\s*(?:\+|&|\band\b|\bwith\b)\s*/i)[0]).id)) : null;
  const works = (d) => !!d && !isAbsent(absent, d) && (!named || named.has(d.id));
  const planned = p.apply?.runs || [];
  const runOf = new Map(planned.flatMap((r) => r.stops.map((num) => [num, r])));
  const load = new Map(list.filter(works).filter((d) => named || planned.some((r) => r.driver === d.name))
    .map((d) => [d.id, stops.filter((s) => isOpen(s) && s.driver_id === d.id).length]));
  const moves = [];
  for (const s of loose) {
    const r = runOf.get(s.job_number);
    let d = list.find((x) => x.name === r?.driver);
    let mate = r?.second ? list.find((x) => x.name === r.second && !isAbsent(absent, x)) : null;
    if (!works(d)) {
      const lightest = [...load].sort((x, y) => x[1] - y[1])[0];
      if (!lightest) continue;
      d = list.find((x) => x.id === lightest[0]);
      mate = null;
    }
    load.set(d.id, (load.get(d.id) || 0) + 1);
    moves.push({ id: s.id, number: s.job_number, name: stopName(s), driver: d, mate });
  }
  if (!moves.length) throw new Plain('I could not give any of them to somebody who is working.');
  const left = loose.filter((s) => !moves.some((m) => m.id === s.id));
  const line = `give ${moves.map((m) => `${m.name} to ${m.driver.name}`).join('; ')} on ${date}${left.length ? `. Still with nobody: ${left.map((s) => s.job_number).join(', ')}` : ''}`;
  return {
    line, date, moves,
    run: async () => {
      const done = [], failed = [];
      for (const m of moves) {
        try {
          // Check again: somebody may have taken it off the board since the read-back.
          const [cur] = await all('SELECT driver_id FROM jobs WHERE id = $1', [m.id]);
          if (cur?.driver_id) { failed.push(`${m.number} already has a driver`); continue; }
          await assignJob(m.id, { driverId: m.driver.id, driver2Id: m.mate ? m.mate.id : undefined }, BY);
          done.push(`${m.number} to ${m.driver.name}`);
        } catch (e) { failed.push(`${m.number}: ${e.message}`); }
      }
      return { said: `assigned ${done.join(', ') || 'nothing'}${failed.length ? `. NOT done: ${failed.join('; ')}` : ''}`, done, detail: { date, done, failed } };
    }
  };
}

// ── 3 and 34. Move somebody's stops ─────────────────────────────────────────
async function planMoveRun(input, ctx) {
  const now = nowOf(ctx);
  const today = torontoToday(now);
  const date = input.date || today;
  if (!isDay(date) || date < today) throw new Plain('Which day? Today or later.');
  const list = await drivers();
  const from = oneDriver(list, input.driver);
  const target = input.to ? oneDriver(list, input.to) : null;
  const toDay = input.to_day || null;
  if (!target && !toDay) throw new Plain('Who takes them, or which day do they move to?');
  if (toDay && (!isDay(toDay) || toDay < today)) throw new Plain('That is not a day I can move them to.');
  if (target && target.id === from.id) throw new Plain('That is the same person.');
  if (target && isAbsent(await absentOn(toDay || date), target)) throw new Plain(`${target.name} is recorded off that day.`);
  const mine = (await stopsOn(date)).filter((s) => isOpen(s) && (s.driver_id === from.id || s.driver2_id === from.id));
  const started = mine.filter((s) => STARTED.includes(s.status));
  const moving = mine.filter((s) => !STARTED.includes(s.status));
  if (!moving.length) throw new Plain(started.length ? `${from.name}'s only open stops are already started: ${started.map((s) => s.job_number).join(', ')}. Check with them first.` : `${from.name} has no open stop on ${date}.`);
  const line = `move ${moving.map(stopName).join('; ')} off ${from.name}${target ? ` to ${target.name}` : ''}${toDay ? ` on ${toDay}` : ''}${started.length ? `. ${started.map((s) => s.job_number).join(', ')} already started, so left alone` : ''}. No customer is told`;
  return {
    line,
    run: async () => {
      const done = [], failed = [];
      for (const s of moving) {
        const patch = {};
        if (target) {
          if (s.driver_id === from.id) {
            patch.driverId = target.id;
            patch.driver2Id = s.driver2_id === target.id ? null : s.driver2_id;
          } else patch.driver2Id = s.driver_id === target.id ? null : target.id;
        }
        if (toDay) patch.jobDate = toDay;
        try { await assignJob(s.id, patch, BY); done.push(s.job_number); }
        catch (e) { failed.push(`${s.job_number}: ${e.message}`); }
      }
      return {
        said: `moved ${done.join(', ') || 'nothing'} off ${from.name}${failed.length ? `. NOT moved: ${failed.join('; ')}` : ''}. Customers have not been told`,
        detail: { from: from.id, to: target?.id || null, toDay, done, failed }
      };
    }
  };
}

async function cover(input, ctx) {
  const now = nowOf(ctx);
  const f = await dayFacts(now);
  const rows = [
    ...f.off.map((d) => `${d.name} is recorded off and holds ${d.stops.map(stopName).join('; ')}`),
    ...f.late.map((d) => `${d.name} is not clocked in and their first time has passed: ${d.stops.map(stopName).join('; ')}`)
  ];
  const free = f.shift.drivers.filter((d) => !f.open.some((s) => s.driver_id === d.id)).map((d) => d.name);
  return answer(
    rows.length ? `${plural(rows.length, 'person', 'people')} to cover today.` : 'Nobody with stops today is recorded off or late.',
    rows,
    {
      ...(free.length ? { inWithNoStops: free } : {}),
      moveWorkAllowed: await allowedTo('move_work', now),
      next: 'Off sick: crew_help reshuffle. Late: ring them first, then standin_do move_run. Their tasks: standin_do reassign_task.'
    });
}

// ── 4. What stalled ─────────────────────────────────────────────────────────
async function stalledFacts(now) {
  const f = await dayFacts(now);
  const tasks = (await openTasks({ today: f.today })).filter((t) => Number(t.days_late) > 0 || (Number(t.days_late) === 0 && Number(t.chases) >= 2));
  const stale = await staleBefore(f.today);
  const [held] = await all(`SELECT count(*)::int AS n FROM manager_alone WHERE status = 'held' AND answer IS NULL`).catch(() => [{ n: 0 }]);
  const rows = [
    ...tasks.map((t) => `Task ${t.id}, ${t.owner_name}: ${t.title}${Number(t.days_late) > 0 ? `, ${t.days_late} days late` : ', due today'}, chased ${t.chases} times`),
    ...f.overdue.map((s) => `${stopName(s)} is past its window and still open`),
    ...stale.map((s) => `${stopName(s)} from ${s.day} was never closed`)
  ];
  return { f, tasks, stale, rows, held: held?.n || 0 };
}
async function stalled(input, ctx) {
  const s = await stalledFacts(nowOf(ctx));
  return answer(s.rows.length ? `${plural(s.rows.length, 'thing')} stalled.` : 'Nothing has stalled that I can see.', s.rows, {
    ...(s.held ? { waitingForHim: s.held } : {}),
    second: secondLine(await secondPerson(nowOf(ctx))),
    next: 'standin_do chase_task, reassign_task or tell_second. Stops: finish_stop.'
  });
}

async function openTask(id, today) {
  const t = (await openTasks({ today })).find((x) => x.id === Number(id));
  if (!t) throw new Plain('There is no open task with that number.');
  return t;
}
// Only ever called after a yes to a read-back that names the person, so it goes
// like text_employee does. The automatic jobs and reassignment still honour the
// "text staff" switch.
async function textStaff(person, body, subject, ctx) {
  return (ctx.send || sendStaffText)({ to: person, body, kind: 'plan', nudge: 'task', subject, sentBy: BY });
}
async function planReassign(input, ctx) {
  const today = torontoToday(nowOf(ctx));
  const t = await openTask(input.id, today);
  const { matches } = await findStaff(input.who);
  if (matches.length !== 1) throw new Plain(matches.length ? `Which one: ${matches.map((m) => m.name).join(', ')}?` : `I have no staff member called ${text(input.who, 60)}.`);
  const person = matches[0];
  if (isAbsent(await absentOn(today), person)) throw new Plain(`${person.name} is recorded off today.`);
  return {
    line: `move task ${t.id}, ${t.title}, from ${t.owner_name} to ${person.name}, and text them if staff texting is on`,
    run: async () => {
      await query(`UPDATE manager_tasks SET owner_name = $2, owner_email = $3, chases = 0, chase_day = NULL, last_chased_at = NULL WHERE id = $1 AND status = 'open'`,
        [t.id, person.name, person.email || null]);
      const r = (await getExecConfig()).textStaff
        ? await textStaff(person, taskText({ ...t, owner_name: person.name }), `task:${t.id}`, ctx)
        : { ok: false, reason: 'texting staff is switched off' };
      return { said: `task ${t.id} is now ${person.name}'s${r.ok ? ', and they were texted' : `. Not texted: ${r.reason}`}`, detail: { id: t.id, from: t.owner_name, to: person.name } };
    }
  };
}
async function planChase(input, ctx) {
  const t = await openTask(input.id, torontoToday(nowOf(ctx)));
  const person = t.owner_email ? await staffByEmail(t.owner_email) : null;
  if (!person?.phoneKey) throw new Plain(`${t.owner_name} has no phone number on file.`);
  return {
    line: `text ${t.owner_name} about task ${t.id}: ${t.title}`,
    run: async () => {
      const r = await textStaff(person, taskText(t), `task:${t.id}`, ctx);
      if (!r.ok) return { said: `could not text ${t.owner_name}: ${r.reason}`, failed: true };
      await query('UPDATE manager_tasks SET last_chased_at = $2 WHERE id = $1', [t.id, nowOf(ctx).toISOString()]);
      return { said: `texted ${t.owner_name} about task ${t.id}`, detail: { id: t.id } };
    }
  };
}
async function planTellSecond(input, ctx) {
  const message = text(input.message, 600);
  if (!message) throw new Plain('What should they be told?');
  const s = await secondPerson(nowOf(ctx));
  if (!s.staff) throw new Plain(s.why);
  return {
    line: `text ${s.name}: ${message}`,
    run: async () => {
      const r = await textStaff(s.staff, message, 'vd:second', ctx);
      return r.ok ? { said: `texted ${s.name}`, detail: { to: s.name } } : { said: `could not text ${s.name}: ${r.reason}`, failed: true };
    }
  };
}

// ── 5. Close the day ────────────────────────────────────────────────────────
async function closeFacts(now) {
  const f = await dayFacts(now);
  const pending = await unconfirmed();
  const cash = await doorCash(f.today);
  const stale = await staleBefore(f.today);
  const stillIn = [...new Set([...f.shift.drivers, ...f.shift.staff].map((p) => p.name))];
  const loose = [];
  if (f.open.length) loose.push({ key: 'stops', title: `Close today's open stops: ${f.open.map((s) => s.job_number).join(', ')}` });
  if (stale.length) loose.push({ key: 'old_stops', title: `Close ${plural(stale.length, 'stop')} from earlier days: ${stale.slice(0, 8).map((s) => s.job_number).join(', ')}` });
  if (pending.length) loose.push({ key: 'money', title: `Count and confirm ${money(pending.reduce((a, c) => a + c.amount, 0))} reported at the door (${pending.slice(0, 5).map((c) => c.job_number).join(', ')})` });
  if (stillIn.length) loose.push({ key: 'clock', title: `Check clock-outs: ${stillIn.join(', ')}` });
  for (const e of await openEvents()) loose.push({ key: `event_${e.id}`, title: `Follow up the ${e.kind}${e.who ? ` (${e.who})` : ''}: ${e.what}`.slice(0, 280) });
  return { f, cash, pending, loose };
}
async function closeDayReport(input, ctx) {
  const c = await closeFacts(nowOf(ctx));
  const [was] = await all(`SELECT cash_counted::float AS counted, owner_name FROM manager_vd_closes WHERE day = $1::date`, [c.f.today]);
  return answer(
    `${c.f.today}: drivers reported ${money(c.cash)} cash at the door. ${c.loose.length ? plural(c.loose.length, 'loose end') : 'No loose ends'}.`,
    c.loose.map((l) => l.title),
    {
      ...(was ? { alreadyClosed: `Closed once: cash counted ${was.counted == null ? 'not given' : money(was.counted)}, loose ends with ${was.owner_name || 'nobody'}.` } : {}),
      next: 'standin_do close_day with cash_counted and who owns the loose ends. Money is confirmed with confirm_door_money, stops with finish_stop.'
    });
}
async function planClose(input, ctx) {
  const now = nowOf(ctx);
  const c = await closeFacts(now);
  let counted = null;
  if (input.cash_counted !== undefined && input.cash_counted !== null && input.cash_counted !== '') {
    counted = Number(input.cash_counted);
    if (!Number.isFinite(counted) || counted < 0) throw new Plain('How much cash was counted?');
    counted = round2(counted);
  }
  let owner = null;
  if (input.who) {
    const { matches } = await findStaff(input.who);
    if (matches.length !== 1) throw new Plain(matches.length ? `Which one: ${matches.map((m) => m.name).join(', ')}?` : `I have no staff member called ${text(input.who, 60)}.`);
    owner = matches[0];
  } else owner = (await secondPerson(now)).staff || null;
  const gap = counted == null ? null : round2(counted - c.cash);
  const cashWords = counted == null ? `cash not counted (${money(c.cash)} reported at the door)` : `${money(counted)} counted against ${money(c.cash)} reported${gap ? `, ${money(Math.abs(gap))} ${gap < 0 ? 'SHORT' : 'over'}` : ', they match'}`;
  const owned = c.loose.length ? (owner ? `${plural(c.loose.length, 'loose end')} given to ${owner.name} as tasks for tomorrow` : `${plural(c.loose.length, 'loose end')} with NO owner`) : 'no loose ends';
  return {
    line: `close ${c.f.today}: ${cashWords}; ${owned}`,
    run: async () => {
      const [prev] = await all('SELECT loose FROM manager_vd_closes WHERE day = $1::date', [c.f.today]);
      const had = new Map((prev?.loose || []).filter((l) => l.task).map((l) => [l.key, l.task]));
      const loose = [];
      for (const l of c.loose) {
        let task = had.get(l.key) || null;
        if (!task && owner) {
          const r = await assignTask({ who: owner.email || owner.name, title: l.title, dueOn: addDays(c.f.today, 1), createdBy: BY, send: ctx.send || sendStaffText });
          task = r.ok ? r.id : null;
        }
        loose.push({ ...l, task });
      }
      await query(
        `INSERT INTO manager_vd_closes (day, cash_counted, cash_reported, loose, owner_name, recorded_by)
         VALUES ($1::date,$2,$3,$4::jsonb,$5,$6)
         ON CONFLICT (day) DO UPDATE SET cash_counted = COALESCE(EXCLUDED.cash_counted, manager_vd_closes.cash_counted),
           cash_reported = EXCLUDED.cash_reported, loose = EXCLUDED.loose, owner_name = EXCLUDED.owner_name, recorded_by = EXCLUDED.recorded_by, at = now()`,
        [c.f.today, counted, c.cash, JSON.stringify(loose), owner?.name || null, ctx.caller || 'Owner']);
      const unowned = loose.filter((l) => !l.task).length;
      return { said: `closed ${c.f.today}: ${cashWords}; ${unowned ? `${unowned} loose ends have no task` : owned}. Nothing was marked paid or done`, detail: { day: c.f.today, counted, reported: c.cash } };
    }
  };
}

// ── 34. Truck breakdown ─────────────────────────────────────────────────────
const contactsFor = async (roles) => all('SELECT role, name, detail FROM manager_vd_contacts WHERE role = ANY($1) ORDER BY role', [roles]);
const contactRows = (found, roles) => roles.map((r) => {
  const c = found.find((x) => x.role === r);
  return c ? `${r}: ${c.name}${c.detail ? `, ${c.detail}` : ''}` : `${r}: nothing on record`;
});

async function breakdown(input, ctx) {
  const now = nowOf(ctx);
  const f = await dayFacts(now);
  const contacts = contactRows(await contactsFor(['tow', 'mechanic', 'rental', 'insurer']), ['tow', 'mechanic', 'rental', 'insurer']);
  const steps = ['Get the truck and the crew somewhere safe, hazards on.', 'Photograph the truck and note where it is.', 'Ring tow or mechanic, then move the stops.'];
  if (!input.driver) return { headline: 'Truck down: whose truck?', rows: steps, contacts, second: secondLine(await secondPerson(now)) };
  const d = oneDriver(f.list, input.driver);
  const stops = f.open.filter((s) => s.driver_id === d.id);
  const [van] = await all(
    `SELECT v.name FROM driver_shifts s JOIN vehicles v ON v.id = s.vehicle_id
      WHERE s.user_id = $1 AND s.ended_at IS NULL ORDER BY s.started_at DESC LIMIT 1`, [d.id]);
  const used = await all('SELECT vehicle_id FROM driver_shifts WHERE ended_at IS NULL AND vehicle_id IS NOT NULL AND started_at > $1', [new Date(now.getTime() - 14 * 3600_000).toISOString()]);
  const spare = (await all('SELECT id, name FROM vehicles WHERE active = true ORDER BY name')).filter((v) => !used.some((u) => u.vehicle_id === v.id));
  const others = f.shift.drivers.filter((x) => x.id !== d.id)
    .map((x) => `${x.name} (${plural(f.open.filter((s) => s.driver_id === x.id).length, 'stop')} open)`);
  return {
    headline: `${d.name}${van ? ` in ${van.name}` : ''}: ${plural(stops.length, 'open stop')} to deal with.`,
    rows: [...steps, ...stops.slice(0, MAX_ROWS).map((s) => `${stopName(s)}${s.ws ? `, promised from ${s.ws}` : ''}`)],
    contacts,
    spareTrucksOnRecord: spare.length ? spare.map((v) => v.name) : 'none free that I can see',
    driversWhoCouldHelp: others.length ? others : 'no other driver is clocked in',
    tell: [`Dispatch desk and the second person: standin_do report_breakdown does both.`, ...(stops.length ? ['Customers on those stops: not told by me. Drafts come from ops_insight late_rescue.'] : [])],
    second: secondLine(await secondPerson(now)),
    note: 'I hold no rental prices or availability. I cannot book a truck.'
  };
}

async function tellOfficeAndSecond({ subject, body, short, ctx }) {
  const mail = ctx.mail || sendEmail;
  const r = await mail({ to: subject.startsWith('Truck') ? dispatchDesk() : SERVICE_EMAIL, subject, html: `<p>${esc(body)}</p>` }).catch(() => null);
  const s = await secondPerson(nowOf(ctx));
  const t = s.staff ? await textStaff(s.staff, short, 'vd:event', ctx) : null;
  return `${r?.ok ? 'office emailed' : 'office email did NOT go'}, ${t?.ok ? `${s.name} texted` : `second person not texted (${t?.reason || s.why})`}`;
}
async function newEvent(kind, who, what, place, ctx) {
  const [r] = await all(
    `INSERT INTO manager_vd_events (kind, day, who, what, place, recorded_by) VALUES ($1,$2::date,$3,$4,$5,$6) RETURNING id`,
    [kind, torontoToday(nowOf(ctx)), who || null, what, place || null, ctx.caller || 'Owner']);
  return r.id;
}

async function planBreakdown(input, ctx) {
  const d = oneDriver(await drivers(), input.driver);
  const what = text(input.what, 500);
  if (!what) throw new Plain('What happened to the truck?');
  const where = text(input.where, 200);
  return {
    line: `record a truck breakdown for ${d.name}: ${what}${where ? `, at ${where}` : ''}. I email the dispatch desk and text the second person`,
    run: async () => {
      const id = await newEvent('breakdown', d.name, what, where, ctx);
      const told = await tellOfficeAndSecond({
        ctx, subject: `Truck breakdown: ${d.name}`, body: `${d.name}: ${what}${where ? ` at ${where}` : ''}. Record ${id}.`,
        short: `Truck breakdown, ${d.name}${where ? ` at ${where}` : ''}: ${what}`
      });
      return { said: `breakdown recorded as number ${id}; ${told}. Move the stops with move_run`, detail: { id } };
    }
  };
}

// ── 35. Injury or accident ──────────────────────────────────────────────────
const STEPS = {
  injury: [
    'Anyone badly hurt: call 911 first. Do not move them unless they are in danger.',
    'Get first aid to them and make the area safe.',
    'Death or critical injury: call the Ontario Ministry of Labour at once and leave the scene as it is.',
    'Write down who, what, when, where and who saw it. Take photos.',
    'WSIB: if they need health care, miss work or lose pay, the employer reports within 3 days.',
    'Do not blame anyone or discuss fault.'
  ],
  accident: [
    'Anyone hurt: call 911 first.',
    'Move out of traffic if it is safe, hazards on.',
    'Police: call if anyone is hurt or a driver leaves; ask whether the damage must be reported.',
    'Swap names, plates, licence and insurance. Do not admit fault.',
    'Photograph both vehicles, the road and any property. Get witness names.',
    'Tell the insurer the same day. A hurt employee also needs the WSIB report.'
  ]
};
async function incident(input, ctx) {
  const kind = input.kind === 'accident' ? 'accident' : 'injury';
  const open = await all(`SELECT id, kind, who, what, day::text AS day FROM manager_vd_events WHERE kind IN ('injury','accident') ORDER BY id DESC LIMIT 3`);
  return {
    headline: `${kind === 'injury' ? 'Someone is hurt' : 'Vehicle or property accident'}: safety first, then record it.`,
    rows: STEPS[kind],
    contacts: contactRows(await contactsFor(['insurer', 'tow']), ['insurer', 'tow']),
    second: secondLine(await secondPerson(nowOf(ctx))),
    ...(open.length ? { alreadyRecorded: open.map((e) => `${e.id}: ${e.day} ${e.kind}${e.who ? `, ${e.who}` : ''}, ${e.what}`) } : {}),
    next: 'standin_do log_incident, then add_note for every new fact.',
    note: 'General steps, not legal advice. I file nothing with WSIB, police or the insurer.'
  };
}
async function planIncident(input, ctx) {
  const kind = input.kind;
  if (!['injury', 'accident'].includes(kind)) throw new Plain('Was it an injury or an accident?');
  const what = text(input.what, 1500);
  if (!what) throw new Plain('What happened?');
  const who = text(input.who, 120);
  const where = text(input.where, 200);
  return {
    line: `record an ${kind}${who ? ` involving ${who}` : ''}${where ? ` at ${where}` : ''}: ${what}. I email the office and text the second person`,
    run: async () => {
      const id = await newEvent(kind, who, what, where, ctx);
      const told = await tellOfficeAndSecond({
        ctx, subject: `${kind === 'injury' ? 'Injury' : 'Accident'} recorded (number ${id})`,
        body: `${who ? `${who}. ` : ''}${what}${where ? ` At ${where}.` : ''} Recorded by ${ctx.caller || 'Owner'}.`,
        short: `${kind === 'injury' ? 'Injury' : 'Accident'} recorded, number ${id}${who ? `, ${who}` : ''}. Details are in the office email. Please call in.`
      });
      return { said: `recorded as number ${id}; ${told}`, detail: { id } };
    }
  };
}
async function planNote(input) {
  const note = text(input.what || input.message, 1500);
  if (!note) throw new Plain('What should I add?');
  const [e] = await all('SELECT id, kind, who FROM manager_vd_events WHERE id = $1', [Number(input.id) || 0]);
  if (!e) throw new Plain('I have no record with that number.');
  return {
    line: `add to ${e.kind} number ${e.id}: ${note}`,
    run: async (ctx) => {
      await query('INSERT INTO manager_vd_notes (event_id, note, by_name) VALUES ($1,$2,$3)', [e.id, note, ctx.caller || 'Owner']);
      return { said: `added to number ${e.id}`, detail: { id: e.id } };
    }
  };
}

// ── 36. Website, payments or phones down ────────────────────────────────────
const BACKUP_PLAN = {
  website: ['Check from a phone on mobile data, not our wifi.', 'Take sales by phone or in person; if the admin screens work, raise the invoice there.', 'If nothing opens: paper note of name, phone, unit number, price and how they paid. Enter it later.', 'Deliveries: use the printed run sheet.'],
  payments: ['Take e-transfer or cash. Write down name, invoice number and amount.', 'Do not mark anything paid until the money is seen.', 'Drivers still report door money in the app, or on paper if it is down.'],
  phones: ['Staff ring customers from their own phones and say who they are.', 'Use the Team board for the crew.', 'Put a notice on the Google and Facebook pages if it lasts past an hour. A person posts it.']
};
async function checkWebsite(ctx) {
  try {
    const r = await (ctx.fetch || globalThis.fetch)(SITE_URL, { signal: AbortSignal.timeout(6000), redirect: 'follow' });
    return r.ok ? { ok: true, line: 'Website: the home page answered just now.' } : { ok: false, line: `Website: the home page answered with error ${r.status}.` };
  } catch { return { ok: false, line: 'Website: the home page did not answer.' }; }
}
async function outage(input, ctx) {
  const now = nowOf(ctx);
  const which = SYSTEMS.includes(input.system) ? [input.system] : SYSTEMS;
  const found = [];
  let down = 0;
  if (which.includes('website')) { const w = await checkWebsite(ctx); found.push(w.line); if (!w.ok) down += 1; }
  if (which.includes('payments')) {
    const [last] = await all(`SELECT to_char(max(paid_at) ${TZ}, 'YYYY-MM-DD HH24:MI') AS at FROM invoice_payments`);
    found.push(`Payments: ${cardPaymentsOn() ? 'card checkout is on, which I cannot test' : 'no card checkout, only e-transfer and cash'}. Last payment recorded ${last?.at || 'never'}. I cannot test the bank.`);
  }
  if (which.includes('phones')) {
    const [t] = await all(`SELECT count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*) FILTER (WHERE status = 'failed')::int AS failed
       FROM staff_texts WHERE at > $1`, [new Date(now.getTime() - 86400_000).toISOString()]).catch(() => [{ sent: 0, failed: 0 }]);
    found.push(`Phones: in the last day ${t.sent} staff texts went and ${t.failed} failed. I cannot ring the line from here; call it from another phone.`);
  }
  const open = await all(`SELECT id, who, what FROM manager_vd_events WHERE kind = 'outage' AND closed_at IS NULL ORDER BY id`);
  const roles = which.map((s) => ({ website: 'hosting', payments: 'payments', phones: 'phones' }[s]));
  return {
    headline: down ? 'Something is down. Use the backup.' : `I found no failure I can test${open.length ? `, but ${plural(open.length, 'outage')} recorded as open` : ''}.`,
    rows: found,
    backup: which.flatMap((s) => BACKUP_PLAN[s].map((x) => `${s}: ${x}`)),
    contacts: contactRows(await contactsFor(roles), roles),
    ...(open.length ? { openOutages: open.map((e) => `${e.id}: ${e.who}, ${e.what}`) } : {}),
    second: secondLine(await secondPerson(now))
  };
}
async function planOutage(input, ctx) {
  if (!SYSTEMS.includes(input.system)) throw new Plain('Website, payments or phones?');
  const what = text(input.what, 500) || `${input.system} down`;
  return {
    line: `record that ${input.system} is down: ${what}. I email the office and text the second person`,
    run: async () => {
      const [was] = await all(`SELECT id FROM manager_vd_events WHERE kind = 'outage' AND who = $1 AND closed_at IS NULL`, [input.system]);
      if (was) return { said: `${input.system} is already recorded as down, number ${was.id}`, detail: { id: was.id } };
      const id = await newEvent('outage', input.system, what, null, ctx);
      const told = await tellOfficeAndSecond({
        ctx, subject: `Down: ${input.system}`, body: `${what}. Backup: ${BACKUP_PLAN[input.system].join(' ')}`,
        short: `${input.system} is down: ${what}. Use the backup in the office email.`
      });
      return { said: `outage number ${id} recorded; ${told}`, detail: { id } };
    }
  };
}
async function planOutageOver(input) {
  const open = await all(`SELECT id, who FROM manager_vd_events WHERE kind IN ('outage','breakdown') AND closed_at IS NULL AND ($1::int = 0 OR id = $1) AND ($2::text IS NULL OR (kind = 'outage' AND who = $2))`,
    [Number(input.id) || 0, SYSTEMS.includes(input.system) ? input.system : null]);
  if (!input.id && !SYSTEMS.includes(input.system)) throw new Plain('Which one is over?');
  if (!open.length) throw new Plain('Nothing like that is recorded as open.');
  return {
    line: `mark ${open.map((e) => `${e.who} number ${e.id}`).join(', ')} as over`,
    run: async () => {
      await query('UPDATE manager_vd_events SET closed_at = now() WHERE id = ANY($1::int[])', [open.map((e) => e.id)]);
      return { said: `${open.map((e) => e.who).join(', ')} marked as over`, detail: { ids: open.map((e) => e.id) } };
    }
  };
}

async function planContact(input, ctx) {
  if ((ctx.caller || '') !== 'Owner') throw new Plain('Only the owner, on his own line, can set who to ring.');
  if (!ROLES.includes(input.role)) throw new Plain(`Which role? ${ROLES.join(', ')}.`);
  const name = text(input.name, 80);
  if (!name) throw new Plain('Who is it?');
  const detail = text(input.detail, 200);
  return {
    line: `write down ${name} as the ${input.role} contact${detail ? `, ${detail}` : ''}`,
    run: async () => {
      await query(
        `INSERT INTO manager_vd_contacts (role, name, detail, set_by) VALUES ($1,$2,$3,$4)
         ON CONFLICT (role) DO UPDATE SET name = EXCLUDED.name, detail = EXCLUDED.detail, set_by = EXCLUDED.set_by, set_at = now()`,
        [input.role, name, detail || null, ctx.caller]);
      return { said: `${name} saved as the ${input.role} contact`, detail: { role: input.role } };
    }
  };
}

// ── Scheduled jobs. Nothing unless vacation mode is on. ─────────────────────
const mailItem = (ref, to, subject, lines) => ({
  ref, channel: 'email', to, subject, body: lines.join('\n'),
  html: `<p>${esc(lines[0])}</p><ul>${lines.slice(1).map((l) => `<li>${esc(l)}</li>`).join('')}</ul><p><a href="${SITE_URL}/admin/dispatch">Dispatch board</a></p>`
});
async function secondItem(ref, body, now) {
  const s = await secondPerson(now);
  if (!s.staff || !(await getExecConfig()).textStaff) return [];
  return [{ ref, channel: 'sms', to: s.staff.phoneKey, body, staff: s.staff, label: s.name }];
}
async function away(now) {
  if (!hasDb()) return null;
  const m = await activeMandate(now);
  if (m) await ensureAll();
  return m;
}

async function openDayJob({ now = new Date() } = {}) {
  if (!(await away(now))) return [];
  const r = await openDay({}, { now });
  const day = torontoToday(now);
  const gaps = r.rows.filter((x) => x.startsWith('GAP'));
  return [
    mailItem(`${day}:office`, SERVICE_EMAIL, `Opening ${day}`, [r.headline, ...r.rows, r.second]),
    ...(gaps.length ? await secondItem(`${day}:second`, `Gaps this morning: ${gaps.join(' ')}`.slice(0, 600), now) : [])
  ];
}
async function stalledJob({ now = new Date() } = {}) {
  if (!(await away(now))) return [];
  const s = await stalledFacts(now);
  if (!s.rows.length) return [];
  const day = torontoToday(now);
  return [
    mailItem(`${day}:office`, SERVICE_EMAIL, `Stalled ${day}`, [`${plural(s.rows.length, 'thing')} stalled.`, ...s.rows.slice(0, 30)]),
    ...await secondItem(`${day}:second`, `${plural(s.rows.length, 'thing')} stalled. First: ${s.rows.slice(0, 2).join('; ')}. Please push these today.`.slice(0, 600), now)
  ];
}
async function closeDayJob({ now = new Date() } = {}) {
  if (!(await away(now))) return [];
  const c = await closeFacts(now);
  const day = c.f.today;
  const [was] = await all('SELECT 1 FROM manager_vd_closes WHERE day = $1::date', [day]);
  return [mailItem(`${day}:office`, SERVICE_EMAIL, `Close ${day}`, [
    `Drivers reported ${money(c.cash)} cash. ${plural(c.loose.length, 'loose end')}. ${was ? 'The day was closed.' : 'Nobody has closed the day yet.'}`,
    ...c.loose.map((l) => l.title)
  ])];
}
async function assignRunsJob({ now = new Date(), dry = false } = {}) {
  if (!(await away(now)) || !(await allowedTo('move_work', now))) return [];
  const day = torontoToday(now);
  let p;
  try { p = await planAssign({}, { now }); } catch (e) { if (e instanceof Plain) return []; throw e; }
  const ref = `${day}:${p.moves.map((m) => m.id).join('-')}`;
  if (dry) return [mailItem(ref, dispatchDesk(), `Would assign stops ${day}`, [`Would ${p.line}.`])];
  const r = await p.run();
  if (!r.done.length) return [];
  await logAction({ kind: 'standin_assign', summary: r.said, detail: r.detail });
  return [mailItem(ref, dispatchDesk(), `Stops assigned ${day}`, [`While he is away I ${r.said}.`, 'To undo, change the driver on the stop card.'])];
}
async function coverJob({ now = new Date(), dry = false } = {}) {
  if (!(await away(now)) || !(await allowedTo('move_work', now))) return [];
  const f = await dayFacts(now);
  const wanted = [];
  const nobody = [];
  for (const d of f.off) {
    const prop = await proposeReshuffle({ who: d.name, day: f.today, today: f.today });
    for (const mv of prop.moves || []) {
      const s = f.open.find((x) => x.job_number === mv.stop);
      const to = f.list.find((x) => x.name === mv.driver);
      if (!s || !to || STARTED.includes(s.status) || wanted.some((w) => w.s.id === s.id)) continue;
      // The proposal only knows who is off; check again before moving without a yes.
      if (isAbsent(f.absent, to)) continue;
      wanted.push({ s, from: d, to });
    }
    nobody.push(...(prop.nobodyFor || []));
  }
  if (!wanted.length) return [];
  const ref = `${f.today}:${wanted.map((w) => `${w.s.id}.${w.from.id}`).join('-')}`;
  const words$ = (w) => `${w.s.job_number} from ${w.from.name} to ${w.to.name}`;
  if (dry) return [mailItem(ref, dispatchDesk(), `Would cover ${f.today}`, ['Would move:', ...wanted.map(words$)])];
  const done = [], failed = [];
  for (const w of wanted) {
    const [cur] = await all('SELECT driver_id, driver2_id FROM jobs WHERE id = $1', [w.s.id]);
    const patch = cur.driver_id === w.from.id
      ? { driverId: w.to.id, driver2Id: cur.driver2_id === w.to.id ? null : cur.driver2_id }
      : { driver2Id: cur.driver_id === w.to.id ? null : w.to.id };
    try { await assignJob(w.s.id, patch, BY); done.push(words$(w)); }
    catch (e) { failed.push(`${w.s.job_number}: ${e.message}`); }
  }
  if (!done.length) return [];
  await logAction({ kind: 'standin_cover', summary: `moved ${done.join(', ')}`, detail: { done, failed } });
  return [mailItem(ref, dispatchDesk(), `Stops covered ${f.today}`, [
    'While he is away I moved these because the driver is recorded off. No customer was told.', ...done,
    ...failed.map((x) => `NOT moved ${x}`), ...nobody.map((x) => `Nobody can take ${x}`)
  ])];
}
export const PLANS_VD = {
  vd_open_day: openDayJob, vd_assign_runs: assignRunsJob, vd_cover: coverJob, vd_stalled: stalledJob, vd_close_day: closeDayJob
};

// A text the runner sent to the second person goes in the same log as every other staff text.
const logSent = (item) => (item.staff ? query(
  `INSERT INTO staff_texts (kind, nudge, subject, sent_by, to_name, to_email, to_phone, body, status)
   VALUES ('plan','standin',$1,'Manager (AI)',$2,$3,$4,$5,'sent')`,
  [item.ref, item.staff.name, item.staff.email || null, item.staff.phoneKey, text(item.body, 1500)]) : null);
export const AFTER_VD = { vd_open_day: logSent, vd_stalled: logSent };

// ── Doors ───────────────────────────────────────────────────────────────────
const READ = { open_day: openDay, runs, cover, stalled, close_day: closeDayReport, breakdown, incident, outage, reach };
const PLAN = {
  assign_runs: planAssign, move_run: planMoveRun, reassign_task: planReassign, chase_task: planChase, tell_second: planTellSecond,
  close_day: planClose, report_breakdown: planBreakdown, log_incident: planIncident, add_note: planNote,
  log_outage: planOutage, outage_over: planOutageOver, set_contact: planContact
};

const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('stand-in day failed', e?.message || e);
  return { error: `I could not work that out from the records (${e?.message || 'unknown error'}).` };
};
async function planAction(input, ctx) {
  if (!Object.hasOwn(PLAN, input.action)) throw new Plain(`Which one? ${ACTIONS.join(', ')}.`);
  if (!hasDb()) throw new Plain('I cannot reach the records right now.');
  await ensureAll();
  return PLAN[input.action](input, ctx);
}

export async function readBackVD(name, input = {}, ctx = {}) {
  if (name !== 'standin_do') return name;
  try { return (await planAction(input, { caller: 'Owner', ...ctx })).line; }
  catch (e) { return `change nothing, because: ${failed(e).error}`; }
}
export async function precheckVD(name, input = {}, ctx = {}) {
  if (name !== 'standin_do') return null;
  try { await planAction(input, { caller: 'Owner', ...ctx }); return null; }
  catch (e) { return failed(e); }
}
export async function runToolVD(name, input = {}, ctx = {}, said = async () => {}) {
  if (!NAMES_VD.has(name)) return { error: 'Unknown tool.' };
  if (!hasDb()) return { error: 'I cannot reach the records right now.' };
  try {
    if (name === 'standin_day') {
      if (!Object.hasOwn(READ, input.topic)) return { error: `Which one? ${TOPICS.join(', ')}.` };
      await ensureAll();
      return await READ[input.topic](input, ctx);
    }
    const p = await planAction(input, ctx);
    if (ctx.dry) return { ok: true, said: `I would ${p.line}` };
    const r = await p.run(ctx);
    if (r.failed) return { error: r.said };
    await said(ctx.callId, ctx.dept, name, r.said, { action: input.action, ...(r.detail || {}) });
    return { ok: true, said: r.said };
  } catch (e) { return failed(e); }
}
