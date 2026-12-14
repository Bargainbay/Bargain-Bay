// What the Manager knows from before this call: the last conversations, what was done on
// them, what is still open. Every read fails alone and says nothing.
import { query } from './db';

const day = (d) => new Date(d).toLocaleString('en-CA', { timeZone: 'America/Toronto', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export async function managerMemory(callId, caller = 'Owner') {
  const out = [];
  try {
    const { rows } = await query(
      `SELECT started_at, log, actions FROM manager_calls
        WHERE id <> $1 AND turns > 0 AND trigger <> 'rehearsal' AND COALESCE(caller,'Owner') = $2
          AND started_at > now() - interval '7 days' ORDER BY id DESC LIMIT 3`, [Number(callId), caller]);
    for (const r of rows) {
      const said = (r.log || []).filter((m) => m.role === 'user' && typeof m.content === 'string').slice(-3).map((m) => `"${m.content.slice(0, 140)}"`);
      const did = (r.actions || []).slice(-5).map((a) => [a.tool, a.key, a.number, a.job, a.driver, a.outcome, a.sku].filter(Boolean).join(' '));
      out.push(`- ${day(r.started_at)} (already finished, do not redo any of it): he said ${said.join(' / ') || 'nothing'}${did.length ? `. Done: ${did.join('; ')}` : '. Nothing was changed.'}`);
    }
  } catch { /* no history is not an error */ }
  // Who is who, so a job goes to a real person.
  try {
    const { rows } = await query(
      `SELECT name, role_label AS role FROM employees WHERE active AND name IS NOT NULL
       UNION ALL
       SELECT name, 'driver' AS role FROM users WHERE is_driver = true AND name IS NOT NULL
       LIMIT 30`);
    const people = new Map();
    for (const r of rows) if (!people.has(r.name.toLowerCase())) people.set(r.name.toLowerCase(), `${r.name}${r.role ? ` (${r.role})` : ''}`);
    if (people.size) out.push(`The team: ${[...people.values()].join(', ')}`);
  } catch { /* skip */ }
  try {
    const { getSetting } = await import('./settings');
    const goal = Number(await getSetting('growth_target', 0));
    if (goal > 0) out.push(`Monthly sales target he set: $${Math.round(goal).toLocaleString('en-CA')} before tax.`);
  } catch { /* skip */ }
  try {
    const { rows } = await query(
      `SELECT decision, status, outcome FROM manager_decisions WHERE status <> 'open' ORDER BY closed_at DESC NULLS LAST LIMIT 4`);
    if (rows.length) out.push(`How past decisions turned out: ${rows.map((x) => `${x.decision}: ${String(x.status).replace('_', ' ')}${x.outcome ? ` (${x.outcome})` : ''}`).join('; ')}`);
  } catch { /* skip */ }
  // What the system sent HIM, so "what was that text?" is already answered when he asks.
  if (caller === 'Owner') try {
    const { sentMessages } = await import('./manager-tools-o');
    const mine = (await sentMessages({ days: 2, limit: 100 })).filter((m) => m.to === 'him').slice(0, 10);
    if (mine.length) out.push(`TEXTS THE SYSTEM SENT HIM in the last two days (more with system_messages; lead and visit detail with leads_and_visits):\n${mine.map((m) => `- ${m.at}: ${m.said.slice(0, 220)}`).join('\n')}`);
  } catch { /* skip */ }
  try {
    const { newSince } = await import('./whats-new');
    const fresh = newSince(21);
    if (fresh.length) out.push(`Recently switched on: ${fresh.map((n) => `${n.date} ${n.title}: ${n.how}`).join(' | ')}`);
  } catch { /* skip */ }
  try {
    const { openTasks } = await import('./manager-chase');
    const t = (await openTasks()).slice(0, 6);
    if (t.length) out.push(`Open tasks with staff: ${t.map((x) => `${x.owner_name}: ${x.title} (due ${x.due_on})`).join('; ')}`);
  } catch { /* skip */ }
  try {
    const { decisions } = await import('./elite');
    const d = (await decisions()).slice(0, 4);
    if (d.length) out.push(`Decisions he made that are still open: ${d.map((x) => `${x.decision} (check ${x.check_on})`).join('; ')}`);
  } catch { /* skip */ }
  if (caller === 'Owner') try {
    const { financeBrief } = await import('./finance-team');
    const f = await financeBrief();
    if (f) out.push(`Finance team's latest report (${f.hoursOld} hours old): ${f.headline}${f.actions.length ? `. Their actions: ${f.actions.join('; ')}` : ''}`);
  } catch { /* skip */ }
  try {
    const { marketingSnapshot } = await import('./manager-marketing');
    const m = await marketingSnapshot();
    if (m) out.push(`THE MORNING MARKETING REPORT (read ${m.hoursOld} hours ago${m.covers ? `, covers ${m.covers}` : ''}; these are each platform's OWN counts, so say "Google shows" or "TikTok shows", never present a platform's conversion as a verified sale; Meta ads were not readable unless it says otherwise):\n${m.text.slice(0, 10000)}`);
  } catch { /* skip */ }
  return out.join('\n');
}
