// Seeing it without chasing anyone (ideas 353, 360, 376, 381-398).
import { query } from './db';
import { phoneKey, torontoToday, money, formatPhone } from './constants';
import { ensureJobSchema } from './jobs';
import { soundsAngry } from './manager-auto-rules';
import { faultOf } from './rx-service';
import { SW, rows, config, saveConfig, clip, hour, weekday, addDays, textOwner, textStaff } from './flow-office-common';
import { isOn } from './flow-switches';
import { stopsOn, unanswered } from './flow-office-dispatch';
import { KINDS } from './flow-office-cases';

const DAY = 86400000;
const inDays = (col) => `(${col} AT TIME ZONE 'America/Toronto')::date >= $1::date AND (${col} AT TIME ZONE 'America/Toronto')::date < $2::date`;
const soft = async (p, fallback = []) => { try { return await p; } catch (e) { console.error('flow-office numbers', e.message); return fallback; } };
const range = (now, days) => [addDays(torontoToday(now), -days), addDays(torontoToday(now), 1)];
const mondayOf = (day) => addDays(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));

/** How fast each rep got to a new lead, against what they sold. */
export async function callbackSpeed(from, to) {
  const reps = await soft(rows(
    `SELECT lower(l.owner_email) AS email, count(*)::int AS leads, count(l.first_touch_at)::int AS touched,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (l.first_touch_at - l.created_at)) / 60) AS minutes
       FROM leads l WHERE l.owner_email IS NOT NULL AND ${inDays('l.created_at')} GROUP BY 1 ORDER BY 1`, [from, to]));
  return Promise.all(reps.map(async (r) => {
    const [u] = await soft(rows('SELECT name FROM employees WHERE lower(email) = $1 UNION ALL SELECT name FROM users WHERE lower(email) = $1', [r.email]));
    const [s] = u?.name ? await soft(rows(
      `SELECT count(*)::int AS n, coalesce(sum(subtotal),0)::float AS total FROM orders
        WHERE lower(sales_rep) = lower($3) AND status NOT IN ('pending_payment','cancelled','refunded') AND ${inDays('created_at')}`, [from, to, u.name])) : [];
    return { ...r, name: u?.name || r.email, minutes: r.minutes == null ? null : Math.round(r.minutes), sales: s?.n || 0, revenue: s?.total || 0 };
  }));
}

/** On time, times recorded and stops per shift hour, per crew. */
export async function crews(from, to) {
  await ensureJobSchema();
  const list = await soft(rows(
    `SELECT j.driver_id AS id, COALESCE(u.name, u.email) AS name, lower(u.email) AS email,
            count(*)::int AS stops,
            count(*) FILTER (WHERE j.time_in IS NOT NULL AND j.window_end IS NOT NULL)::int AS timed,
            count(*) FILTER (WHERE j.time_in > ((j.job_date + j.window_end) AT TIME ZONE 'America/Toronto'))::int AS late,
            count(*) FILTER (WHERE j.time_in IS NOT NULL AND j.time_out IS NOT NULL)::int AS recorded
       FROM jobs j JOIN users u ON u.id = j.driver_id
      WHERE j.status IN ('done','failed') AND j.job_date >= $1::date AND j.job_date < $2::date GROUP BY 1,2,3 ORDER BY 2`, [from, to]));
  const hours = await soft(rows(
    `SELECT user_id AS id, sum(extract(epoch FROM (ended_at - started_at)) / 3600)::float AS h FROM driver_shifts
      WHERE driving AND ended_at IS NOT NULL AND ended_at - started_at < interval '16 hours' AND ${inDays('started_at')} GROUP BY 1`, [from, to]));
  return list.map((c) => {
    const h = hours.find((x) => x.id === c.id)?.h || 0;
    return { ...c, onTimePct: c.timed ? Math.round(100 * (c.timed - c.late) / c.timed) : null,
      timesPct: c.stops ? Math.round(100 * c.recorded / c.stops) : null, perHour: h >= 1 ? Math.round(100 * c.stops / h) / 100 : null };
  });
}

export async function missedCost(from, to) {
  const cfg = await config();
  const [l] = await soft(rows(
    `SELECT count(*)::int AS n FROM leads WHERE ${inDays('created_at')}
        AND (first_touch_at IS NULL OR first_touch_at - created_at > make_interval(mins => $3::int))`, [from, to, cfg.targets.callbackMinutes]), [{ n: 0 }]);
  const late = (await crews(from, to)).reduce((t, c) => t + c.late, 0);
  return { missedLeads: l.n, lateStops: late, leadCost: cfg.missedLeadCost, lateCost: cfg.lateStopCost,
    dollars: l.n * cfg.missedLeadCost + late * cfg.lateStopCost, set: cfg.missedLeadCost > 0 || cfg.lateStopCost > 0 };
}

export async function overdueCount(now) {
  const [c] = await soft(rows("SELECT count(*)::int AS n FROM flow_cases WHERE status <> 'closed' AND (next_date IS NULL OR next_date < $1::date)", [torontoToday(now)]), [{ n: 0 }]);
  return c.n;
}

// ---------------------------------------------------------------- written standards
export async function standards({ now = new Date(), days = 7 } = {}) {
  const { targets } = await config();
  const [from, to] = range(now, days);
  const reps = await callbackSpeed(from, to);
  const drivers = await crews(from, to);
  const person = (name, email, value, sample, ok) => ({ name, email, value, sample, ok: sample ? ok : null });
  return [
    { key: 'callback', role: 'rep', text: `Call every new lead within ${targets.callbackMinutes} minutes.`, unit: 'min (middle)',
      people: reps.map((r) => person(r.name, r.email, r.minutes, r.leads, r.minutes != null && r.minutes <= targets.callbackMinutes)) },
    { key: 'no_waiting', role: 'rep', text: 'No lead is left uncontacted at the end of the week.', unit: 'uncontacted',
      people: reps.map((r) => person(r.name, r.email, r.leads - r.touched, r.leads, r.leads - r.touched <= targets.leadsWaiting)) },
    { key: 'on_time', role: 'crew', text: `Arrive inside the promised window on ${targets.onTimePct}% of stops.`, unit: '% on time',
      people: drivers.map((d) => person(d.name, d.email, d.onTimePct, d.timed, d.onTimePct >= targets.onTimePct)) },
    { key: 'times', role: 'crew', text: `Tap arrive and done, so ${targets.timesPct}% of stops have both times.`, unit: '% with times',
      people: drivers.map((d) => person(d.name, d.email, d.timesPct, d.stops, d.timesPct >= targets.timesPct)) }
  ];
}

/** Monday: a warning for two misses in a row (for the owner to decide), praise for a clean week. */
export async function weekly({ now = new Date() } = {}) {
  const today = torontoToday(now);
  if (weekday(today) !== 'Mon' || hour(now) < 8) return { warnings: 0, praised: 0 };
  const week = mondayOf(today);
  const at = (d) => new Date(`${d}T12:00:00Z`);
  const thisWeek = await standards({ now: at(addDays(week, -1)), days: 6 });
  const before = await standards({ now: at(addDays(week, -8)), days: 6 });
  let warnings = 0;
  const clean = new Map();
  for (const s of thisWeek) {
    for (const p of s.people.filter((x) => x.ok !== null)) {
      clean.set(p.name, (clean.get(p.name) ?? true) && p.ok);
      const prev = before.find((b) => b.key === s.key)?.people.find((x) => x.email === p.email);
      if (p.ok || prev?.ok !== false) continue;
      const r = await query('INSERT INTO flow_office_warnings (who, standard, week, detail) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id',
        [p.name, s.key, week, `${s.text} Missed two weeks running: ${prev.value} then ${p.value} ${s.unit}.`]);
      if (r.rows[0]) warnings++;
    }
  }
  const stars = [...clean].filter(([, ok]) => ok).map(([name]) => name);
  let praised = 0;
  if (stars.length && await isOn(SW.praise)) {
    const claim = await query("INSERT INTO flow_office_sends (key, switch_key, body, status) VALUES ($1,$2,$3,'sent') ON CONFLICT (key) DO NOTHING RETURNING key",
      [`praise:${week}`, SW.praise.key, stars.join(', ')]);
    if (claim.rows[0]) {
      const { sendMessage } = await import('./team-board');
      const r = await sendMessage({ key: 'ai:office', name: 'Office', rights: { general: { post: true } } },
        { channel: 'general', kind: 'post', title: 'Good week', body: `${stars.join(', ')} met every standard last week. Well done.` });
      if (r.ok) praised = stars.length;
    }
  }
  return { warnings, praised };
}

export async function decideWarning(body, actor) {
  if (!actor?.admin) throw new Error('Only the owner decides warnings.');
  if (!['keep', 'dismiss'].includes(body.decision)) throw new Error('Keep or dismiss.');
  await query('UPDATE flow_office_warnings SET decision = $2, decided_by = $3, decided_at = now() WHERE id = $1', [Number(body.id), body.decision, actor.email]);
  return { ok: true };
}

// ---------------------------------------------------------------- trials of a new rule
export const METRICS = { callback_minutes: 'Minutes to first contact (middle)', on_time_pct: '% of stops on time', leads_missed: 'Leads not contacted', cases_opened: 'Cases opened' };
export async function metricValue(metric, from, to) {
  if (metric === 'callback_minutes') {
    const [r] = await soft(rows(`SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (first_touch_at - created_at)) / 60) AS m FROM leads WHERE first_touch_at IS NOT NULL AND ${inDays('created_at')}`, [from, to]), [{}]);
    return r.m == null ? null : Math.round(r.m);
  }
  if (metric === 'on_time_pct') {
    const c = await crews(from, to);
    const timed = c.reduce((t, x) => t + x.timed, 0);
    return timed ? Math.round(100 * (timed - c.reduce((t, x) => t + x.late, 0)) / timed) : null;
  }
  const sql = metric === 'cases_opened'
    ? `SELECT count(*)::int AS n FROM flow_cases WHERE ${inDays('created_at')}`
    : `SELECT count(*)::int AS n FROM leads WHERE first_touch_at IS NULL AND ${inDays('created_at')}`;
  const [r] = await soft(rows(sql, [from, to]), [{ n: 0 }]);
  return r.n;
}
export async function trials({ now = new Date() } = {}) {
  return Promise.all((await config()).trials.map(async (t) => ({
    ...t, label: METRICS[t.metric],
    before: await metricValue(t.metric, addDays(t.start, -7), t.start),
    after: await metricValue(t.metric, t.start, [addDays(t.start, 7), addDays(torontoToday(now), 1)].sort()[0])
  })));
}
export async function addTrial(body, actor, { now = new Date() } = {}) {
  if (!actor?.admin) throw new Error('Only the owner starts a trial.');
  const name = clip(body.name, 100);
  if (!name || !METRICS[body.metric]) throw new Error('Name the rule and pick the number it should move.');
  const cfg = await config();
  await saveConfig({ trials: [...cfg.trials, { name, metric: body.metric, start: torontoToday(now) }].slice(-10) });
  return { ok: true };
}

// ---------------------------------------------------------------- what clients complain about
export async function complaints(from, to) {
  const list = await soft(rows(
    `SELECT f.kind, f.detail, f.sku, p.make, p.model, c.vendor FROM flow_cases f
       LEFT JOIN products p ON p.sku = COALESCE(f.sku, (SELECT oi.sku FROM order_items oi WHERE oi.order_id = f.order_id AND oi.sku IS NOT NULL ORDER BY oi.id LIMIT 1))
       LEFT JOIN consignment_units c ON c.sku = p.sku WHERE ${inDays('f.created_at')}`, [from, to]));
  const top = (key, n = 3) => Object.entries(list.reduce((t, r) => { const k = key(r); if (k) t[k] = (t[k] || 0) + 1; return t; }, {}))
    .sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k}: ${v}`);
  return {
    total: list.length,
    causes: top((r) => `${KINDS[r.kind] || r.kind}${faultOf(r.detail) ? ` (${faultOf(r.detail)})` : ''}`),
    models: top((r) => r.model && `${r.make || ''} ${r.model}`.trim(), 8),
    suppliers: top((r) => r.vendor, 8)
  };
}

/** Automatic messages that were followed by an angry reply or a STOP within three days. */
export async function badReplies(from, to) {
  const sent = [
    ...await soft(rows(`SELECT switch_key AS kind, to_phone AS phone, at FROM flow_office_sends WHERE to_phone IS NOT NULL AND status = 'sent' AND ${inDays('at')}`, [from, to])),
    ...await soft(rows(`SELECT job AS kind, sent_to AS phone, at FROM manager_auto_sends WHERE status = 'sent' AND ${inDays('at')}`, [from, to]))
  ];
  const replies = (await soft(rows(`SELECT customer_phone AS phone, body, received_at AS at FROM client_texts WHERE ${inDays('received_at')}`, [from, to]))).filter((r) => soundsAngry(r.body));
  const stops = await soft(rows(`SELECT identity AS phone, NULL AS body, at FROM consent_events WHERE channel = 'sms' AND event = 'withdrawn' AND ${inDays('at')}`, [from, to]));
  const tally = {};
  for (const bad of [...replies, ...stops]) {
    const p = phoneKey(bad.phone);
    const before = sent.filter((s) => phoneKey(s.phone) === p && new Date(s.at) <= new Date(bad.at) && new Date(bad.at) - new Date(s.at) < 3 * DAY)
      .sort((a, b) => new Date(b.at) - new Date(a.at))[0];
    if (before) tally[before.kind] = (tally[before.kind] || 0) + 1;
  }
  return Object.entries(tally).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v}`);
}

// ---------------------------------------------------------------- did the client get told?
export async function toldClient(q) {
  const term = clip(q, 40);
  let phone = phoneKey(term);
  if (!phone && term) {
    const [o] = await soft(rows('SELECT phone FROM orders WHERE upper(order_number) = upper($1)', [term]));
    phone = phoneKey(o?.phone);
  }
  if (!phone) return { phone: null, messages: [] };
  const last10 = String(phone).replace(/\D/g, '').slice(-10);
  const same = (col) => `right(regexp_replace(coalesce(${col},''), '\\D', '', 'g'), 10) = $1`;
  const lists = await Promise.all([
    soft(rows(`SELECT at, 'We sent' AS who, body, status FROM flow_office_sends WHERE ${same('to_phone')}`, [last10])),
    soft(rows(`SELECT at, 'We sent' AS who, body, status FROM manager_auto_sends WHERE ${same('sent_to')}`, [last10])),
    soft(rows(`SELECT received_at AS at, 'Client texted' AS who, body, '' AS status FROM client_texts WHERE ${same('customer_phone')}`, [last10])),
    soft(rows(`SELECT a.at, COALESCE(a.by_name, 'Logged') || ' (' || a.kind || ')' AS who, a.body, '' AS status FROM customer_activity a JOIN customers c ON c.id = a.customer_id WHERE ${same('c.phone')}`, [last10]))
  ]);
  return { phone, messages: lists.flat().sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 40) };
}

// ---------------------------------------------------------------- the 2pm text and the duty list
export async function misses({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const [w] = await soft(rows(
    `SELECT count(*)::int AS n FROM leads WHERE stage = 'new' AND first_touch_at IS NULL
        AND created_at < $1::timestamptz - interval '1 hour' AND created_at > $1::timestamptz - interval '14 days'`, [now.toISOString()]), [{ n: 0 }]);
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  const risk = (await stopsOn(today)).filter((s) => !['done', 'failed', 'arrived'].includes(s.status)
    && (!s.driver_id || !s.a || (s.b && s.b.slice(0, 5) < clock)));
  return { leads: w.n, stops: risk.length, cases: await overdueCount(now), stopNumbers: risk.map((s) => s.job_number) };
}

export async function numbersTick({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const h = hour(now);
  const out = { twoPm: 'no', duty: 'no' };
  if (h >= 14 && h < 16) {
    const m = await misses({ now });
    if (m.leads || m.stops || m.cases) {
      const parts = [m.leads && `${m.leads} lead${m.leads > 1 ? 's' : ''} waiting`, m.stops && `${m.stops} deliver${m.stops > 1 ? 'ies' : 'y'} at risk (${m.stopNumbers.slice(0, 5).join(', ')})`, m.cases && `${m.cases} case${m.cases > 1 ? 's' : ''} overdue`].filter(Boolean);
      out.twoPm = await textOwner({ sw: SW.twoPm, key: `2pm:${today}`, body: `Bargain Bay 2pm: ${parts.join(', ')}. /admin/flow-office` });
    }
  }
  if (h >= 9 && h < 12) {
    const email = (await config()).duty[weekday(today)];
    const waiting = email ? await unanswered({ now }) : [];
    if (waiting.length) out.duty = await textStaff({ sw: SW.dutyList, key: `duty:${today}`, email, body: clip(`You are on "no client left waiting" today. ${waiting.length} waiting: ${waiting.slice(0, 6).join(' | ')}`, 1000) });
  }
  return { ...out, ...await weekly({ now }) };
}

export async function numbers({ now = new Date(), days = 7 } = {}) {
  const [from, to] = range(now, days);
  const month = range(now, 30);
  return {
    days, reps: await callbackSpeed(from, to), crews: await crews(from, to), cost: await missedCost(from, to),
    standards: await standards({ now, days }), trials: await trials({ now }), metrics: METRICS,
    complaints: await complaints(...month), badReplies: await badReplies(...month),
    warnings: await rows('SELECT id, who, detail, week::text AS week, decision FROM flow_office_warnings ORDER BY (decision IS NULL) DESC, id DESC LIMIT 30'),
    config: await config()
  };
}

export async function reportSections({ now = new Date(), days = 1 } = {}) {
  const [from, to] = range(now, days);
  const out = [];
  const add = (title, lines) => { if (lines.length) out.push({ title, lines }); };
  add('Cases past their date', (await soft(rows("SELECT name, phone, detail, owner_email FROM flow_cases WHERE status <> 'closed' AND (next_date IS NULL OR next_date < $1::date) ORDER BY id LIMIT 15", [torontoToday(now)])))
    .map((c) => `${c.name || formatPhone(c.phone)}: ${clip(c.detail, 100)} (${c.owner_email || 'no owner'})`));
  add('Warnings waiting for your decision', (await soft(rows('SELECT who, detail FROM flow_office_warnings WHERE decision IS NULL ORDER BY id DESC LIMIT 10'))).map((w) => `${w.who}: ${w.detail}`));
  if (days >= 7) {
    add('Callback speed per rep', (await callbackSpeed(from, to)).map((r) => `${r.name}: ${r.minutes == null ? 'not measured' : `${r.minutes} min`}, ${r.leads - r.touched} of ${r.leads} not contacted, ${r.sales} sales ${money(r.revenue)}`));
    add('On time per crew', (await crews(from, to)).map((c) => `${c.name}: ${c.onTimePct == null ? 'not measured' : `${c.onTimePct}% on time`}, ${c.perHour ?? '?'} stops an hour`));
    const cost = await missedCost(from, to);
    if (cost.set) add('Cost of missed and late contact (your figures)', [`${cost.missedLeads} leads missed, ${cost.lateStops} stops late: about ${money(cost.dollars)}`]);
    const c = await complaints(...range(now, 30));
    add('Top complaint causes, last 30 days', c.causes);
    add('Faults by model, last 30 days', c.models);
    add('Cases by consignment supplier, last 30 days', c.suppliers);
    add('Automatic messages clients replied badly to', await badReplies(...range(now, 30)));
  }
  return out;
}
