// The call queue (ideas 201-250): one person to call now, one-tap results, a callback clock that passes
// an uncalled lead to the other clocked-in rep and texts the owner when both miss it, automatic retries,
// and how fast each rep really is.
//
// It sits ON TOP of the lead tracker (lib/leads) and the phone receptionist's call-back tasks
// (customer_tasks): it never creates a lead, it only decides who calls whom next and records the tap.
//
// Rules that must hold:
//   · A rep sees only their own queue. Identity is the session's email.
//   · Every change to a queue row checks its `version`, so the cron and an open screen cannot both pass it.
//   · A customer text is off until switched on, claimed before it is sent, and only between 9am and 8pm.
//   · Callback time is measured from the tap, never from what somebody says.
//   · No money moves and no cost is shown.
import { query, hasDb } from './db';
import { getSetting, setSetting } from './settings';
import { isOn, onSince } from './flow-switches';
import { phoneKey, formatPhone, SALES_PHONE, TZ, torontoToday } from './constants';

export const SWITCHES = [
  { key: 'flow_leads_clock', label: '10-minute callback clock (assign and pass leads)', audience: 'staff', defaultOn: true },
  { key: 'flow_leads_rep_text', label: 'Text the rep when a lead lands on them', audience: 'staff', defaultOn: true },
  { key: 'flow_leads_owner_alert', label: 'Text the owner when both reps miss a lead', audience: 'office', defaultOn: true },
  { key: 'flow_leads_team_post', label: 'Post leads uncalled for 4 hours to the team chat', audience: 'office', defaultOn: true },
  { key: 'flow_leads_huddle', label: 'Morning huddle note: who is waiting', audience: 'office', defaultOn: true },
  { key: 'flow_leads_clockout', label: 'Rep cannot clock out with uncalled leads without a reason', audience: 'staff', defaultOn: false },
  { key: 'flow_leads_ack', label: 'Text a new lead who will call and by when', audience: 'customer', defaultOn: false },
  { key: 'flow_leads_no_answer', label: 'Text the client after "No answer"', audience: 'customer', defaultOn: false },
  { key: 'flow_leads_closing', label: 'Final polite text after three tries', audience: 'customer', defaultOn: false },
  { key: 'flow_leads_units', label: 'Rep can text three units with prices', audience: 'customer', defaultOn: false },
  { key: 'flow_leads_replies', label: 'Rep can send a ready-made answer by text', audience: 'customer', defaultOn: false },
  { key: 'flow_leads_answer_relay', label: 'Text the client the floor\'s answer to their question', audience: 'customer', defaultOn: false }
];
const SW = Object.fromEntries(SWITCHES.map((s) => [s.key.replace('flow_leads_', ''), s]));

export const CONFIG_KEY = 'flow_leads';
export const OPEN_HOUR = 10;          // the clock runs while the shop is open
export const CLOSE_HOUR = 20;
export const MAX_WAITING = 3;         // a rep with this many waiting gets no more
export const MAX_TRIES = 3;
const STATUS_MINUTES = { break: 60, lunch: 60, with_customer: 45 };
const INBOUND = ['website', 'chat', 'google_ads', 'marketplace', 'social', 'phone', 'referral'];
const TOUCH = ['call', 'email', 'whatsapp', 'text', 'meeting', 'site_visit', 'walk_in', 'linkedin'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const norm = (e) => String(e || '').trim().toLowerCase();
export const firstName = (s) => String(s || '').trim().split(/\s+/)[0] || 'there';
const iso = (d) => new Date(d).toISOString();
export const torontoHour = (d) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(new Date(d)));
export const clockText = (d) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(new Date(d)).toLowerCase().replace(/\s/g, '');
const isOpen = (now) => { const h = torontoHour(now); return h >= OPEN_HOUR && h < CLOSE_HOUR; };
const textingHours = (now) => { const h = torontoHour(now); return h >= 9 && h < 20; };

// Test seams: who sends, and what time it is. Nothing here is reachable from a request.
let deps = {};
export function __setFlowLeadDeps(d) { deps = d || {}; }
export const nowDate = () => (deps.now ? new Date(deps.now()) : new Date());

const send = {
  async staff(rep, body, itemId) {
    if (deps.staffText) return deps.staffText(rep, body, itemId);
    const { staffByEmail, sendStaffText } = await import('./staff-texts');
    const to = await staffByEmail(rep);
    if (!to) return { ok: false };
    return sendStaffText({ to, body, kind: 'plan', nudge: 'lead', subject: `flow-lead:${itemId}`, sentBy: 'Call queue' });
  },
  async owner(body) {
    if (deps.ownerText) return deps.ownerText(body);
    const { managerTarget } = await import('./manager-call');
    const { sendSms } = await import('./sms');
    return sendSms({ to: await managerTarget(), body });
  },
  async sms(to, body) {
    if (deps.sms) return deps.sms(to, body);
    const { sendSms } = await import('./sms');
    return sendSms({ to, body });
  },
  async team(post) {
    if (deps.team) return deps.team(post);
    const { postToTeam } = await import('./receptionist');
    return postToTeam(post);
  }
};

// ── who is on ────────────────────────────────────────────────────────────────

export async function getConfig() {
  const c = (await getSetting(CONFIG_KEY, null)) || {};
  let reps = (Array.isArray(c.reps) ? c.reps : []).map(norm).filter((e) => EMAIL.test(e));
  if (!reps.length) {
    // Nobody named here: the same reps who get the daily call list.
    const { getDailyConfig } = await import('./lead-daily');
    reps = (await getDailyConfig()).reps;
  }
  const minutes = Number(c.minutes);
  return {
    reps,
    minutes: Number.isFinite(minutes) && minutes >= 5 && minutes <= 120 ? minutes : 10,
    backups: c.backups && typeof c.backups === 'object' ? c.backups : {},
    holder: c.holder?.email ? c.holder : null
  };
}

export async function saveConfig(input = {}) {
  const cur = (await getSetting(CONFIG_KEY, null)) || {};
  if (input.reps !== undefined) {
    cur.reps = [...new Set((Array.isArray(input.reps) ? input.reps : String(input.reps).split(/[\s,;]+/)).map(norm).filter((e) => EMAIL.test(e)))].slice(0, 10);
  }
  if (input.minutes !== undefined) cur.minutes = Math.min(120, Math.max(5, Math.round(Number(input.minutes)) || 10));
  if (input.backups !== undefined) {
    cur.backups = Object.fromEntries(Object.entries(input.backups || {}).filter(([d, e]) => /^[0-6]$/.test(d) && EMAIL.test(norm(e))).map(([d, e]) => [d, norm(e)]));
  }
  await setSetting(CONFIG_KEY, cur);
  return getConfig();
}

/** Each configured rep: clocked in or not, on a break or not. */
export async function repStates(cfg, now) {
  if (!cfg.reps.length) return [];
  const { rows } = await query(
    `SELECT e AS email,
            EXISTS (SELECT 1 FROM staff_shifts s JOIN employees m ON m.id = s.employee_id
                     WHERE lower(m.email) = e AND s.ended_at IS NULL AND s.started_at > $2::timestamptz - interval '16 hours')
         OR EXISTS (SELECT 1 FROM rep_shifts r WHERE lower(r.rep_email) = e AND r.ended_at IS NULL AND r.started_at > $2::timestamptz - interval '16 hours') AS clocked_in,
            (SELECT status FROM flow_lead_reps f WHERE f.email = e) AS status,
            (SELECT floor(extract(epoch FROM ($2::timestamptz - f.status_at)) / 60)::int FROM flow_lead_reps f WHERE f.email = e) AS status_minutes,
            (SELECT name FROM employees m WHERE lower(m.email) = e LIMIT 1) AS name,
            (SELECT name FROM users u WHERE lower(u.email) = e LIMIT 1) AS user_name
       FROM unnest($1::text[]) AS e`, [cfg.reps, iso(now)]);
  return rows.map((r) => {
    const status = STATUS_MINUTES[r.status] && r.status_minutes < STATUS_MINUTES[r.status] ? r.status : 'available';
    return { email: r.email, name: r.name || r.user_name || r.email.split('@')[0], clockedIn: !!r.clocked_in, status, available: !!r.clocked_in && status === 'available' };
  });
}

// ── filling the queue ────────────────────────────────────────────────────────

async function enroll(cfg, now) {
  const since = await onSince(SW.clock.key);
  const floor = new Date(Math.max(now - 24 * 3600_000, since ? Date.parse(since) : 0));
  // New leads who came to us, not yet touched by anybody. A lead a rep wrote down themselves is
  // somebody they are already talking to; partner and imported leads have their own queues.
  await query(
    `INSERT INTO flow_lead_items (kind, ref, phone_key, name, source, assigned_to, hot, value, lead_created_at, seen_activity_id, enrolled_at)
     SELECT 'lead', l.id, l.phone_key, COALESCE(l.contact_name, l.company), l.source,
            CASE WHEN lower(l.owner_email) = ANY($3::text[]) THEN lower(l.owner_email) END,
            l.temperature = 'hot', l.est_value, l.created_at,
            COALESCE((SELECT max(a.id) FROM lead_activities a WHERE a.lead_id = l.id), 0), $2::timestamptz
       FROM leads l
      WHERE l.stage = 'new' AND l.first_touch_at IS NULL AND l.partner_email IS NULL AND l.phone_key IS NOT NULL
        AND l.source = ANY($4::text[])
        AND lower(COALESCE(l.created_by, '')) <> ALL($3::text[])
        -- The receptionist already queues its own call-back task (below): one card per caller, not two.
        AND COALESCE(l.created_by, '') <> 'crm:receptionist' AND COALESCE(l.created_by, '') <> 'crm:visit'
        AND (l.owner_email IS NULL OR lower(l.owner_email) = ANY($3::text[]))
        AND l.created_at > $1::timestamptz AND l.created_at <= $2::timestamptz
        AND NOT EXISTS (SELECT 1 FROM lead_activities a WHERE a.lead_id = l.id AND a.kind = ANY($5::text[]))
      ORDER BY l.created_at
     ON CONFLICT DO NOTHING`, [iso(floor), iso(now), cfg.reps, INBOUND, TOUCH]);
  // Phone-receptionist call-backs, hold requests and "can I come in" requests.
  await query(
    `INSERT INTO flow_lead_items (kind, ref, phone_key, name, source, assigned_to, hot, value, lead_created_at, enrolled_at)
     SELECT 'task', t.id, c.phone_key, c.name, CASE WHEN t.created_by = 'web:visit' THEN 'visit' ELSE 'phone' END,
            CASE WHEN lower(t.owner_email) = ANY($3::text[]) THEN lower(t.owner_email) END,
            t.title ~ '(HOT|URGENT) ',
            (SELECT sum(p.price) FROM products p WHERE p.sku <> '' AND position(p.sku IN COALESCE(t.note, '') || t.title) > 0),
            t.created_at, $2::timestamptz
       FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE t.done_at IS NULL AND c.phone_key IS NOT NULL
        AND (t.created_by = 'web:visit' OR (t.created_by = 'phone receptionist' AND (t.title ~ 'Call back \\(phone' OR t.title ~ '^(Hold request|Showroom visit)')))
        AND t.created_at > $1::timestamptz AND t.created_at <= $2::timestamptz
      ORDER BY t.created_at
     ON CONFLICT DO NOTHING`, [iso(floor), iso(now), cfg.reps]);
}

/** A versioned update: true only for the one caller who got there first. */
export async function change(item, set) {
  const keys = Object.keys(set);
  const { rows } = await query(
    `UPDATE flow_lead_items SET ${keys.map((k, i) => `${k} = $${i + 3}`).join(', ')}, version = version + 1
      WHERE id = $1 AND version = $2 RETURNING *`, [item.id, item.version, ...keys.map((k) => set[k])]);
  if (!rows[0]) return false;
  Object.assign(item, rows[0]);
  return true;
}

export const event = (itemId, rep, type, { detail = null, minutes = null, now = nowDate() } = {}) => query(
  'INSERT INTO flow_lead_events (item_id, rep, type, detail, minutes, at) VALUES ($1,$2,$3,$4,$5,$6)',
  [itemId, rep, type, detail, minutes == null ? null : Math.max(0, Math.round(minutes * 10) / 10), iso(now)]);

const mins = (from, to) => (from ? (new Date(to) - new Date(from)) / 60000 : null);

/** Keep the queue honest about what happened on other screens. */
async function reconcile(cfg, now) {
  const { rows } = await query(
    `SELECT i.*, l.stage AS lead_stage, lower(l.owner_email) AS lead_owner, t.done_at AS task_done, a.id AS act_id, a.outcome AS act_outcome, lower(a.by_email) AS act_by
       FROM flow_lead_items i
       LEFT JOIN leads l ON i.kind = 'lead' AND l.id = i.ref
       LEFT JOIN customer_tasks t ON i.kind = 'task' AND t.id = i.ref
       LEFT JOIN LATERAL (SELECT id, outcome, by_email FROM lead_activities x
              WHERE i.kind = 'lead' AND x.lead_id = i.ref AND x.id > i.seen_activity_id AND x.kind = ANY($1::text[])
              ORDER BY x.id DESC LIMIT 1) a ON true
      WHERE i.closed_at IS NULL`, [TOUCH]);
  for (const r of rows) {
    const gone = r.kind === 'lead' ? (!r.lead_stage || ['lost', 'won'].includes(r.lead_stage)) : (r.task_done != null);
    if (gone) { await change(r, { state: 'done', closed_at: iso(now), result: r.result || 'closed elsewhere' }); continue; }
    if (r.act_id) {
      // Somebody logged the call in the Sales Hub instead of tapping here.
      const by = r.act_by || r.assigned_to;
      const took = r.tapped_at ? null : mins(r.clock_at, now);
      if (r.state !== 'calling' && took != null) await event(r.id, by, 'tapped', { minutes: took, now });
      if (['no_answer', 'voicemail'].includes(r.act_outcome)) {
        await noAnswer(r, by, now, { seen: r.act_id });
      } else if (await change(r, { state: 'done', closed_at: iso(now), result: 'logged in the Sales Hub', result_at: iso(now), seen_activity_id: r.act_id })) {
        await event(r.id, by, 'result', { detail: r.act_outcome === 'not_interested' ? 'not_interested' : 'reached', now });
      }
      continue;
    }
    // An admin moved the lead to somebody else on the Team page: follow that.
    if (r.kind === 'lead' && r.lead_owner && r.assigned_to && r.lead_owner !== r.assigned_to) {
      if (cfg.reps.includes(r.lead_owner)) await change(r, { assigned_to: r.lead_owner, clock_at: iso(now) });
      else await change(r, { state: 'done', closed_at: iso(now), result: 'moved by the office' });
    }
  }
}

// ── who gets it ──────────────────────────────────────────────────────────────

async function load() {
  const { rows } = await query(
    `SELECT assigned_to AS rep, count(*)::int AS n FROM flow_lead_items
      WHERE closed_at IS NULL AND state IN ('waiting','calling') AND assigned_to IS NOT NULL GROUP BY 1`);
  return Object.fromEntries(rows.map((r) => [r.rep, r.n]));
}

/** Put the lead on a rep: the queue row, and the ownership on the lead or task itself. */
async function give(item, rep, now, { clock = true } = {}) {
  if (!(await change(item, { assigned_to: rep, clock_at: clock ? iso(now) : null }))) return false;
  if (item.kind === 'lead') {
    await query(`UPDATE leads SET owner_email = $2, assigned_by = 'call-queue', assigned_at = $3, accepted_at = $3, updated_at = now() WHERE id = $1`, [item.ref, rep, iso(now)]);
  } else {
    await query('UPDATE customer_tasks SET owner_email = $2 WHERE id = $1', [item.ref, rep]);
  }
  await event(item.id, rep, 'assigned', { now });
  return true;
}

function choose(item, states, counts, cfg) {
  const free = states.filter((r) => r.available && (counts[r.email] || 0) < MAX_WAITING);
  const fresh = free.filter((r) => !item.missed_by.includes(r.email));
  const pool = fresh.length ? fresh : free;
  // Whoever "has the phone" takes the phone calls.
  const holder = item.source === 'phone' && cfg.holder && pool.find((r) => r.email === cfg.holder.email);
  if (holder) return holder.email;
  return [...pool].sort((a, b) => (counts[a.email] || 0) - (counts[b.email] || 0) || cfg.reps.indexOf(a.email) - cfg.reps.indexOf(b.email))[0]?.email || null;
}

async function alertOwner(item, why, now) {
  if (!(await isOn(SW.owner_alert))) return false;
  const { rows } = await query('UPDATE flow_lead_items SET owner_alerted_at = $2 WHERE id = $1 AND owner_alerted_at IS NULL RETURNING id', [item.id, iso(now)]);
  if (!rows[0]) return false;
  const r = await send.owner(`Lead not called: ${item.name || 'no name'} ${formatPhone(item.phone_key)} - ${why}.`).catch(() => ({ ok: false }));
  return !!r?.ok;
}

async function textReps(given) {
  if (!(await isOn(SW.rep_text))) return;
  const { SITE_URL } = await import('./site');
  for (const [rep, items] of Object.entries(given)) {
    const names = items.slice(0, 3).map((i) => i.name || formatPhone(i.phone_key)).join(', ');
    const body = `Call now: ${names}${items.length > 3 ? ` and ${items.length - 3} more` : ''}. ${SITE_URL}/admin/flow-leads`;
    await send.staff(rep, body, items[0].id).catch((e) => console.error('flow-leads rep text failed', e?.message || e));
  }
}

/**
 * One pass of the queue. Safe to run as often as you like: the cron runs it, and so does every rep screen.
 */
export async function runClock({ now = nowDate() } = {}) {
  const out = { enrolled: 0, assigned: 0, passed: 0, missed: 0, owner: 0 };
  if (!hasDb()) return { skipped: 'no database' };
  if (!(await isOn(SW.clock))) return { skipped: 'switched off' };
  const cfg = await getConfig();
  if (!cfg.reps.length) return { skipped: 'no reps set' };
  const before = (await query('SELECT count(*)::int AS n FROM flow_lead_items')).rows[0].n;
  await enroll(cfg, now);
  out.enrolled = (await query('SELECT count(*)::int AS n FROM flow_lead_items')).rows[0].n - before;
  await reconcile(cfg, now);

  // Retries that have come due start a fresh clock.
  await query(
    `UPDATE flow_lead_items SET state = 'waiting', clock_at = $1::timestamptz, misses = 0, missed_by = '{}', tapped_at = NULL,
            retry_at = NULL, owner_alerted_at = NULL, version = version + 1
      WHERE state = 'retry' AND closed_at IS NULL AND retry_at <= $1::timestamptz`, [iso(now)]);

  // A tap with no result for four hours goes back on the card, so it cannot sit with somebody who went home.
  await query(
    `UPDATE flow_lead_items SET state = 'waiting', clock_at = NULL, tapped_at = NULL, version = version + 1
      WHERE state = 'calling' AND closed_at IS NULL AND tapped_at < $1::timestamptz - interval '4 hours'`, [iso(now)]);

  if (!isOpen(now)) return out;
  const open = (await query(
    `SELECT ((($1::timestamptz AT TIME ZONE 'America/Toronto')::date + make_time($2, 0, 0)) AT TIME ZONE 'America/Toronto') AS at`,
    [iso(now), OPEN_HOUR])).rows[0].at;
  const states = await repStates(cfg, now);
  const byEmail = Object.fromEntries(states.map((r) => [r.email, r]));
  const counts = await load();
  const given = {};
  const landed = (rep, item) => { (given[rep] = given[rep] || []).push(item); };
  const weekday = new Date(`${torontoToday(now)}T12:00:00Z`).getUTCDay();
  const backup = cfg.backups[String(weekday)] || null;

  const { rows: waiting } = await query(
    `SELECT * FROM flow_lead_items WHERE state = 'waiting' AND closed_at IS NULL ORDER BY hot DESC, value DESC NULLS LAST, lead_created_at, id`);

  for (const item of waiting) {
    const rep = item.assigned_to;
    const who = rep ? byEmail[rep] : null;
    // Already missed twice: it stays where it is, red, until somebody calls (or its rep leaves).
    if (rep && item.misses >= 2 && (who?.available || rep === backup)) continue;
    if (rep) {
      // The rep left, or went on a break: move it on without counting a miss against them.
      if (rep !== backup && !who?.available) {
        counts[rep] = (counts[rep] || 1) - 1;
        await change(item, { assigned_to: null, clock_at: null });
      } else {
        // The clock starts when the shop opens, not the night before.
        if (!item.clock_at || new Date(item.clock_at) < new Date(open)) { await give(item, rep, now) && landed(rep, item); continue; }
        if (mins(item.clock_at, now) < cfg.minutes) continue;
        const missed_by = [...new Set([...item.missed_by, rep])];
        const misses = item.misses + 1;
        const other = misses < 2 ? choose({ ...item, missed_by }, states.filter((r) => r.email !== rep), counts, cfg) : null;
        if (!(await change(item, { misses, missed_by, clock_at: iso(now) }))) continue;
        await event(item.id, rep, 'missed', { minutes: cfg.minutes, now });
        out.missed++;
        if (other && (await give(item, other, now))) {
          counts[rep]--; counts[other] = (counts[other] || 0) + 1;
          landed(other, item);
          out.passed++;
        }
        if (misses >= 2 && (await alertOwner(item, missed_by.length > 1 ? 'both reps missed it' : 'missed twice and no other rep is free', now))) out.owner++;
        continue;
      }
    }
    let next = choose(item, states, counts, cfg);
    // Nobody is on: today's backup gets it, clocked in or not.
    if (!next && backup && !states.some((r) => r.available) && (counts[backup] || 0) < MAX_WAITING) next = backup;
    if (next) {
      if (await give(item, next, now)) { counts[next] = (counts[next] || 0) + 1; landed(next, item); out.assigned++; }
    } else if (!states.some((r) => r.clockedIn) && mins(Math.max(new Date(item.lead_created_at), new Date(open)), now) >= cfg.minutes * 2) {
      if (await alertOwner(item, 'no rep is clocked in', now)) out.owner++;
    }
  }
  await textReps(given);
  return out;
}

// ── customer texts ───────────────────────────────────────────────────────────

export const claim = async (itemId, kind, body, now = nowDate()) => (await query(
  'INSERT INTO flow_lead_texts (item_id, kind, body, at) VALUES ($1,$2,$3,$4) ON CONFLICT (item_id, kind) DO NOTHING RETURNING item_id',
  [itemId, kind, body || null, iso(now)])).rows.length > 0;

/** One text to the client on a queue row. Never twice for the same `kind`. Returns why it did not go. */
export async function textClient(item, sw, kind, body, { now = nowDate() } = {}) {
  if (!(await isOn(sw))) return { ok: false, reason: 'That text is switched off.' };
  if (!textingHours(now)) return { ok: false, reason: 'Texts go out between 9am and 8pm.' };
  const to = phoneKey(item.phone_key);
  if (!to) return { ok: false, reason: 'No phone number.' };
  const { textBlocked } = await import('./manager-auto-plans');
  if (await textBlocked(to)) return { ok: false, reason: 'They have opted out of texts.' };
  if (!(await claim(item.id, kind, body, now))) return { ok: false, reason: 'Already sent.' };
  const r = await send.sms(to, body).catch((e) => ({ ok: false, error: e?.message }));
  if (r?.ok) { await query(`UPDATE flow_lead_texts SET status = 'sent' WHERE item_id = $1 AND kind = $2`, [item.id, kind]); return { ok: true }; }
  if (r?.skipped) await query('DELETE FROM flow_lead_texts WHERE item_id = $1 AND kind = $2', [item.id, kind]);
  else await query(`UPDATE flow_lead_texts SET status = 'failed' WHERE item_id = $1 AND kind = $2`, [item.id, kind]);
  return { ok: false, reason: 'The text did not send.' };
}

const STOP = ' Reply STOP to opt out.';

/** "John will call you by 2:40pm." Only people who enquired after the switch went on. */
async function ackPass({ now, cap = 10 }) {
  if (!(await isOn(SW.ack)) || !textingHours(now)) return 0;
  const since = await onSince(SW.ack.key);
  if (!since) return 0;
  // The older generic "someone will call you" text is the same message: never send both.
  const auto = (await getSetting('manager_auto', null)) || {};
  if (auto.lead_reply?.on === true) return 0;
  const cfg = await getConfig();
  const { rows } = await query(
    `SELECT i.* FROM flow_lead_items i
      WHERE i.closed_at IS NULL AND i.kind = 'lead' AND i.attempts = 0 AND i.tapped_at IS NULL AND i.source <> 'phone'
        AND i.lead_created_at >= $1::timestamptz AND i.lead_created_at > $2::timestamptz - interval '12 hours'
        AND NOT EXISTS (SELECT 1 FROM flow_lead_texts t WHERE t.item_id = i.id AND t.kind = 'ack')
      ORDER BY i.lead_created_at LIMIT $3`, [since, iso(now), cap]);
  const states = await repStates(cfg, now);
  let sent = 0;
  for (const item of rows) {
    const who = states.find((r) => r.email === item.assigned_to);
    let by; let text;
    if (isOpen(now) && who) { by = new Date(+now + cfg.minutes * 60_000); text = `${firstName(who.name)} will call you by ${clockText(by)}`; }
    else {
      by = null;
      const h = torontoHour(now);
      text = `our team will call you ${h < OPEN_HOUR ? 'today' : h >= CLOSE_HOUR ? 'tomorrow' : 'shortly'}${h < OPEN_HOUR || h >= CLOSE_HOUR ? ' by 11am' : ''}`;
    }
    const side = (await query('SELECT side FROM leads WHERE id = $1', [item.ref])).rows[0]?.side;
    const brand = side === 'rs' ? 'RS Solutions' : 'Bargain Bay';
    const r = await textClient(item, SW.ack, 'ack', `${brand}: hi ${firstName(item.name)}, we got your message. ${text[0].toUpperCase()}${text.slice(1)}. Or reach us at ${SALES_PHONE}.${STOP}`, { now });
    if (r.ok) { sent++; if (by) await query('UPDATE flow_lead_items SET promised_by = $2 WHERE id = $1', [item.id, iso(by)]); }
  }
  return sent;
}

/** Call this the moment a lead is created, so it is assigned and answered within the minute. */
export async function onNewLead() {
  try {
    const now = nowDate();
    await runClock({ now });
    await ackPass({ now });
  } catch (e) { console.error('flow-leads onNewLead failed', e?.message || e); }
}

// ── after a call ─────────────────────────────────────────────────────────────

/** Toronto wall clock -> instant, on the day `addDays` after `now`. */
async function torontoAt(now, addDays, hour) {
  const { rows } = await query(
    `SELECT ((($1::timestamptz AT TIME ZONE 'America/Toronto')::date + $2::int + make_time($3, 0, 0)) AT TIME ZONE 'America/Toronto') AS at`,
    [iso(now), addDays, hour]);
  return new Date(rows[0].at);
}

/** First miss: two hours later. After that: next morning. Never outside opening hours. */
export async function nextTry(attempts, now) {
  if (attempts <= 1) {
    const later = new Date(+now + 2 * 3600_000);
    const h = torontoHour(later);
    const sameDay = torontoToday(later) === torontoToday(now);
    if (sameDay && h >= OPEN_HOUR && h < CLOSE_HOUR) return later;
    return torontoAt(now, sameDay && h < OPEN_HOUR ? 0 : 1, OPEN_HOUR);
  }
  return torontoAt(now, 1, OPEN_HOUR);
}

/** The third silence closes it; before that it books the next try by itself. */
export async function noAnswer(item, rep, now, { seen = null } = {}) {
  const attempts = item.attempts + 1;
  const extra = seen ? { seen_activity_id: seen } : {};
  if (attempts >= MAX_TRIES) {
    if (!(await change(item, { state: 'done', attempts, closed_at: iso(now), result: 'no answer, closed', result_at: iso(now), ...extra }))) return null;
    if (item.kind === 'lead') await query(`UPDATE leads SET stage = 'lost', lost_reason = 'no_response', updated_at = now() WHERE id = $1 AND stage NOT IN ('won','lost')`, [item.ref]);
    else await query(`UPDATE customer_tasks SET done_at = now(), done_by = $2, outcome = 'No answer after three tries' WHERE id = $1 AND done_at IS NULL`, [item.ref, rep]);
    await event(item.id, rep, 'result', { detail: 'no_answer', now });
    const text = await textClient(item, SW.closing, 'closing', `Bargain Bay: hi ${firstName(item.name)}, we tried you a few times and will leave it with you. When you are ready, call or text ${SALES_PHONE}. Thank you.${STOP}`, { now });
    return { closed: true, attempts, texted: text.ok };
  }
  const retry = await nextTry(attempts, now);
  if (!(await change(item, { state: 'retry', attempts, retry_at: iso(retry), clock_at: null, result: 'no answer', result_at: iso(now), ...extra }))) return null;
  if (item.kind === 'task') await query(`UPDATE customer_tasks SET due_on = ($2::timestamptz AT TIME ZONE 'America/Toronto')::date WHERE id = $1`, [item.ref, iso(retry)]);
  else await query(`UPDATE leads SET next_step_at = ($2::timestamptz AT TIME ZONE 'America/Toronto')::date, next_step = 'Call again (no answer)' WHERE id = $1`, [item.ref, iso(retry)]);
  await event(item.id, rep, 'result', { detail: 'no_answer', now });
  const when = torontoToday(retry) === torontoToday(now) ? `around ${clockText(retry)}` : 'tomorrow morning';
  const text = await textClient(item, SW.no_answer, `no_answer:${attempts}`, `Bargain Bay: hi ${firstName(item.name)}, we just tried to call you. We will try again ${when}, or reach us any time at ${SALES_PHONE}.${STOP}`, { now });
  return { closed: false, attempts, retryAt: iso(retry), texted: text.ok };
}

// ── the 10-minute job ────────────────────────────────────────────────────────

// Anything that asks somebody to ring a person carries the number to ring.
const who = (r) => `${r.name || 'No name'} ${r.phone_key ? formatPhone(r.phone_key) : '(no number)'}`;

async function teamPosts(now) {
  if (!(await isOn(SW.team_post)) || !isOpen(now)) return 0;
  const { rows } = await query(
    `UPDATE flow_lead_items SET team_posted_at = $1::timestamptz
      WHERE closed_at IS NULL AND state = 'waiting' AND attempts = 0 AND tapped_at IS NULL AND team_posted_at IS NULL
        AND lead_created_at < $1::timestamptz - interval '4 hours'
      RETURNING name, assigned_to, phone_key`, [iso(now)]);
  if (rows.length) {
    await send.team({ kind: 'sales', handoff: true, title: `${rows.length} lead${rows.length === 1 ? '' : 's'} not called after 4 hours`,
      lines: rows.slice(0, 10).map((r) => `${who(r)} - with ${r.assigned_to || 'nobody'}`) });
  }
  return rows.length;
}

async function huddle(now) {
  if (!(await isOn(SW.huddle)) || torontoHour(now) !== OPEN_HOUR) return false;
  const { rows } = await query(
    `SELECT name, phone_key, assigned_to, attempts, state, misses FROM flow_lead_items WHERE closed_at IS NULL ORDER BY lead_created_at LIMIT 40`);
  if (!rows.length || !(await claim(0, `huddle:${torontoToday(now)}`, null, now))) return false;
  const why = (r) => (r.misses >= 2 ? 'missed twice' : r.state === 'retry' ? `no answer ${r.attempts}x, trying again` : r.attempts ? 'due for another try' : 'not called yet');
  await send.team({ kind: 'sales', handoff: false, title: `Today's calls: ${rows.length} waiting`,
    lines: rows.slice(0, 15).map((r) => `${who(r)} - ${r.assigned_to ? r.assigned_to.split('@')[0] : 'nobody'} - ${why(r)}`) });
  return true;
}

export async function cronTick({ now = nowDate() } = {}) {
  if (!hasDb()) return { skipped: 'no database' };
  const out = {};
  const step = async (key, fn) => { try { out[key] = await fn(); } catch (e) { console.error(`flow-leads ${key} failed`, e?.message || e); out[key] = { error: e?.message || 'failed' }; } };
  await step('clock', () => runClock({ now }));
  await step('acks', () => ackPass({ now }));
  await step('teamPosts', () => teamPosts(now));
  await step('huddle', () => huddle(now));
  return out;
}

// ── how fast is each rep ─────────────────────────────────────────────────────

export async function repStats({ now = nowDate(), days = 7 } = {}) {
  const from = iso(+now - days * 86400_000);
  const { rows: ev } = await query(
    `SELECT e.rep, e.type, e.detail, e.minutes::float AS minutes, e.item_id, e.at, i.phone_key
       FROM flow_lead_events e LEFT JOIN flow_lead_items i ON i.id = e.item_id
      WHERE e.at > $1::timestamptz AND e.at <= $2::timestamptz AND e.rep IS NOT NULL`, [from, iso(now)]);
  const { rows: orders } = await query(
    `SELECT phone, created_at FROM orders WHERE created_at > $1::timestamptz AND status <> 'cancelled' AND phone IS NOT NULL`, [from]).catch(() => ({ rows: [] }));
  const bought = orders.map((o) => ({ key: phoneKey(o.phone), at: new Date(o.at || o.created_at) }));
  const reps = {};
  for (const e of ev) {
    const r = reps[e.rep] || (reps[e.rep] = { rep: e.rep, times: [], assigned: new Set(), called: new Set(), reached: new Set(), sold: new Set(), missed: 0, within15: 0 });
    if (e.type === 'assigned') r.assigned.add(e.item_id);
    if (e.type === 'missed') r.missed++;
    if (e.type === 'tapped') {
      r.called.add(e.item_id);
      if (e.minutes != null) { r.times.push(e.minutes); if (e.minutes <= 15) r.within15++; }
      if (bought.some((o) => o.key && o.key === e.phone_key && o.at >= new Date(e.at))) r.sold.add(e.item_id);
    }
    if (e.type === 'result' && ['reached', 'booked', 'bought', 'not_interested'].includes(e.detail)) r.reached.add(e.item_id);
    if (e.type === 'result' && e.detail === 'bought') r.sold.add(e.item_id);
  }
  return Object.values(reps).map((r) => ({
    rep: r.rep, leads: r.assigned.size, called: r.called.size, missed: r.missed, within15: r.within15,
    avgMinutes: r.times.length ? Math.round(r.times.reduce((a, b) => a + b, 0) / r.times.length) : null,
    contactRate: r.called.size ? Math.round((r.reached.size / r.called.size) * 100) : null,
    sales: r.sold.size
  })).sort((a, b) => (a.avgMinutes ?? 1e9) - (b.avgMinutes ?? 1e9) || b.called - a.called);
}

export async function reportSections({ now = nowDate(), days = 1 } = {}) {
  if (!hasDb()) return [];
  const out = [];
  const short = (e) => String(e).split('@')[0];
  try {
    const stats = await repStats({ now, days: Math.max(1, days) });
    if (stats.length) {
      out.push({ title: 'Callback speed', lines: stats.map((s) =>
        `${short(s.rep)}: ${s.avgMinutes == null ? 'no calls' : `${s.avgMinutes} min average`}, ${s.called} of ${s.leads} called, ${s.within15} within 15 min, ${s.missed} missed, ${s.sales} sale${s.sales === 1 ? '' : 's'}`) });
    }
    const { rows } = await query(
      `SELECT name, assigned_to, floor(extract(epoch FROM ($1::timestamptz - lead_created_at)) / 3600)::int AS hours
         FROM flow_lead_items WHERE closed_at IS NULL AND state = 'waiting' AND tapped_at IS NULL AND attempts = 0
           AND lead_created_at < $1::timestamptz - interval '1 hour' ORDER BY lead_created_at LIMIT 10`, [iso(now)]);
    if (rows.length) out.push({ title: 'Waiting over an hour', lines: rows.map((r) => `${r.name || 'No name'}: ${r.hours}h, ${r.assigned_to ? short(r.assigned_to) : 'nobody'}`) });
    // Over a week or more: one missed lead per rep to talk through, the dearest first.
    if (days >= 7) {
      const { rows: missed } = await query(
        `SELECT DISTINCT ON (e.rep) e.rep, i.name, i.value::float AS value, i.result
           FROM flow_lead_events e JOIN flow_lead_items i ON i.id = e.item_id
          WHERE e.type = 'missed' AND e.at > $1::timestamptz ORDER BY e.rep, i.value DESC NULLS LAST, e.at DESC`, [iso(+now - days * 86400_000)]);
      if (missed.length) out.push({ title: 'One missed lead each to talk through', lines: missed.map((m) =>
        `${short(m.rep)}: ${m.name || 'No name'}${m.value ? `, about $${Math.round(m.value)}` : ''}${m.result ? `, ended: ${m.result}` : ', still open'}`) });
    }
  } catch (e) { console.error('flow-leads report failed', e?.message || e); }
  return out;
}

// The screen's actions live beside the card that draws them.
export { ACTIONS, clockoutBlockers } from './flow-leads-screen';
