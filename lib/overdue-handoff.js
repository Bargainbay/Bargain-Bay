// Overdue invoices go to the sales team by themselves (owner, 2026-12-11): each one becomes
// a task for a salesperson at work today, who gets ONE text a day listing theirs. A task
// closes itself once the money is in, and moves to somebody else on its owner's day off.
// Nothing is ever sent to a customer from here.
import { query, hasDb } from './db';
import { torontoToday, money } from './constants';
import { isAdmin, isSales } from './auth';
import { ensureTaskSchema, closeTask, HANDOFF_BY } from './manager-chase';
import { ensureAutoSchema } from './manager-auto';
import { getExecConfig } from './exec';
import { staffByEmail, sendStaffText } from './staff-texts';
import { isProduction } from './environment';

const AGAIN_DAYS = 3; // a task ticked done but still unpaid comes back
const LISTED = 5;

export async function salesAtWork(now = new Date()) {
  const { rows } = await query(
    `SELECT DISTINCT lower(e.email) AS email, e.name, e.role_label FROM staff_shifts s JOIN employees e ON e.id = s.employee_id
      WHERE e.active = true AND (s.started_at AT TIME ZONE 'America/Toronto')::date = $1::date ORDER BY e.name`, [torontoToday(now)]);
  return rows.filter((r) => !isAdmin(r) && (isSales(r) || /sales/i.test(r.role_label || '')));
}

// Customer invoices only: not client billing, not unpaid web checkouts, and Multani is the owner's own.
async function overdueInvoices(today) {
  const { rows } = await query(
    `SELECT i.number, i.name, ($1::date - i.due_date) AS days,
            (i.total - COALESCE((SELECT sum(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0))::float AS owing
       FROM invoices i
      WHERE i.status IN ('open','partial') AND i.due_date < $1::date
        AND COALESCE(i.channel,'manual') <> 'web' AND COALESCE(i.brand,'bargain_bay') <> 'rs_solutions'
        AND COALESCE(i.name,'') NOT ILIKE '%multani%'
      ORDER BY i.due_date, i.id`, [today]);
  return rows.filter((r) => r.owing > 0.005);
}

const numberOf = (title) => /^Chase (\S+):/.exec(title || '')?.[1] || null;

export async function handOffOverdue({ now = new Date(), send = sendStaffText, production = isProduction() } = {}) {
  if (!hasDb()) return { skipped: 'no database' };
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(now));
  if (hour < 9 || hour >= 19) return { skipped: 'outside working hours' };
  const today = torontoToday(now);
  await ensureTaskSchema();
  const owing = new Map((await overdueInvoices(today)).map((i) => [i.number, i]));
  const { rows: tasks } = await query(
    `SELECT id, title, owner_email, status, done_at FROM manager_tasks WHERE created_by = $1 ORDER BY id`, [HANDOFF_BY]);

  let closed = 0;
  for (const t of tasks.filter((x) => x.status === 'open' && !owing.has(numberOf(x.title)))) {
    await closeTask(t.id, { outcome: 'No longer overdue' });
    closed += 1;
  }

  const team = await salesAtWork(now);
  if (!team.length) return { closed, created: 0, moved: 0, texted: [], note: 'no salesperson clocked in yet' };
  const open = tasks.filter((x) => x.status === 'open' && owing.has(numberOf(x.title)));
  const load = new Map(team.map((p) => [p.email, open.filter((t) => t.owner_email === p.email).length]));
  const least = () => team.reduce((a, b) => (load.get(b.email) < load.get(a.email) ? b : a));
  const take = () => { const p = least(); load.set(p.email, load.get(p.email) + 1); return p; };

  let moved = 0;
  for (const t of open.filter((x) => !load.has(x.owner_email))) {
    const p = take();
    await query('UPDATE manager_tasks SET owner_name = $2, owner_email = $3 WHERE id = $1', [t.id, p.name, p.email]);
    moved += 1;
  }

  const recent = now.getTime() - AGAIN_DAYS * 86400_000;
  const covered = new Set(tasks
    .filter((t) => t.status === 'open' || t.status === 'dropped' || new Date(t.done_at).getTime() > recent)
    .map((t) => numberOf(t.title)));
  // Somebody already asked for it by hand (any open task naming the invoice): not asked again.
  const { rows: byHand } = await query(`SELECT title FROM manager_tasks WHERE status = 'open' AND created_by IS DISTINCT FROM $1`, [HANDOFF_BY]);
  const named = (n) => byHand.some((t) => new RegExp(`${n}(?!\\d)`, 'i').test(t.title || ''));
  let created = 0;
  for (const i of owing.values()) {
    if (covered.has(i.number) || named(i.number)) continue;
    const p = take();
    await query(
      `INSERT INTO manager_tasks (title, owner_name, owner_email, due_on, created_by) VALUES ($1,$2,$3,$4::date,$5)`,
      [`Chase ${i.number}: ${i.name || 'customer'} owes ${money(i.owing)}, ${i.days} day${i.days === 1 ? '' : 's'} overdue`, p.name, p.email, today, HANDOFF_BY]);
    created += 1;
  }

  const texted = [];
  if (production && (await getExecConfig()).textStaff) {
    await ensureAutoSchema();
    for (const p of team) {
      const { rows: mine } = await query(
        `SELECT id, title FROM manager_tasks WHERE status = 'open' AND created_by = $1 AND owner_email = $2 ORDER BY id`, [HANDOFF_BY, p.email]);
      if (!mine.length) continue;
      const to = await staffByEmail(p.email);
      if (!to?.phoneKey) continue;
      const claim = await query(
        `INSERT INTO manager_auto_sends (job, ref, sent_to) VALUES ('overduehandoff',$1,$2) ON CONFLICT (job, ref) DO NOTHING RETURNING ref`,
        [`${today}:${p.email}`, to.phoneKey]);
      if (!claim.rows.length) continue;
      const lines = mine.slice(0, LISTED).map((t) => `${t.id}) ${t.title.replace(/^Chase /, '')}`);
      const more = mine.length > LISTED ? ` Plus ${mine.length - LISTED} more.` : '';
      const body = `${p.name.split(' ')[0]}, overdue invoices to chase today:\n${lines.join('\n')}\n${more} Reply DONE and the number when sorted.`;
      const r = await send({ to, body, kind: 'plan', nudge: 'overdue', subject: `overdue:${today}`, sentBy: HANDOFF_BY });
      if (r.ok) texted.push(p.name);
    }
  }
  return { closed, created, moved, texted };
}

// What the hand-off sees right now, changing nothing: who counts as sales at work, who is clocked in at all, how many invoices are overdue.
export async function overdueLook({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const { rows: clocked } = await query(
    `SELECT e.name, e.role_label FROM staff_shifts s JOIN employees e ON e.id = s.employee_id
      WHERE (s.started_at AT TIME ZONE 'America/Toronto')::date = $1::date GROUP BY 1,2`, [today]);
  const overdue = await overdueInvoices(today);
  return {
    salesAtWork: (await salesAtWork(now)).map((p) => p.name),
    clockedInToday: clocked.map((c) => `${c.name} (${c.role_label || 'no role'})`),
    overdueInvoices: overdue.length,
    owing: money(overdue.reduce((a, i) => a + i.owing, 0))
  };
}
