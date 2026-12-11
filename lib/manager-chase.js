// Work with an owner and a day on it, chased until it is done.
//
// The person is texted when it is set and again while they are clocked in once it
// is due, at most twice a day. The owner hears only what slipped (the end-of-day
// report). Staff are found by findStaff only: nobody else can be texted. The same
// switch as daily targets ("text each person") turns all of it off.
import { query, hasDb } from './db';
import { torontoToday } from './constants';
import { findStaff, staffByEmail, sendStaffText } from './staff-texts';
import { getExecConfig, onClock } from './exec';
import { isProduction } from './environment';

export const CHASE_GAP_HOURS = 4;
export const CHASES_PER_DAY = 2;
const BY = 'Manager (AI)';
// Overdue invoice tasks (lib/overdue-handoff.js) are texted once a day as a list, never one by one.
export const HANDOFF_BY = 'Overdue hand-off';

export async function ensureTaskSchema() {
  if (!hasDb()) return;
  await query(`
    CREATE TABLE IF NOT EXISTS manager_tasks (
      id serial PRIMARY KEY, title text NOT NULL, owner_name text NOT NULL, owner_email text,
      due_on date NOT NULL, status text NOT NULL DEFAULT 'open', outcome text, created_by text,
      chase_day date, chases integer NOT NULL DEFAULT 0, last_chased_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), done_at timestamptz
    )`);
}

export async function openTasks({ today = torontoToday() } = {}) {
  await ensureTaskSchema();
  const { rows } = await query(
    `SELECT id, title, owner_name, owner_email, created_by, due_on::text AS due_on, chases, ($1::date - due_on) AS days_late
       FROM manager_tasks WHERE status = 'open' ORDER BY due_on, id`, [today]);
  return rows;
}

export const taskText = (t) => {
  const late = Number(t.days_late) > 0 ? ` It is ${t.days_late} day${Number(t.days_late) === 1 ? '' : 's'} late.` : '';
  return `${String(t.owner_name).split(' ')[0]}, task ${t.id}: ${t.title}. Due ${t.due_on}.${late} Reply DONE ${t.id} when it is finished, or tell me what is in the way.`;
};

export async function assignTask({ who, title, dueOn, createdBy = BY, send = sendStaffText } = {}) {
  const t = String(title || '').trim().slice(0, 300);
  if (!t) return { error: 'What is the task?' };
  const { matches } = await findStaff(who);
  if (!matches.length) return { error: `I do not have a staff member called ${who}.` };
  if (matches.length > 1) return { error: `More than one person matches: ${matches.map((m) => m.name).join(', ')}. Which one?` };
  const person = matches[0];
  const due = /^\d{4}-\d{2}-\d{2}$/.test(dueOn || '') ? dueOn : torontoToday();
  await ensureTaskSchema();
  const { rows: [row] } = await query(
    `INSERT INTO manager_tasks (title, owner_name, owner_email, due_on, created_by) VALUES ($1,$2,$3,$4::date,$5) RETURNING id`,
    [t, person.name, person.email || null, due, createdBy]);
  const cfg = await getExecConfig();
  const told = cfg.textStaff
    ? await send({ to: person, body: taskText({ id: row.id, title: t, owner_name: person.name, due_on: due, days_late: 0 }), kind: 'plan', nudge: 'task', subject: `task:${row.id}`, sentBy: BY })
    : { ok: false, reason: 'texting staff is switched off' };
  return { ok: true, id: row.id, person: person.name, due, texted: !!told.ok, why: told.ok ? null : told.reason };
}

export async function closeTask(id, { status = 'done', outcome = null } = {}) {
  await ensureTaskSchema();
  const { rows } = await query(
    `UPDATE manager_tasks SET status = $2, outcome = $3, done_at = now() WHERE id = $1 AND status = 'open' RETURNING id, title, owner_name`,
    [Number(id), status === 'dropped' ? 'dropped' : 'done', outcome ? String(outcome).slice(0, 300) : null]);
  return rows[0] ? { ok: true, ...rows[0] } : { error: 'There is no open task with that number.' };
}

// "DONE 12" from a staff phone closes that person's own task, and nobody else's.
export async function staffDoneReply(from, body) {
  const m = /^\s*done\b\s*#?\s*(\d+)?\s*(.*)$/is.exec(String(body || ''));
  if (!m || !hasDb()) return null;
  const { matches } = await findStaff(String(from).replace(/\D/g, '').slice(-10));
  if (matches.length !== 1 || !matches[0].email) return null;
  const mine = (await openTasks()).filter((t) => String(t.owner_email || '').toLowerCase() === matches[0].email);
  if (!mine.length) return null;
  const task = m[1] ? mine.find((t) => t.id === Number(m[1])) : (mine.length === 1 ? mine[0] : null);
  if (!task) return `Which one? Reply DONE and the number: ${mine.map((t) => `${t.id} (${t.title})`).join(', ')}`;
  await closeTask(task.id, { outcome: m[2].trim() || 'Said done by text' });
  return `Thanks, task ${task.id} is closed.`;
}

export async function chasePass({ now = new Date(), send = sendStaffText } = {}) {
  if (!hasDb()) return { skipped: 'no database' };
  if (!(await getExecConfig()).textStaff) return { skipped: 'texting staff is switched off' };
  if (!isProduction()) return { skipped: 'not production' };
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(now));
  if (hour < 9 || hour >= 19) return { skipped: 'outside texting hours' };
  const today = torontoToday(now);
  const cutoff = new Date(now.getTime() - CHASE_GAP_HOURS * 3600_000).toISOString();
  const sent = [];
  for (const t of (await openTasks({ today })).filter((x) => Number(x.days_late) >= 0 && x.owner_email && x.created_by !== HANDOFF_BY)) {
    if (!(await onClock(t.owner_email, now))) continue;
    const to = await staffByEmail(t.owner_email);
    if (!to?.phoneKey) continue;
    // Claimed first. A task set a few minutes ago has just been texted.
    const claim = await query(
      `UPDATE manager_tasks SET chases = CASE WHEN chase_day = $2::date THEN chases + 1 ELSE 1 END, chase_day = $2::date, last_chased_at = $3
        WHERE id = $1 AND status = 'open' AND COALESCE(last_chased_at, created_at) <= $4
          AND (chase_day IS DISTINCT FROM $2::date OR chases < $5) RETURNING id`,
      [t.id, today, now.toISOString(), cutoff, CHASES_PER_DAY]);
    if (!claim.rows.length) continue;
    const r = await send({ to, body: taskText(t), kind: 'plan', nudge: 'task', subject: `task:${t.id}`, sentBy: BY });
    if (r.ok) sent.push(t.id);
  }
  return { sent };
}
