// The dispatcher's day: what is not ready, tomorrow's lock, moves, crews and close-out (ideas 361-380, 394).
import { query } from './db';
import { phoneKey, torontoToday, money, formatPhone, dispatchDesk, SALES_PHONE } from './constants';
import { ensureJobSchema, assignJob, balancesForOrders } from './jobs';
import { cashAtTheDoor } from './cash-at-the-door';
import { windowWords, firstName } from './manager-auto-rules';
import { SITE_URL } from './site';
import { SW, rows, config, saveConfig, clip, hour, weekday, niceDay, addDays, textCustomer, textStaff, emailOffice } from './flow-office-common';
import { isOn } from './flow-switches';

const CLOSED = ['done', 'failed'];
const isOpen = (s) => !CLOSED.includes(s.status);

export async function stopsOn(day) {
  await ensureJobSchema();
  const list = await rows(
    `SELECT j.id, j.job_number, j.type, j.status, j.customer_name, j.phone, j.address, j.city, j.order_id, j.client_id, j.ticket_id,
            j.driver_id, j.driver2_id, j.collect_cash, j.collect_cash_note, j.notes, j.fail_reason, j.time_in, j.time_out, j.created_at,
            j.pickup_city, j.window_start::text AS a, j.window_end::text AS b, j.job_date::text AS day,
            (j.created_at AT TIME ZONE 'America/Toronto')::date::text AS made,
            (j.time_in > ((j.job_date + j.window_end) AT TIME ZONE 'America/Toronto')) AS late,
            (SELECT count(*)::int FROM job_items i WHERE i.job_id = j.id) AS items,
            COALESCE(u.name, u.email) AS driver, u.phone AS driver_phone, u.email AS driver_email
       FROM jobs j LEFT JOIN users u ON u.id = j.driver_id
      WHERE j.job_date = $1::date AND j.status <> 'cancelled' AND j.type <> 'return_to_base'
      ORDER BY j.driver_id, j.seq NULLS LAST, j.window_start NULLS LAST, j.id`, [day]);
  const owing = await balancesForOrders(list.map((s) => s.order_id).filter(Boolean));
  return list.map((s) => ({ ...s, owing: (owing.get(s.order_id)?.balanceDue || 0)
    + (cashAtTheDoor({ collectCash: s.collect_cash, collectCashNote: s.collect_cash_note, notes: s.notes })?.amount || 0) }));
}

/** What a stop still needs before a crew can be sent to it. */
export function missingFrom(s, cfg) {
  const bad = [];
  if (!String(s.address || '').trim()) bad.push('no address');
  if (!phoneKey(s.phone)) bad.push('no phone');
  if (!s.a && !s.b) bad.push('no time window');
  if (!s.items && s.type !== 'service_call') bad.push('no items listed');
  const far = cfg.farDays[String(s.city || '').trim().toLowerCase()];
  if (far && s.day && far !== weekday(s.day)) bad.push(`${s.city} is a ${far} run`);
  return bad;
}

/** For the board's assign step: what stops this one from being given to a driver. */
export async function stopMissing(jobId) {
  await ensureJobSchema();
  const [s] = await rows(
    `SELECT j.type, j.address, j.phone, j.city, j.job_date::text AS day, j.window_start::text AS a, j.window_end::text AS b,
            (SELECT count(*)::int FROM job_items i WHERE i.job_id = j.id) AS items FROM jobs j WHERE j.id = $1`, [Number(jobId)]);
  return s ? missingFrom(s, await config()) : [];
}

export async function dayView(day, { now = new Date() } = {}) {
  const cfg = await config();
  const stops = await stopsOn(day);
  const notReady = stops.filter(isOpen).map((s) => ({ ...s, missing: [...missingFrom(s, cfg), ...(s.driver_id ? [] : ['no driver'])] })).filter((s) => s.missing.length);
  const unbooked = await rows(
    `SELECT o.order_number, o.name FROM orders o WHERE o.delivery_method = 'delivery' AND o.delivery_date = $1::date
        AND o.status NOT IN ('delivered','cancelled','refunded') AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.order_id = o.id AND j.status <> 'cancelled')`, [day]).catch(() => []);
  const crews = new Map();
  for (const s of stops.filter((x) => x.driver_id)) {
    const c = crews.get(s.driver_id) || { driverId: s.driver_id, name: s.driver, stops: 0 };
    c.stops++; crews.set(s.driver_id, c);
  }
  const load = [...crews.values()].sort((a, b) => b.stops - a.stops);
  const warnings = [];
  if (load.length > 1 && load[0].stops - load[load.length - 1].stops >= 3) warnings.push(`${load[0].name} has ${load[0].stops} stops, ${load[load.length - 1].name} has ${load[load.length - 1].stops}. Move some across.`);
  const short = stops.filter((s) => s.made === day && cfg.noticeHours > 0 && s.status !== 'done');
  if (short.length) warnings.push(`${short.length} added the same day (the rule is ${cfg.noticeHours}h notice): ${short.map((s) => s.job_number).join(', ')}`);
  return { day, stops, notReady, unbooked, load, warnings, combine: await combinable(day, stops), changes: await changesFor(day),
    backups: cfg.backups[day] || {}, drivers: await rows('SELECT id, COALESCE(name, email) AS name FROM users WHERE is_driver = true ORDER BY 2').catch(() => []) };
}

/** Pickups with no day yet, in a town a truck is already going to. */
export async function combinable(day, stops) {
  const towns = new Set(stops.map((s) => String(s.city || '').trim().toLowerCase()).filter(Boolean));
  if (!towns.size) return [];
  const list = await rows(
    `SELECT job_number, customer_name, COALESCE(NULLIF(pickup_city,''), city) AS town FROM jobs
      WHERE status NOT IN ('done','failed','cancelled') AND job_date IS NULL AND (type = 'pickup' OR coalesce(pickup_address,'') <> '') LIMIT 100`).catch(() => []);
  return list.filter((j) => towns.has(String(j.town || '').trim().toLowerCase()));
}

// ---------------------------------------------------------------- tomorrow is locked at 6pm
const shape = (s) => ({ n: s.job_number, driver: s.driver_id || 0, driver2: s.driver2_id || 0, a: s.a || '', b: s.b || '', address: s.address || '' });

export async function lockTick({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const tomorrow = addDays(today, 1);
  if (hour(now) >= 18) {
    const snap = Object.fromEntries((await stopsOn(tomorrow)).map((s) => [s.id, shape(s)]));
    await query('INSERT INTO flow_office_locks (day, snapshot) VALUES ($1,$2) ON CONFLICT (day) DO NOTHING', [tomorrow, JSON.stringify(snap)]);
  }
  let found = 0;
  for (const day of [today, tomorrow]) {
    const [lock] = await rows('SELECT snapshot FROM flow_office_locks WHERE day = $1', [day]);
    if (!lock) continue;
    const live = await stopsOn(day);
    const seen = new Set();
    const add = async (jobId, change) => {
      const r = await query('INSERT INTO flow_office_changes (day, job_id, change) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id', [day, jobId, change]);
      if (r.rows[0]) found++;
    };
    for (const s of live) {
      seen.add(String(s.id));
      const was = lock.snapshot[s.id];
      const is = shape(s);
      if (!was) { await add(s.id, `${s.job_number} added after the 6pm lock`); continue; }
      if (was.driver !== is.driver || was.driver2 !== is.driver2) await add(s.id, `${s.job_number} crew changed`);
      if (was.a !== is.a || was.b !== is.b) await add(s.id, `${s.job_number} window changed to ${is.a.slice(0, 5)}-${is.b.slice(0, 5)}`);
      if (was.address !== is.address) await add(s.id, `${s.job_number} address changed`);
    }
    for (const [id, was] of Object.entries(lock.snapshot)) if (!seen.has(id)) await add(Number(id), `${was.n} taken off the day`);
  }
  return found;
}
export const changesFor = (day) => rows('SELECT id, change, reason, reason_by FROM flow_office_changes WHERE day = $1 ORDER BY id', [day]);
export async function changeReason(body, actor) {
  if (!clip(body.reason)) throw new Error('Give the reason.');
  await query('UPDATE flow_office_changes SET reason = $2, reason_by = $3 WHERE id = $1', [Number(body.id), clip(body.reason, 200), actor?.name || actor?.email]);
  return { ok: true };
}

// ---------------------------------------------------------------- moving stops
async function moveOne(stop, toDay, reason, actor, now) {
  await assignJob(stop.id, { jobDate: toDay }, actor);
  if (stop.client_id && !(await isOn(SW.clientUpdates))) return 'client_company';
  const w = windowWords(stop.a, stop.b);
  return textCustomer({ sw: SW.rebook, key: `moved:${stop.id}:${toDay}`, phone: stop.phone, jobId: stop.id, eventAt: now, now,
    body: `Hi ${firstName(stop.customer_name)}, your ${stop.type === 'service_call' ? 'service visit' : 'delivery'} has moved to ${niceDay(toDay)}${w ? ` ${w}` : ''}. ${reason ? 'Sorry for the change. ' : ''}Questions? ${SALES_PHONE}. ${stop.client_id ? 'RS Solutions' : 'Bargain Bay'}` });
}
const validDay = (d, now) => /^\d{4}-\d{2}-\d{2}$/.test(String(d)) && d >= torontoToday(now);

/** Move one stop, or every open stop of one crew (truck broke down), and text each client. */
export async function moveStops(body, actor, { now = new Date() } = {}) {
  if (!validDay(body.toDay, now)) throw new Error('Pick the new day, from today on.');
  const from = body.fromDay || torontoToday(now);
  let list = (await stopsOn(from)).filter(isOpen);
  if (body.jobId) list = list.filter((s) => s.id === Number(body.jobId));
  else if (body.driverId) list = list.filter((s) => s.driver_id === Number(body.driverId));
  else throw new Error('Say which stop or which crew.');
  if (!list.length) throw new Error('Nothing open to move.');
  const reason = clip(body.reason, 200);
  if (!body.jobId && !reason) throw new Error('Give the reason for moving the whole run.');
  const results = [];
  for (const s of list) results.push({ job: s.job_number, client: await moveOne(s, body.toDay, reason, actor, now) });
  return { ok: true, moved: results.length, results };
}

export async function setBackup(body) {
  const cfg = await config();
  const day = body.day;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day)) || !body.driverId) throw new Error('Pick the day and the crew.');
  const forDay = { ...(cfg.backups[day] || {}) };
  if (body.backupId) forDay[body.driverId] = Number(body.backupId); else delete forDay[body.driverId];
  const keep = Object.fromEntries(Object.entries(cfg.backups).filter(([d]) => d >= torontoToday()));
  await saveConfig({ backups: { ...keep, [day]: forDay } });
  return { ok: true };
}
export async function useBackup(body, actor) {
  const backup = (await config()).backups[body.day]?.[body.driverId];
  if (!backup) throw new Error('No backup is named for that crew on that day.');
  const list = (await stopsOn(body.day)).filter((s) => isOpen(s) && s.driver_id === Number(body.driverId));
  for (const s of list) await assignJob(s.id, { driverId: backup }, actor);
  return { ok: true, moved: list.length };
}

// ---------------------------------------------------------------- close of day
export async function unanswered({ now = new Date() } = {}) {
  const out = [];
  const add = async (sql, params, line) => { try { for (const r of await rows(sql, params)) out.push(line(r)); } catch (e) { console.error('flow-office waiting', e.message); out.push('One source of waiting clients could not be read'); } };
  const at = now.toISOString();
  await add(`SELECT t.title, c.name, c.phone FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE t.done_at IS NULL AND t.created_by = 'phone receptionist' AND t.created_at < $1::timestamptz - interval '2 hours'
        AND t.created_at > $1::timestamptz - interval '14 days' ORDER BY t.created_at LIMIT 30`, [at],
    (r) => `Call back: ${r.name || formatPhone(r.phone)} - ${clip(r.title, 80)}`);
  await add(`SELECT contact_name, company, phone FROM leads WHERE stage = 'new' AND first_touch_at IS NULL
        AND created_at < $1::timestamptz - interval '1 hour' AND created_at > $1::timestamptz - interval '14 days' ORDER BY created_at LIMIT 30`, [at],
    (r) => `New lead not contacted: ${r.contact_name || r.company || 'no name'} ${r.phone ? formatPhone(r.phone) : ''}`.trim());
  await add(`SELECT name, phone, detail FROM flow_cases WHERE status <> 'closed' AND (next_date IS NULL OR next_date < $1::date) ORDER BY id LIMIT 30`, [torontoToday(now)],
    (r) => `Case past its date: ${r.name || formatPhone(r.phone)} - ${clip(r.detail, 80)}`);
  return out;
}

/** The checklist that ticks itself. */
export async function closeout({ now = new Date(), day = torontoToday(now) } = {}) {
  const today = await stopsOn(day);
  const next = await dayView(addDays(day, 1), { now });
  const done = today.filter((s) => s.status === 'done');
  const failed = today.filter((s) => s.status === 'failed');
  const open = today.filter(isOpen);
  const late = today.filter((s) => s.late);
  const noTimes = today.filter((s) => !isOpen(s) && (!s.time_in || !s.time_out));
  const pending = await rows(`SELECT j.job_number, c.amount::float AS amount FROM job_collections c JOIN jobs j ON j.id = c.job_id WHERE c.status = 'pending'`).catch(() => []);
  const reported = new Set((await rows(`SELECT DISTINCT job_id FROM job_collections WHERE status <> 'rejected'`).catch(() => [])).map((r) => r.job_id));
  const unpaid = done.filter((s) => s.owing > 0);
  const rebooked = new Set((await rows(
    `SELECT f.id FROM jobs f WHERE f.job_date = $1::date AND f.status = 'failed' AND EXISTS (SELECT 1 FROM jobs n WHERE n.id > f.id AND n.status <> 'cancelled'
        AND (n.order_id = f.order_id OR n.ticket_id = f.ticket_id))`, [day])).map((r) => r.id));
  const waiting = await unanswered({ now });
  const changes = (await changesFor(day)).concat(await changesFor(addDays(day, 1))).filter((c) => !c.reason);
  const item = (key, label, details) => ({ key, label, ok: !details.length, details });
  const items = [
    item('open', 'Every stop today is closed', open.map((s) => `${s.job_number} ${s.customer_name || ''} (${s.driver || 'no driver'})`)),
    item('times', 'Every closed stop has times', noTimes.map((s) => `${s.job_number} (${s.driver || 'no driver'})`)),
    item('money', 'Money at the door is reconciled', [...pending.map((p) => `${p.job_number}: ${money(p.amount)} reported, not confirmed`),
      ...unpaid.filter((s) => !reported.has(s.id)).map((s) => `${s.job_number}: delivered, ${money(s.owing)} owing, nothing reported`)]),
    item('failed', 'Failed stops are rebooked', failed.filter((s) => !rebooked.has(s.id)).map((s) => `${s.job_number} ${s.customer_name || ''}`)),
    item('ready', 'Tomorrow is ready', [...next.notReady.map((s) => `${s.job_number}: ${s.missing.join(', ')}`), ...next.unbooked.map((o) => `${o.order_number} promised tomorrow, not on the board`)]),
    item('changes', 'Changes after the lock have reasons', changes.map((c) => c.change)),
    item('clients', 'No client is left waiting', waiting)
  ];
  const five = [
    `Done: ${done.length} of ${today.length}${open.length ? ` (${open.length} still open)` : ''}`,
    `Failed: ${failed.length ? failed.map((s) => s.job_number).join(', ') : 'none'}`,
    `Late: ${late.length ? late.map((s) => s.job_number).join(', ') : 'none'}`,
    `Unpaid: ${unpaid.length ? `${unpaid.map((s) => s.job_number).join(', ')} (${money(unpaid.reduce((t, s) => t + s.owing, 0))})` : 'none'}`,
    `Tomorrow: ${next.stops.length} stops, ${next.notReady.length} not ready`
  ];
  const [closed] = await rows('SELECT closed_by, reason, at FROM flow_office_closes WHERE day = $1', [day]);
  return { day, items, five, closed: closed || null };
}

export async function closeDay(body, actor, { now = new Date() } = {}) {
  const c = await closeout({ now });
  const openItems = c.items.filter((i) => !i.ok);
  const reason = clip(body.reason, 300);
  if (openItems.length && !reason) throw new Error(`Not finished: ${openItems.map((i) => i.label.toLowerCase()).join('; ')}. Fix them or say why.`);
  await query('INSERT INTO flow_office_closes (day, closed_by, reason, open_items) VALUES ($1,$2,$3,$4) ON CONFLICT (day) DO UPDATE SET closed_by = $2, reason = $3, open_items = $4, at = now()',
    [c.day, actor?.name || actor?.email, reason || null, JSON.stringify(openItems)]);
  return { ok: true };
}

// ---------------------------------------------------------------- every ten minutes
export async function dispatchTick({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const h = hour(now);
  const out = { changes: await lockTick({ now }), runSheets: 0, evening: 0, clientTexts: 0, eod: 'no' };
  const byDriver = (list) => {
    const m = new Map();
    for (const s of list.filter((x) => x.driver_id && x.driver_phone)) m.set(s.driver_id, [...(m.get(s.driver_id) || []), s]);
    return [...m.values()];
  };
  const toDriver = (s) => ({ email: s.driver_email, phone: s.driver_phone, name: s.driver });
  if (h >= 7 && h < 10) {
    for (const list of byDriver((await stopsOn(today)).filter(isOpen)).slice(0, 10)) {
      const lines = list.map((s, i) => `${i + 1}. ${windowWords(s.a, s.b) || 'no window'} ${s.customer_name || ''}, ${s.city || ''}${s.owing ? ` COLLECT ${money(s.owing)}` : ''}`);
      if (await textStaff({ sw: SW.runSheet, key: `run:${today}:${list[0].driver_id}`, ...toDriver(list[0]), body: clip(`Today, ${list.length} stops: ${lines.join(' | ')} ${SITE_URL}/driver`, 1400) }) === 'sent') out.runSheets++;
    }
  }
  if (h >= 18 && h < 21) {
    const stops = await stopsOn(today);
    for (const list of byDriver(stops.filter((s) => isOpen(s) || !s.time_in || !s.time_out)).slice(0, 10)) {
      const open = list.filter(isOpen).map((s) => s.job_number);
      const times = list.filter((s) => !isOpen(s)).map((s) => s.job_number);
      const body = [open.length && `Still open: ${open.join(', ')}. Close them or say why.`, times.length && `Times missing: ${times.join(', ')}. Text the office your arrive and leave times.`].filter(Boolean).join(' ');
      if (await textStaff({ sw: SW.eveningChase, key: `evening:${today}:${list[0].driver_id}`, ...toDriver(list[0]), body: `${body} ${SITE_URL}/driver` }) === 'sent') out.evening++;
    }
  }
  if (h >= 12 && h < 20) {
    for (const s of (await stopsOn(addDays(today, 1))).filter((x) => x.client_id && !x.order_id && x.driver_id && x.a && isOpen(x))) {
      if (out.clientTexts >= 25) break;
      if (await textCustomer({ sw: SW.clientUpdates, key: `client-window:${s.id}:${s.day}`, phone: s.phone, jobId: s.id, eventAt: now, now,
        body: `Hi ${firstName(s.customer_name)}, RS Solutions is coming ${niceDay(s.day)} ${windowWords(s.a, s.b)}. Questions? ${SALES_PHONE}` }) === 'sent') out.clientTexts++;
    }
  }
  if (h >= 19 && h < 23) {
    const c = await closeout({ now });
    out.eod = await emailOffice({ sw: SW.endOfDay, key: `eod:${today}`, to: dispatchDesk(), subject: `End of day ${today}`, lines: c.five });
  }
  return out;
}
