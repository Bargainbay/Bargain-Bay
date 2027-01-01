// Delivery follow-through (ideas 251-300): the client is told the window and
// answers 1 or 2, hears when the van is next or late, the crew says why with one
// tap, and the office sees only what needs a person.
//
// Texts go only to OUR customers (a stop with a Bargain Bay order). A client
// company's customers are not ours to text: the office calls those. Every text
// is claimed in flow_delivery_msgs before it goes, so it cannot go twice, and
// every one is listed on the stop. Nothing here reschedules, cancels or charges
// anything: the office handles changes.
import { hasDb, query } from './db';
import { isOn, onSince } from './flow-switches';
import { createHash } from 'node:crypto';
import { getSetting, setSetting } from './settings';
import { sendSms } from './sms';
import { sendEmail, esc } from './email';
import { consentStatus } from './consent';
import { phoneKey, torontoToday, torontoTime, money, dispatchDesk, SALES_PHONE, SERVICE_EMAIL, ROUTE_BASES } from './constants';
import { ensureJobSchema, balancesForOrders, WINDOW_PRESETS, noteJobEvent } from './jobs';
import { addNote } from './order-notes';
import { planRoute, routeDay, pairMinutes } from './route-plan';
import { SERVICE_MINUTES } from './route-order';
import { linkToken } from './links';
import { SITE_URL } from './site';

const S = {
  confirm: { key: 'delivery_confirm', label: 'Day-before window text: reply 1 to confirm, 2 to change (balance, gate code, stairs)', audience: 'customer', defaultOn: false },
  chase: { key: 'delivery_chase', label: 'One evening reminder to clients who have not replied', audience: 'customer', defaultOn: false },
  morning: { key: 'delivery_morning', label: 'Morning-of text with the window', audience: 'customer', defaultOn: false },
  next: { key: 'delivery_next', label: "\"You're next\" text", audience: 'customer', defaultOn: false },
  late: { key: 'delivery_late', label: 'Late by more than 20 minutes: tell the client (and again if it slips)', audience: 'customer', defaultOn: false },
  reason: { key: 'delivery_reason', label: 'Crew delay buttons text the client', audience: 'customer', defaultOn: false },
  notHome: { key: 'delivery_not_home', label: 'Client not home: text them that we are at the door', audience: 'customer', defaultOn: false },
  rebook: { key: 'delivery_rebook', label: 'Missed stop: offer new times by text', audience: 'customer', defaultOn: false },
  thanks: { key: 'delivery_thanks', label: 'Thank-you and review link an hour after', audience: 'customer', defaultOn: false },
  where: { key: 'delivery_where', label: 'Answer "where is my delivery?" texts from the board', audience: 'customer', defaultOn: false },
  list: { key: 'delivery_list_7pm', label: '7pm list of tomorrow\'s unconfirmed and problem stops', audience: 'office', defaultOn: true },
  alerts: { key: 'delivery_alerts', label: 'Alert when a promise is at risk, a crew has not moved or not started', audience: 'office', defaultOn: true },
  apology: { key: 'delivery_apology', label: 'Apology task after a missed window', audience: 'office', defaultOn: true },
  crew5pm: { key: 'delivery_crew_5pm', label: "Text the crew tomorrow's stops at 5pm", audience: 'staff', defaultOn: true },
  autoOrder: { key: 'delivery_auto_order', label: "Order tomorrow's unnumbered runs by promised window at 5pm", audience: 'office', defaultOn: false },
  angry: { key: 'delivery_angry', label: 'Tell the owner when a client text sounds angry', audience: 'office', defaultOn: true }
};
export const SWITCHES = Object.values(S);

export const LATE_AFTER_MIN = 20;
const WAIT_MINUTES = 10;
const CAP = 25;
const TZ = `AT TIME ZONE 'America/Toronto'`;
const LINE = 'Bargain Bay: ';

export const REASONS = {
  traffic: { label: 'Traffic', text: 'our driver is held up in traffic', all: false },
  long_stop: { label: 'Long stop', text: 'the stop before yours is taking longer than planned', all: false },
  truck: { label: 'Truck problem', text: 'our truck has a problem and we are running behind', all: true }
};
export const UPSET_LINE = 'I understand. I am not able to change that from here, so I am bringing the office in now and they will call you.';

let _schema = null;
export function ensureFlowDeliverySchema() {
  if (!hasDb()) return Promise.resolve();
  if (!_schema) {
    _schema = (async () => {
      await ensureJobSchema();
      await query(`CREATE TABLE IF NOT EXISTS flow_delivery_stops (
        job_id integer NOT NULL, day date NOT NULL, asked_at timestamptz, confirmed_at timestamptz, change_at timestamptz,
        bad_number boolean NOT NULL DEFAULT false, offered jsonb, picked text, not_home_at timestamptz, reason text,
        reason_at timestamptz, apology_at timestamptz, apology_done_at timestamptz, apology text, PRIMARY KEY (job_id, day))`);
      await query(`CREATE TABLE IF NOT EXISTS flow_delivery_msgs (
        id serial PRIMARY KEY, ref text UNIQUE, job_id integer, day date, direction text NOT NULL DEFAULT 'out',
        kind text NOT NULL, phone text, body text, eta timestamptz, status text NOT NULL DEFAULT 'claimed',
        by_name text, at timestamptz NOT NULL DEFAULT now())`);
    })().catch((e) => { _schema = null; throw e; });
  }
  return _schema;
}

// ── Small pieces ────────────────────────────────────────────────────────────
const torontoHm = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
const minutesOfDay = (d) => { const [h, m] = torontoHm(d).split(':').map(Number); return h * 60 + m; };
const isDaytime = (d) => minutesOfDay(d) >= 8 * 60 && minutesOfDay(d) < 21 * 60;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const clock = (t) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  if (!m) return '';
  const h = Number(m[1]);
  return `${h % 12 || 12}${m[2] === '00' ? '' : `:${m[2]}`} ${h < 12 ? 'am' : 'pm'}`;
};
const windowWords = (s) => (s.window_start && s.window_end ? `between ${clock(s.window_start)} and ${clock(s.window_end)}`
  : s.window_start ? `from ${clock(s.window_start)}` : s.window_end ? `before ${clock(s.window_end)}` : '');
const dayWords = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
const about = (d) => torontoTime(new Date(Math.round(d.getTime() / 300000) * 300000));
const first = (n) => String(n || '').trim().split(/\s+/)[0] || 'there';
const noun = (s) => (s.type === 'service_call' ? 'service visit' : 'delivery');
const closed = (s) => s.status === 'done' || s.status === 'failed';
// Our own customer, so ours to text.
const ours = (s) => !!s.order_id && (s.type === 'delivery' || s.type === 'service_call');
const stopName = (s) => `${s.job_number} ${s.customer_name || 'no name'}${s.city ? `, ${s.city}` : ''}`;
const plain = (t) => String(t || '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim();
const list = (rows) => `<ul>${rows.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`;

// An opt-out is respected even for their own delivery. Unreadable means no text.
async function textBlocked(phone) {
  try { return (await consentStatus([phone], 'sms')).get(phone)?.basis === 'withdrawn'; }
  catch (e) { console.error('flow-delivery: consent unreadable', e?.message || e); return true; }
}

async function claim(ref, { jobId = null, day = null, kind, phone = null, body = '', eta = null, direction = 'out', by = null }) {
  const { rows } = await query(
    `INSERT INTO flow_delivery_msgs (ref, job_id, day, direction, kind, phone, body, eta, by_name)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (ref) DO NOTHING RETURNING id`,
    [ref, jobId, day, direction, kind, phone, String(body).slice(0, 1500), eta, by]);
  return rows[0]?.id || null;
}

async function touchStop(jobId, day, set, values = []) {
  await query('INSERT INTO flow_delivery_stops (job_id, day) VALUES ($1,$2) ON CONFLICT (job_id, day) DO NOTHING', [jobId, day]);
  await query(`UPDATE flow_delivery_stops SET ${set} WHERE job_id = $1 AND day = $2`, [jobId, day, ...values]);
}

// The Manager's own window and late texts share this ledger, so a client never
// gets both: whoever claims first sends. False = it has already gone.
async function managerClaim(job, ref, to, body) {
  try {
    const { rows } = await query(
      `INSERT INTO manager_auto_sends (job, ref, status, sent_to, body) VALUES ($1,$2,'sent',$3,$4)
       ON CONFLICT (job, ref) DO NOTHING RETURNING ref`, [job, ref, to, body.slice(0, 2000)]);
    return rows.length > 0;
  } catch { return true; } // no such table: nothing of theirs to collide with
}
// Nothing went (not production, opted out), so nothing is used up.
const managerRelease = (job, ref, body) => query('DELETE FROM manager_auto_sends WHERE job = $1 AND ref = $2 AND body = $3', [job, ref, body.slice(0, 2000)]).catch(() => {});

/**
 * One text about one stop. Claimed first; a failed send is NOT retried (a
 * timeout can mean it was delivered). Returns 'sent', 'bad', or 'skip'.
 */
async function textStop(s, kind, body, { send = sendSms, ref, eta = null, by = null } = {}) {
  const to = phoneKey(s.phone);
  if (!to || await textBlocked(to)) return 'skip';
  const id = await claim(ref || `${kind}:${s.id}:${s.day}`, { jobId: s.id, day: s.day, kind, phone: to, body, eta, by });
  if (!id) return 'skip';
  const r = await Promise.resolve(send({ to, body })).catch((e) => ({ ok: false, error: e?.message }));
  if (r?.skipped) { await query('DELETE FROM flow_delivery_msgs WHERE id = $1', [id]); return 'skip'; }
  await query('UPDATE flow_delivery_msgs SET status = $2 WHERE id = $1', [id, r?.ok ? 'sent' : 'failed']);
  if (r?.ok) {
    await noteJobEvent(s.id, 'client_text', body.slice(0, 500), { name: by || 'Automatic' });
    return 'sent';
  }
  return 'bad';
}

async function officeMail(subject, html, { send = sendEmail, to = dispatchDesk() } = {}) {
  return Promise.resolve(send({ to, subject: `[Dispatch] ${subject}`, html, brand: 'rs_solutions' }))
    .catch((e) => ({ ok: false, error: e?.message }));
}

// One office alert per ref, ever. Released if the email did not go.
async function alertOnce(ref, { jobId = null, day, subject, lines }, mail) {
  const id = await claim(ref, { jobId, day, kind: 'alert', direction: 'crew', body: subject });
  if (!id) return false;
  const r = await officeMail(subject, `${list(lines)}<p><a href="${SITE_URL}/admin/flow-delivery">Open the delivery board</a></p>`, { send: mail });
  if (!r?.ok) { await query('DELETE FROM flow_delivery_msgs WHERE id = $1', [id]); return false; }
  await query(`UPDATE flow_delivery_msgs SET status = 'sent' WHERE id = $1`, [id]);
  return true;
}

// ── Stops and arrival times ─────────────────────────────────────────────────
async function stopsOn(day) {
  await ensureFlowDeliverySchema();
  const { rows } = await query(
    `SELECT j.id, j.job_number, j.type, j.status, j.seq, j.order_id, j.ticket_id, j.customer_name, j.phone, j.email,
            j.address, j.city, j.postal, j.driver_id, j.driver2_id, j.notes, j.services, j.fail_reason,
            j.collect_cash, j.started_at, j.arrived_at, j.completed_at, j.time_in, j.time_out, j.review_asked_at,
            j.job_date::text AS day, j.window_start::text AS window_start, j.window_end::text AS window_end,
            (j.job_date + j.window_start) ${TZ} AS w_start, (j.job_date + j.window_end) ${TZ} AS w_end,
            COALESCE(NULLIF(u.name,''), u.email) AS driver, u.phone AS driver_phone,
            f.asked_at, f.confirmed_at, f.change_at, f.bad_number, f.reason, f.picked, f.not_home_at
       FROM jobs j
       LEFT JOIN users u ON u.id = j.driver_id
       LEFT JOIN flow_delivery_stops f ON f.job_id = j.id AND f.day = j.job_date
      WHERE j.job_date = $1::date AND j.status <> 'cancelled' AND j.type <> 'return_to_base'
      ORDER BY j.driver_id, j.seq NULLS LAST, j.window_start NULLS LAST, j.id`, [day]);
  return rows;
}

const byDriver = (stops) => {
  const out = new Map();
  for (const s of stops) if (s.driver_id) out.set(s.driver_id, [...(out.get(s.driver_id) || []), s]);
  return out;
};

// Every lookup is billed by Google, and this runs on a five-minute cron, where each new server
// instance starts with an empty memory. So the day's answers are kept in the database too.
const DRIVE_KEY = 'flow_drive_cache';
const driveCache = new Map();
/** Minutes of driving between two stops (from = null is the warehouse). */
export async function driveMinutes(from, to, { ask = pairMinutes } = {}) {
  const full = (s) => [s.address, s.city, s.postal, 'Canada'].filter(Boolean).join(', ');
  const day = torontoToday();
  const origin = from?.address ? full(from) : ROUTE_BASES.find((b) => b.key === 'warehouse').address;
  const key = `${day}|${origin}>${full(to)}`;
  if (driveCache.has(key)) return driveCache.get(key);
  if (driveCache.size > 500) driveCache.clear();
  const read = async () => { const c = await getSetting(DRIVE_KEY, null); return c?.day === day ? c.pairs : {}; };
  const saved = (await read())[key];
  if (saved != null) { driveCache.set(key, saved); return saved; }
  let min = await ask(origin, full(to));
  if (min != null) {
    try { await setSetting(DRIVE_KEY, { day, pairs: { ...(await read()), [key]: min } }); }
    catch (e) { console.error('flow-delivery: drive time not saved', e?.message || e); }
  } else {
    // No key, or Google could not say: the straight-line estimate, which costs nothing when there
    // is no key, remembered by this instance only so a later one can try again.
    min = 25;
    if (!process.env.GOOGLE_MAPS_SERVER_KEY) {
      try {
        const plan = await planRoute([{ id: to.id, address: to.address, city: to.city, postal: to.postal }], 'warehouse', null,
          from ? { start: { name: from.customer_name, address: origin, city: from.city } } : {});
        if (plan.legs[0]?.min != null) min = plan.legs[0].min;
      } catch (e) { console.error('flow-delivery: drive time unavailable', e?.message || e); }
    }
  }
  driveCache.set(key, min);
  return min;
}

// Which windows a run cannot keep. Asked of Google once per version of the run: the evening list
// is looked at every five minutes for three hours, and a route matrix is billed per pair of stops.
const CHECK_KEY = 'flow_route_checks';
export async function lateOnRun(date, driverId, run, { now = new Date(), check = routeDay } = {}) {
  const sig = createHash('sha1').update(JSON.stringify([date, driverId,
    run.map((s) => [s.id, s.address, s.city, s.postal, s.window_start, s.window_end, s.seq, s.status])])).digest('hex');
  const saved = await getSetting(CHECK_KEY, {});
  if (saved?.[sig]) return saved[sig].late;
  const plan = await check(date, driverId, 'auto', null, { now, dryRun: true });
  const late = plan.late || [];
  try {
    const keep = Object.entries({ ...(await getSetting(CHECK_KEY, {})), [sig]: { at: now.getTime(), late } })
      .sort((x, y) => y[1].at - x[1].at).slice(0, 40);
    await setSetting(CHECK_KEY, Object.fromEntries(keep));
  } catch (e) { console.error('flow-delivery: route check not saved', e?.message || e); }
  return late;
}

/**
 * Arrival times for one driver's open stops, walked in run order from where the
 * van is: drive time plus time on site. `evidence` is false until the crew has
 * tapped something today, and nobody is told anything off a run not started.
 */
export async function runEtas(run, now, leg = driveMinutes) {
  const done = run.filter(closed).sort((a, b) => new Date(a.time_out || a.completed_at || 0) - new Date(b.time_out || b.completed_at || 0));
  const current = run.find((s) => s.status === 'arrived') || null;
  const driving = current ? null : run.find((s) => s.status === 'on_the_way') || null;
  const evidence = !!(current || driving || done.length);
  const out = new Map();
  let place = done[done.length - 1] || null;
  let at = now.getTime();
  let ahead = 0;
  if (current) {
    const since = new Date(current.time_in || current.arrived_at || now).getTime();
    at = Math.max(now.getTime() + 5 * 60000, since + SERVICE_MINUTES * 60000);
    place = current;
    out.set(current.id, { eta: new Date(since), ahead: 0, evidence });
    ahead = 1;
  }
  const rest = run.filter((s) => !closed(s) && s !== current);
  if (driving) rest.sort((a, b) => (b === driving) - (a === driving));
  for (const s of rest) {
    let eta = at + (await leg(place, s)) * 60000;
    if (s === driving) eta = Math.max(new Date(s.started_at || now).getTime() + (await leg(place, s)) * 60000, now.getTime() + 5 * 60000);
    if (s.w_start && eta < new Date(s.w_start).getTime()) eta = new Date(s.w_start).getTime();
    out.set(s.id, { eta: new Date(eta), ahead, evidence });
    at = eta + SERVICE_MINUTES * 60000;
    place = s;
    ahead += 1;
  }
  return out;
}

async function allEtas(stops, now, leg) {
  const out = new Map();
  for (const run of byDriver(stops).values()) {
    if (run.every(closed)) continue;
    for (const [k, v] of await runEtas(run, now, leg)) out.set(k, v);
  }
  return out;
}

export function stopState(s, eta, now) {
  if (s.status === 'done') return 'done';
  if (s.status === 'failed') return 'missed';
  if (!s.w_end) return 'no window';
  const end = new Date(s.w_end).getTime();
  if (s.status === 'arrived') return 'on time';
  if (now.getTime() > end || (eta && eta.getTime() > end)) return 'late';
  if (eta && end - eta.getTime() < 15 * 60000) return 'tight';
  return 'on time';
}

// ── Texts to our customers ──────────────────────────────────────────────────
async function owingText(stops) {
  const balances = await balancesForOrders(stops.map((s) => s.order_id).filter(Boolean));
  return new Map(stops.map((s) => {
    const bal = balances.get(s.order_id);
    const parts = [];
    if (bal?.balanceDue > 0) {
      parts.push(`Balance owing ${money(bal.balanceDue)}. How to pay: ${SITE_URL}/invoice/${encodeURIComponent(bal.invoiceNumber)}?t=${linkToken('invoice', bal.invoiceNumber)}`);
    }
    // Only cash somebody typed in: a figure read out of a note is not put to a customer.
    if (Number(s.collect_cash) > 0) parts.push(`Please have ${money(Number(s.collect_cash))} for the driver.`);
    return [s.id, parts.join(' ')];
  }));
}

const textable = (stops) => stops.filter((s) => ours(s) && !closed(s) && windowWords(s) && phoneKey(s.phone));

async function confirmTexts({ now, send }) {
  const day = addDays(torontoToday(now), 1);
  const stops = textable(await stopsOn(day)).filter((s) => !s.asked_at);
  const owing = await owingText(stops);
  let sent = 0;
  for (const s of stops) {
    if (sent >= CAP) break;
    const to = phoneKey(s.phone);
    if (await textBlocked(to)) continue;
    const body = `${LINE}hi ${first(s.customer_name)}, your ${noun(s)} is ${dayWords(day)} ${windowWords(s)}. Reply 1 to confirm or 2 to change. `
      + `You can also reply with a gate code, parking, stairs, elevator booking or tight doorways.${owing.get(s.id) ? ` ${owing.get(s.id)}` : ''} ${SALES_PHONE}`;
    const ref = `${to}:${day}:${s.window_start || ''}-${s.window_end || ''}`;
    if (!await managerClaim('window_text', ref, to, body)) continue;
    const r = await textStop(s, 'confirm', body, { send });
    if (r === 'skip') await managerRelease('window_text', ref, body);
    if (r === 'sent') { sent += 1; await touchStop(s.id, day, 'asked_at = $3', [now.toISOString()]); }
    if (r === 'bad') await touchStop(s.id, day, 'bad_number = true');
  }
  return sent;
}

const answered = (s) => s.confirmed_at || s.change_at;

async function chaseTexts({ now, send }) {
  const day = addDays(torontoToday(now), 1);
  const stops = textable(await stopsOn(day))
    .filter((s) => s.asked_at && !answered(s) && now - new Date(s.asked_at) >= 2 * 3600000);
  let sent = 0;
  for (const s of stops.slice(0, CAP)) {
    const body = `${LINE}hi ${first(s.customer_name)}, we still need your OK for tomorrow's ${noun(s)} ${windowWords(s)}. Reply 1 to confirm or 2 to change.`;
    if (await textStop(s, 'chase', body, { send }) === 'sent') sent += 1;
  }
  return sent;
}

async function morningTexts({ now, send }) {
  const stops = textable(await stopsOn(torontoToday(now))).filter((s) => s.status === 'scheduled' && !s.change_at);
  let sent = 0;
  for (const s of stops) {
    if (sent >= CAP) break;
    const body = `${LINE}good morning ${first(s.customer_name)}, your ${noun(s)} is today ${windowWords(s)}.`
      + `${s.confirmed_at || !s.asked_at ? '' : ' Reply 1 to confirm.'} Questions? ${SALES_PHONE}`;
    if (await textStop(s, 'morning', body, { send }) === 'sent') sent += 1;
  }
  return sent;
}

async function lateTexts({ now, send, leg, skip }) {
  const day = torontoToday(now);
  const stops = await stopsOn(day);
  const etas = await allEtas(stops, now, leg);
  let sent = 0;
  for (const s of textable(stops)) {
    const e = etas.get(s.id);
    if (sent >= CAP || !e?.evidence || !s.w_end || s.status === 'arrived' || s.change_at) continue;
    const end = new Date(s.w_end).getTime();
    // Long after the window there is nothing useful left to say by text.
    if (now.getTime() > end + 3 * 3600000) continue;
    const { rows } = await query(
      `SELECT kind, eta FROM flow_delivery_msgs WHERE job_id = $1 AND day = $2 AND kind IN ('late1','late2','reason') AND status = 'sent'`, [s.id, day]);
    const told = rows.reduce((m, r) => Math.max(m, r.eta ? new Date(r.eta).getTime() : 0), 0);
    const slipped = e.eta.getTime() - (told || end) > LATE_AFTER_MIN * 60000;
    if (!slipped || rows.filter((r) => r.kind !== 'reason').length >= 2) continue;
    const kind = rows.some((r) => r.kind === 'late1') ? 'late2' : 'late1';
    const body = `${LINE}hi ${first(s.customer_name)}, sorry, we are ${kind === 'late2' ? 'further behind' : 'running behind'}. We now expect to reach you about ${about(e.eta)}. Questions? ${SALES_PHONE}`;
    const to = phoneKey(s.phone);
    if (await textBlocked(to)) continue;
    if (kind === 'late1' && !await managerClaim('late_text', `${s.id}:${day}`, to, body)) continue;
    const r = await textStop(s, kind, body, { send, eta: e.eta.toISOString() });
    if (r === 'sent') { sent += 1; skip.add(s.id); }
    else if (r === 'skip' && kind === 'late1') await managerRelease('late_text', `${s.id}:${day}`, body);
  }
  return sent;
}

async function nextTexts({ now, send, leg, skip }) {
  const stops = await stopsOn(torontoToday(now));
  let sent = 0;
  for (const run of byDriver(stops).values()) {
    if (run.some((s) => s.status === 'arrived')) continue;
    let target = run.find((s) => s.status === 'on_the_way');
    if (!target) {
      // The previous stop has only just been closed.
      const justClosed = run.some((s) => closed(s) && now - new Date(s.time_out || s.completed_at || 0) <= 60 * 60000);
      if (justClosed) target = run.find((s) => !closed(s));
    }
    if (!target || !ours(target) || target.change_at || skip.has(target.id)) continue;
    const e = (await runEtas(run, now, leg)).get(target.id);
    const lead = target.status === 'on_the_way' ? 'our driver is on the way to you now' : "you're next";
    const body = `${LINE}hi ${first(target.customer_name)}, ${lead}. Expected about ${about(e.eta)}. Questions? ${SALES_PHONE}`;
    if (await textStop(target, 'next', body, { send }) === 'sent') sent += 1;
  }
  return sent;
}

async function thankTexts({ now, send, since }) {
  const url = String(await getSetting('google_review_url', '') || '').trim();
  if (!/^https:\/\//i.test(url)) return 0;
  const stops = (await stopsOn(torontoToday(now))).filter((s) => {
    const at = new Date(s.time_out || s.completed_at || 0).getTime();
    return ours(s) && s.type === 'delivery' && s.status === 'done' && !s.review_asked_at
      && at <= now.getTime() - 3600000 && at > now.getTime() - 4 * 3600000 && at >= since;
  });
  let sent = 0;
  for (const s of stops.slice(0, CAP)) {
    const body = `${LINE}thank you ${first(s.customer_name)}! If your delivery went well, a short review helps us a lot: ${url} Anything wrong? Call ${SALES_PHONE}.`;
    if (await textStop(s, 'thanks', body, { send }) === 'sent') sent += 1;
  }
  return sent;
}

// ── Room to promise (ideas 276-278) ─────────────────────────────────────────
// A stop costs its time on site plus an average drive; a crew is a driver.
const PER_STOP = SERVICE_MINUTES + 20;

export async function windowRoom(date, { now = new Date() } = {}) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? String(date) : addDays(torontoToday(now), 1);
  await ensureJobSchema();
  const { rows: stops } = await query(
    `SELECT driver_id, window_start::text AS window_start, window_end::text AS window_end
       FROM jobs WHERE job_date = $1::date AND status NOT IN ('cancelled','failed') AND type <> 'return_to_base'`, [day]);
  const set = Number(await getSetting('flow_delivery_crews', 0)) || 0;
  const crews = set || Math.max(1, new Set(stops.map((s) => s.driver_id).filter(Boolean)).size);
  const min = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const windows = WINDOW_PRESETS.filter((w) => w.key !== 'allday').map((w) => {
    const capacity = Math.floor((min(w.end) - min(w.start)) / PER_STOP) * crews;
    const booked = stops.filter((s) => s.window_start && min(s.window_start) >= min(w.start) && min(s.window_start) < min(w.end)).length;
    return { key: w.key, label: w.label, start: w.start, end: w.end, booked, capacity, room: Math.max(0, capacity - booked) };
  });
  const dayCapacity = Math.floor((12 * 60) / PER_STOP) * crews;
  const full = stops.length >= dayCapacity || windows.every((w) => !w.room);
  return { date: day, crews, stops: stops.length, full, windows: full ? windows.map((w) => ({ ...w, room: 0 })) : windows };
}

/** Why a stop should not be put on that day and window, or '' (for the booking screens). */
export async function bookingProblem({ date, windowStart, phone, type = 'delivery' }) {
  if ((type === 'delivery' || type === 'service_call') && !phoneKey(phone)) return 'This stop has no phone number. Add one before scheduling it.';
  if (!date) return '';
  const room = await windowRoom(date);
  if (room.full) return `${dayWords(room.date)} is full.`;
  const w = room.windows.find((x) => windowStart && String(windowStart).slice(0, 5) >= x.start && String(windowStart).slice(0, 5) < x.end);
  return w && !w.room ? `The ${w.label} window on ${dayWords(room.date)} is full.` : '';
}

async function freeSlots(now, want = 3) {
  const out = [];
  for (let i = 1; i <= 7 && out.length < want; i++) {
    const day = addDays(torontoToday(now), i);
    if (new Date(`${day}T12:00:00Z`).getUTCDay() === 0) continue;
    const w = (await windowRoom(day, { now })).windows.find((x) => x.room);
    if (w) out.push({ day, start: w.start, end: w.end, words: `${dayWords(day)} ${windowWords({ window_start: w.start, window_end: w.end })}` });
  }
  return out;
}

async function rebookTexts({ now, send, mail, since }) {
  const day = torontoToday(now);
  const stops = (await stopsOn(day)).filter((s) => {
    const at = new Date(s.time_out || s.completed_at || 0).getTime();
    return ours(s) && s.status === 'failed' && ['no_answer', 'rescheduled'].includes(s.fail_reason)
      && at >= since && at > now.getTime() - 3 * 3600000;
  });
  if (!stops.length) return 0;
  const slots = await freeSlots(now);
  if (!slots.length) return 0;
  let sent = 0;
  for (const s of stops.slice(0, CAP)) {
    const body = `${LINE}hi ${first(s.customer_name)}, we missed you today. Reply ${slots.map((o, i) => `${'ABC'[i]} for ${o.words}`).join(', ')}. Or call ${SALES_PHONE}. We will confirm the new time.`;
    if (await textStop(s, 'rebook', body, { send }) !== 'sent') continue;
    sent += 1;
    await touchStop(s.id, day, 'offered = $3::jsonb', [JSON.stringify(slots)]);
  }
  return sent;
}

// ── Office: alerts, lists, apologies ────────────────────────────────────────
const metres = (a, b) => {
  const rad = (d) => (d * Math.PI) / 180;
  const x = rad(b.lng - a.lng) * Math.cos(rad((a.lat + b.lat) / 2));
  const y = rad(b.lat - a.lat);
  return Math.hypot(x, y) * 6371000;
};

/** Has this driver's phone stayed within 200 m for the last 30 minutes? */
async function notMoving(driverId, now) {
  try {
    const { rows } = await query(
      `SELECT lat::float AS lat, lng::float AS lng, at FROM driver_pings
        WHERE user_id = $1 AND at > $2::timestamptz - interval '35 minutes' AND at <= $2::timestamptz ORDER BY at`,
      [driverId, now.toISOString()]);
    if (rows.length < 3) return false; // no pings is not evidence of anything
    if (new Date(rows[rows.length - 1].at) - new Date(rows[0].at) < 25 * 60000) return false;
    return rows.every((p) => metres(rows[0], p) < 200);
  } catch { return false; }
}

async function officeAlerts({ now, mail, leg }) {
  const day = torontoToday(now);
  const stops = await stopsOn(day);
  const etas = await allEtas(stops, now, leg);
  let sent = 0;
  for (const s of stops) {
    if (closed(s) || s.status === 'arrived' || !s.w_end) continue;
    const e = etas.get(s.id);
    const end = new Date(s.w_end).getTime();
    const risk = now.getTime() > end || (e?.evidence && e.eta.getTime() > end);
    // A window long gone is a loose end, not an alert.
    if (!risk || now.getTime() > end + 3 * 3600000) continue;
    if (await alertOnce(`risk:${s.id}:${day}`, { jobId: s.id, day, subject: `Promise at risk: ${stopName(s)}`,
      lines: [`Window ${windowWords(s)}, driver ${s.driver || 'nobody'}, ${e?.evidence ? `expected about ${about(e.eta)}` : 'run not started'}`, `Client ${s.phone || 'no phone'}`] }, mail)) sent += 1;
  }
  for (const [driverId, run] of byDriver(stops)) {
    if (run.every(closed)) continue;
    const started = run.some((s) => closed(s) || s.status === 'arrived' || s.status === 'on_the_way');
    const head = run[0];
    if (!started && head.w_start && now > new Date(head.w_start)) {
      if (await alertOnce(`nostart:${driverId}:${day}`, { jobId: head.id, day, subject: `${head.driver || 'A driver'} has not started the first stop`,
        lines: [`${stopName(head)} was promised ${windowWords(head)}`, `Driver ${head.driver_phone || 'no number'}`] }, mail)) sent += 1;
    }
    if (started && !run.some((s) => s.status === 'arrived') && await notMoving(driverId, now)) {
      const bucket = Math.floor(minutesOfDay(now) / 120);
      if (await alertOnce(`still:${driverId}:${day}:${bucket}`, { day, subject: `${head.driver || 'A driver'} has not moved for 30 minutes`,
        lines: [`${run.filter((s) => !closed(s)).length} stops still to do`, `Driver ${head.driver_phone || 'no number'}`] }, mail)) sent += 1;
    }
  }
  return sent;
}

const lateBy = (s) => {
  const at = s.time_in || s.arrived_at;
  return at && s.w_end ? Math.round((new Date(at) - new Date(s.w_end)) / 60000) : 0;
};

async function apologies({ now, since }) {
  const day = torontoToday(now);
  const late = (await stopsOn(day)).filter((s) => ours(s) && closed(s) && lateBy(s) > LATE_AFTER_MIN
    && new Date(s.time_in || s.arrived_at).getTime() >= since);
  let made = 0;
  for (const s of late) {
    const title = `Apologise to ${s.customer_name || s.job_number}: we arrived ${lateBy(s)} minutes after the window`;
    const remedy = 'Call today and apologise. If they are unhappy, offer to credit the delivery fee (the owner decides).';
    const { rows } = await query(
      `INSERT INTO flow_delivery_stops (job_id, day, apology_at, apology) VALUES ($1,$2,now(),$3)
       ON CONFLICT (job_id, day) DO UPDATE SET apology_at = now(), apology = EXCLUDED.apology
       WHERE flow_delivery_stops.apology_at IS NULL RETURNING job_id`, [s.id, day, `${title}. ${remedy}`]);
    if (!rows.length) continue;
    made += 1;
    await noteJobEvent(s.id, 'apology_owed', title, { name: 'Automatic' });
    // Also on My Day when the client is on file there.
    try {
      const c = await query(`SELECT id FROM customers WHERE ($1 <> '' AND lower(email) = $1) OR ($2 <> '' AND phone_key = $2) ORDER BY id LIMIT 1`,
        [String(s.email || '').toLowerCase(), phoneKey(s.phone) || '']);
      if (c.rows[0]) {
        const { addTask } = await import('./crm');
        await addTask({ customerId: c.rows[0].id, title, note: remedy, dueOn: day, createdBy: 'delivery follow-up' });
      }
    } catch (e) { console.error('flow-delivery: apology task failed', e?.message || e); }
  }
  return made;
}

/** What needs a person before tomorrow. */
export async function tomorrowList({ now = new Date(), day = null, routes = false } = {}) {
  const date = day || addDays(torontoToday(now), 1);
  const stops = (await stopsOn(date)).filter((s) => !closed(s));
  const rows = [];
  for (const s of stops) {
    const why = [];
    if (s.change_at) why.push('asked to change the time');
    else if (s.bad_number) why.push('the text bounced, wrong number?');
    else if (s.asked_at && !s.confirmed_at) why.push('has not confirmed');
    else if (!s.asked_at && !ours(s)) why.push("client company's customer, call to confirm");
    else if (!s.asked_at && !s.confirmed_at) why.push('not asked yet');
    if (!phoneKey(s.phone)) why.push('NO PHONE NUMBER');
    if (!s.window_start && !s.window_end) why.push('no time window');
    if (!s.driver_id) why.push('no driver');
    if (why.length) rows.push({ id: s.id, jobNumber: s.job_number, name: s.customer_name, phone: s.phone, why: why.join('; '), line: `${stopName(s)}${s.phone ? ` (${s.phone})` : ''}: ${why.join('; ')}` });
  }
  if (routes) {
    for (const [driverId, run] of byDriver(stops)) {
      try {
        for (const l of await lateOnRun(date, driverId, run, { now })) {
          const s = run.find((x) => x.id === l.id);
          if (s) rows.push({ id: s.id, jobNumber: s.job_number, name: s.customer_name, phone: s.phone, why: `window cannot be kept (${l.minutes} min over)`, line: `${stopName(s)}: ${s.driver}'s run cannot keep this window, about ${l.minutes} minutes over` });
        }
      } catch (e) { console.error('flow-delivery: route check failed', e?.message || e); }
    }
  }
  return { day: date, stops: stops.length, rows };
}

async function eveningList({ now, mail }) {
  const p = await tomorrowList({ now, routes: true });
  if (!p.rows.length) return 0;
  return await alertOnce(`list:${p.day}`, { day: p.day, subject: `${p.rows.length} stops need a call for ${dayWords(p.day)}`, lines: p.rows.map((r) => r.line) }, mail) ? 1 : 0;
}

// ── Crew ────────────────────────────────────────────────────────────────────
async function autoOrder({ now }) {
  const day = addDays(torontoToday(now), 1);
  let n = 0;
  for (const [driverId, run] of byDriver(await stopsOn(day))) {
    // A dispatcher who numbered any of it is left alone.
    if (run.some((s) => s.seq != null) || run.length < 2) continue;
    if (!await claim(`order:${driverId}:${day}`, { day, kind: 'order', direction: 'crew' })) continue;
    await routeDay(day, driverId, 'auto', null, { now });
    n += 1;
  }
  return n;
}

async function crewTexts({ now, send }) {
  const day = addDays(torontoToday(now), 1);
  const stops = await stopsOn(day);
  const runs = new Map();
  for (const s of stops) for (const id of [s.driver_id, s.driver2_id].filter(Boolean)) runs.set(id, [...(runs.get(id) || []), s]);
  if (!runs.size) return 0;
  const { rows: people } = await query('SELECT id, phone FROM users WHERE id = ANY($1::int[])', [[...runs.keys()]]);
  const tickets = stops.map((s) => s.ticket_id).filter(Boolean);
  const parts = tickets.length
    ? (await query(`SELECT ticket_id, string_agg(parts_needed, ', ') AS parts FROM jobs
                     WHERE ticket_id = ANY($1::int[]) AND COALESCE(parts_needed,'') <> '' GROUP BY ticket_id`, [tickets])).rows
    : [];
  const partFor = new Map(parts.map((r) => [r.ticket_id, r.parts]));
  let sent = 0;
  for (const p of people) {
    const to = phoneKey(p.phone);
    if (!to) continue;
    const run = runs.get(p.id);
    const lines = run.map((s, i) => {
      const extra = [
        s.window_start ? clock(s.window_start) : '',
        partFor.get(s.ticket_id) ? `bring ${partFor.get(s.ticket_id)}` : '',
        (s.services || []).includes('haul_away') ? 'haul-away' : '',
        (s.services || []).includes('trade_in') ? 'trade-in' : ''
      ].filter(Boolean).join(', ');
      return `${i + 1}. ${s.city || s.address}${extra ? ` (${extra})` : ''}`;
    });
    const body = `Tomorrow, ${dayWords(day)}: ${run.length} stop${run.length === 1 ? '' : 's'}.\n${lines.join('\n')}\nQuestions? Ask the office tonight.`;
    const id = await claim(`crew:${p.id}:${day}`, { day, kind: 'crew_tomorrow', phone: to, body, direction: 'crew' });
    if (!id) continue;
    const r = await send({ to, body });
    if (r?.ok) { sent += 1; await query(`UPDATE flow_delivery_msgs SET status = 'sent' WHERE id = $1`, [id]); }
    else await query('DELETE FROM flow_delivery_msgs WHERE id = $1', [id]);
  }
  return sent;
}

// ── The pass (every 10 minutes) ─────────────────────────────────────────────
export async function cronTick({ now = new Date(), send = sendSms, mail = sendEmail, leg = driveMinutes } = {}) {
  if (!hasDb()) return { skipped: 'no database' };
  await ensureFlowDeliverySchema();
  const t = minutesOfDay(now);
  const day = isDaytime(now);
  const skip = new Set();
  const out = {};
  // [switch, is it the time, the job]. Order matters: late before "next", so a
  // client never gets both in one pass.
  const steps = [
    ['late', day, (c) => lateTexts(c)],
    ['next', day, (c) => nextTexts(c)],
    ['confirm', t >= 12 * 60 && t < 20 * 60, (c) => confirmTexts(c)],
    ['chase', t >= 18 * 60 && t < 20 * 60 + 30, (c) => chaseTexts(c)],
    ['morning', t >= 8 * 60 && t < 10 * 60, (c) => morningTexts(c)],
    ['rebook', day, (c) => rebookTexts(c)],
    ['thanks', day, (c) => thankTexts(c)],
    ['alerts', t >= 6 * 60 && t < 22 * 60, (c) => officeAlerts(c)],
    ['apology', true, (c) => apologies(c)],
    ['autoOrder', t >= 17 * 60 && t < 19 * 60, (c) => autoOrder(c)],
    ['crew5pm', t >= 17 * 60 && t < 20 * 60, (c) => crewTexts(c)],
    ['list', t >= 19 * 60 && t < 22 * 60, (c) => eveningList(c)]
  ];
  for (const [name, due, run] of steps) {
    try {
      if (!due || !await isOn(S[name])) continue;
      const since = Date.parse(await onSince(S[name].key) || '') || now.getTime() - 86400_000;
      out[name] = await run({ now, send, mail, leg, skip, since });
    } catch (e) {
      console.error(`flow-delivery ${name} failed`, e?.message || e);
      out[name] = `failed: ${e?.message || e}`;
    }
  }
  return out;
}

// ── A client's text to us (for /api/sms/inbound) ────────────────────────────
// Opt-out, opt-in and help keywords on their own stay with the usual handling.
const KEYWORD = /^(stop|stopall|unsubscribe|cancel|end|quit|optout|opt-out|remove|start|unstop|help|info)[.!]?$/i;
const YES = /^\s*(1(?![\da-z])|yes\b|y$|confirm(ed)?\b)/i;
const NO = /^\s*(2(?![\da-z])|change\b|reschedule\b)/i;
const WHERE = /\b(where|eta|how long|what time|when)\b/i;

/**
 * Returns the reply to text back ('' for none), or null when the message is not
 * about one of our stops and should be handled as usual.
 */
export async function flowDeliveryReply(from, body, { now = new Date(), media = [], mail = sendEmail, leg = driveMinutes } = {}) {
  const phone = phoneKey(from);
  const text = plain(body).slice(0, 600);
  const pictures = (media || []).length;
  if (!phone || KEYWORD.test(text) || (!text && !pictures) || !hasDb()) return null;
  await ensureFlowDeliverySchema();
  const today = torontoToday(now);
  const { rows } = await query(
    `SELECT j.id, j.phone, j.status, j.job_date::text AS day, f.asked_at, f.offered, f.confirmed_at
       FROM jobs j LEFT JOIN flow_delivery_stops f ON f.job_id = j.id AND f.day = j.job_date
      WHERE j.order_id IS NOT NULL AND j.type IN ('delivery','service_call') AND j.status <> 'cancelled'
        AND j.job_date BETWEEN $1::date - 2 AND $1::date + 7
      ORDER BY j.job_date, j.id`, [today]);
  const mine = rows.filter((r) => phoneKey(r.phone) === phone);
  const open = mine.find((r) => r.day >= today && !['done', 'failed'].includes(r.status));
  const missed = mine.find((r) => r.status === 'failed' && r.offered);
  const pick = /^\s*([abc])[.!)]?\s*$/i.exec(text);
  const hit = pick && missed ? missed : open;
  if (!hit) return null;
  const s = (await stopsOn(hit.day)).find((x) => x.id === hit.id);
  if (!s) return null;

  await claim(null, { jobId: s.id, day: s.day, kind: 'reply', phone, direction: 'in', body: `${text}${pictures ? ` [${pictures} picture(s), see Twilio] ${media.map((m) => m.url || m).join(' ')}` : ''}` });
  await noteJobEvent(s.id, 'client_reply', text || 'sent a picture', { name: s.customer_name || phone });
  const tell = (subject, more = []) => officeMail(`${subject}: ${stopName(s)}`,
    list([`They wrote: ${text || '(a picture)'}`, `Phone ${s.phone}`, `${dayWords(s.day)} ${windowWords(s)}`, ...more]), { send: mail });

  if (soundsAngry(text) && await isOn(S.angry)) {
    await officeMail(`Upset client: ${stopName(s)}`, list([`They wrote: ${text}`, `Phone ${s.phone}`]), { send: mail, to: SERVICE_EMAIL });
  }

  if (pick && hit === missed) {
    const slot = missed.offered['abc'.indexOf(pick[1].toLowerCase())];
    if (slot) {
      await touchStop(s.id, s.day, 'picked = $3, change_at = now()', [slot.words]);
      await tell('Rebook this missed stop', [`They picked ${slot.words}. Reopen it on the board and set that time.`]);
      return `Thank you. We have noted ${slot.words} and our office will confirm it. Bargain Bay`;
    }
  }
  const asked = s.asked_at && !s.change_at;
  if (NO.test(text)) {
    await touchStop(s.id, s.day, 'change_at = now(), confirmed_at = NULL');
    await tell('Client wants a different time');
    return `No problem. Someone from our office will call you to set another time. Or call ${SALES_PHONE}. Bargain Bay`;
  }
  if (YES.test(text) && asked) {
    await touchStop(s.id, s.day, 'confirmed_at = COALESCE(confirmed_at, now())');
    const extra = text.replace(YES, '').replace(/^[\s,.;:!-]+/, '');
    if (extra.length > 2) await keepNote(s, extra);
    return `Thank you, confirmed for ${dayWords(s.day)} ${windowWords(s)}. Bargain Bay`;
  }
  if (WHERE.test(text) && s.day === today && await isOn(S.where)) {
    const etas = await allEtas(await stopsOn(today), now, leg);
    const e = etas.get(s.id);
    if (s.status === 'arrived') return 'Our driver is at your address now. Bargain Bay';
    if (e?.evidence) {
      return `Your driver has ${e.ahead} stop${e.ahead === 1 ? '' : 's'} before yours and we expect to reach you about ${about(e.eta)}. Window: ${windowWords(s)}. Bargain Bay`;
    }
    return `Your ${noun(s)} is today ${windowWords(s)}. Our driver has not started the run yet. Call ${SALES_PHONE} with any questions. Bargain Bay`;
  }
  await keepNote(s, text || 'sent a picture');
  await tell('Client text');
  return '';
}

// On the stop card, and at the front of the stop's notes so it prints and shows
// on the driver's phone. In front, so a later invoice re-sync cannot swallow it.
async function keepNote(s, text) {
  const line = `CLIENT SAYS: ${text}`.slice(0, 400);
  try { await addNote({ jobId: s.id, body: line, by: { name: s.customer_name || 'Client (text)' } }); }
  catch (e) { console.error('flow-delivery: note failed', e?.message || e); }
  await query(`UPDATE jobs SET notes = left($2 || COALESCE(' | ' || NULLIF(notes,''), ''), 1000) WHERE id = $1`, [s.id, line]);
}

const soundsAngry = (t) => /\b(angry|furious|livid|irate|upset|ridiculous|unacceptable|worst|complain\w*|charge ?back|lawyer|small claims|police|bad review|scam\w*|where the hell|wtf)\b/i.test(t);

// ── Reports ─────────────────────────────────────────────────────────────────
export async function crewScores({ now = new Date(), days = 1 } = {}) {
  await ensureFlowDeliverySchema();
  const today = torontoToday(now);
  const { rows } = await query(
    `SELECT COALESCE(NULLIF(u.name,''), u.email, 'No driver') AS crew, j.status, j.fail_reason,
            f.asked_at, f.confirmed_at, f.reason,
            CASE WHEN j.window_end IS NOT NULL AND COALESCE(j.time_in, j.arrived_at) IS NOT NULL
                 THEN EXTRACT(EPOCH FROM (COALESCE(j.time_in, j.arrived_at) - ((j.job_date + j.window_end) ${TZ}))) / 60 END AS late_min,
            EXISTS (SELECT 1 FROM flow_delivery_msgs m WHERE m.job_id = j.id AND m.day = j.job_date
                     AND m.kind IN ('late1','late2','reason') AND m.status = 'sent') AS told,
            j.job_number, j.customer_name, j.job_date::text AS day
       FROM jobs j
       LEFT JOIN users u ON u.id = j.driver_id
       LEFT JOIN flow_delivery_stops f ON f.job_id = j.id AND f.day = j.job_date
      WHERE j.status IN ('done','failed') AND j.type <> 'return_to_base'
        AND j.job_date > $1::date - $2::int AND j.job_date <= $1::date
      ORDER BY j.job_date, j.id`, [today, Math.max(1, Number(days) || 1)]);
  const crews = new Map();
  const late = [];
  for (const r of rows) {
    const c = crews.get(r.crew) || { crew: r.crew, stops: 0, asked: 0, confirmed: 0, timed: 0, onTime: 0, late: 0, told: 0 };
    c.stops += 1;
    if (r.asked_at) c.asked += 1;
    if (r.asked_at && r.confirmed_at) c.confirmed += 1;
    if (r.late_min != null) {
      c.timed += 1;
      if (Number(r.late_min) <= 0) c.onTime += 1;
      if (Number(r.late_min) > LATE_AFTER_MIN) {
        c.late += 1;
        if (r.told) c.told += 1;
        late.push({ day: r.day, jobNumber: r.job_number, name: r.customer_name, crew: r.crew, minutes: Math.round(Number(r.late_min)), why: REASONS[r.reason]?.label || 'No reason tapped' });
      }
    }
    crews.set(r.crew, c);
  }
  return { crews: [...crews.values()], late };
}

const of = (a, b) => (b ? `${a} of ${b}` : 'none');

export async function reportSections({ now = new Date(), days = 1 } = {}) {
  const { crews, late } = await crewScores({ now, days });
  const why = new Map();
  for (const l of late) why.set(l.why, (why.get(l.why) || 0) + 1);
  return [
    { title: days > 1 ? `Crew score, last ${days} days` : 'Crew score today',
      lines: crews.map((c) => `${c.crew}: ${c.stops} stops, confirmed ${of(c.confirmed, c.asked)}, on time ${of(c.onTime, c.timed)}, told when late ${of(c.told, c.late)}`) },
    { title: 'Why stops ran late',
      lines: late.length ? [...[...why].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}: ${n}`),
        ...late.slice(-15).map((l) => `${l.day} ${l.jobNumber} ${l.name || ''}: ${l.minutes} min late (${l.crew}, ${l.why})`)] : [] }
  ];
}

// ── Actions ─────────────────────────────────────────────────────────────────
async function oneStop(jobId) {
  await ensureFlowDeliverySchema();
  const { rows } = await query('SELECT job_date::text AS day FROM jobs WHERE id = $1', [Number(jobId) || 0]);
  if (!rows[0]?.day) throw new Error('That stop was not found, or has no day.');
  const all = await stopsOn(rows[0].day);
  const s = all.find((x) => x.id === Number(jobId));
  if (!s) throw new Error('That stop was cancelled.');
  return { s, all };
}

// A driver may only act on a stop they are on.
async function myStop(jobId, actor) {
  const found = await oneStop(jobId);
  if (actor?.admin) return found;
  const { rows } = await query(
    `SELECT 1 FROM jobs j JOIN users u ON u.id IN (j.driver_id, j.driver2_id) WHERE j.id = $1 AND lower(u.email) = lower($2)`,
    [found.s.id, String(actor?.email || '')]);
  if (!rows.length) throw new Error('That stop is not assigned to you.');
  return found;
}

const officePhone = async () => {
  try { return await (await import('./delivery-calls')).officeNumber(); } catch { return SALES_PHONE; }
};

export async function crewReason({ jobId, reason }, actor, { now = new Date(), send = sendSms, mail = sendEmail, leg = driveMinutes } = {}) {
  const r = REASONS[reason];
  if (!r) throw new Error('Pick a reason.');
  const { s, all } = await myStop(jobId, actor);
  const who = actor?.name || actor?.email;
  await touchStop(s.id, s.day, 'reason = $3, reason_at = now()', [reason]);
  await noteJobEvent(s.id, 'crew_reason', r.label, actor);
  await officeMail(`${r.label}: ${who}`, list([`At ${stopName(s)}`, ...(s.driver_phone ? [`Driver ${s.driver_phone}`] : [])]), { send: mail });
  let texted = 0;
  if (await isOn(S.reason) && isDaytime(now) && s.day === torontoToday(now)) {
    const run = all.filter((x) => x.driver_id === s.driver_id);
    const waiting = run.filter((x) => !closed(x) && x.status !== 'arrived');
    const targets = (r.all ? waiting : waiting.slice(0, 1)).filter((x) => ours(x) && !x.change_at).slice(0, 12);
    const etas = targets.length ? await runEtas(run, now, leg) : new Map();
    for (const t of targets) {
      const e = etas.get(t.id);
      const body = `${LINE}hi ${first(t.customer_name)}, ${r.text}.${e ? ` We now expect to reach you about ${about(e.eta)}.` : ''} Questions? ${SALES_PHONE}`;
      if (await textStop(t, 'reason', body, { send, ref: `reason:${reason}:${t.id}:${t.day}`, eta: e ? e.eta.toISOString() : null, by: who }) === 'sent') texted += 1;
    }
  }
  return { ok: true, texted, message: texted ? `Office told. ${texted} client${texted === 1 ? '' : 's'} texted.` : 'Office told.' };
}

export async function clientNotHome({ jobId }, actor, { now = new Date(), send = sendSms, mail = sendEmail } = {}) {
  const { s } = await myStop(jobId, actor);
  if (closed(s)) throw new Error('That stop is already closed.');
  await touchStop(s.id, s.day, 'not_home_at = COALESCE(not_home_at, $3)', [now.toISOString()]);
  await noteJobEvent(s.id, 'client_not_home', `${WAIT_MINUTES} minute timer started`, actor);
  let texted = false;
  if (ours(s) && await isOn(S.notHome) && isDaytime(now)) {
    texted = await textStop(s, 'not_home', `${LINE}hi ${first(s.customer_name)}, our driver is at your address and cannot reach you. We can wait ${WAIT_MINUTES} minutes. Please call ${SALES_PHONE} or reply to this text.`, { send, by: actor?.name }) === 'sent';
  }
  await officeMail(`Client not home: ${stopName(s)}`, list([`Phone ${s.phone || 'none'}`, `Driver ${s.driver || ''} ${s.driver_phone || ''}`]), { send: mail });
  return { ok: true, texted, phone: s.phone, waitMinutes: WAIT_MINUTES, message: `${texted ? 'Text sent. ' : ''}Now call them. Wait ${WAIT_MINUTES} minutes.` };
}

export async function notHomeNext({ jobId }, actor, { now = new Date(), leg = driveMinutes } = {}) {
  const { s, all } = await myStop(jobId, actor);
  if (!s.not_home_at) return { ok: true, next: 'none' };
  const left = Math.max(0, Math.ceil(WAIT_MINUTES * 60 - (now - new Date(s.not_home_at)) / 1000));
  const run = all.filter((x) => x.driver_id === s.driver_id);
  const after = run.find((x) => !closed(x) && x.id !== s.id && x.w_end);
  // The van is at this door now: the next stop is reached after the wait and the drive.
  const eta = after ? new Date(now.getTime() + left * 1000 + (await leg(s, after)) * 60000) : null;
  const atRisk = !!(eta && eta > new Date(after.w_end));
  if (left && !atRisk) return { ok: true, next: 'wait', secondsLeft: left, message: 'Wait, and keep calling.' };
  return { ok: true, next: 'leave', secondsLeft: left,
    message: `${atRisk ? `Leave now: ${after.job_number} will be late.` : 'You can leave.'} Tap "Couldn't", then "Nobody home". The office rebooks it.` };
}

export async function clientUpset({ jobId }, actor, { send = sendSms, mail = sendEmail } = {}) {
  const { s } = await myStop(jobId, actor);
  await noteJobEvent(s.id, 'client_upset', 'Crew brought the office in', actor);
  await officeMail(`Upset client at the door: ${stopName(s)}`, list([`Call ${s.phone || 'no phone'} now`, `Crew: ${actor?.name || actor?.email}`]), { send: mail });
  const office = await officePhone();
  if (phoneKey(office)) await send({ to: phoneKey(office), body: `Upset client now at ${stopName(s)}. Call them: ${s.phone || 'no phone'}. Crew: ${actor?.name || ''}` });
  return { ok: true, say: UPSET_LINE, office };
}

export async function crewInfo({ jobId }, actor) {
  const { s } = await myStop(jobId, actor);
  const { rows } = await query(
    `SELECT body, by_name, at FROM flow_delivery_msgs WHERE job_id = $1 AND day = $2 AND kind = 'office' ORDER BY at`, [s.id, s.day]);
  return { ok: true, office: await officePhone(), upsetLine: UPSET_LINE, notHomeAt: s.not_home_at, messages: rows };
}

export async function messageCrew({ jobId, text }, actor, { send = sendSms } = {}) {
  const { s } = await oneStop(jobId);
  const words = plain(text).slice(0, 400);
  if (!words) throw new Error('Write the message first.');
  const { rows } = await query('SELECT phone FROM users WHERE id = ANY($1::int[])', [[s.driver_id, s.driver2_id].filter(Boolean)]);
  const phones = rows.map((r) => phoneKey(r.phone)).filter(Boolean);
  if (!phones.length) throw new Error('Nobody on this stop has a mobile number.');
  const body = `Office, about ${stopName(s)}: ${words}`;
  let sent = 0;
  for (const to of phones) if ((await send({ to, body }))?.ok) sent += 1;
  if (!sent) throw new Error('The text did not go. Call the driver.');
  await claim(null, { jobId: s.id, day: s.day, kind: 'office', direction: 'crew', body: words, by: actor?.name || actor?.email });
  await noteJobEvent(s.id, 'office_message', words, actor);
  return { ok: true, sent };
}

export async function askPhoto({ jobId }, actor, { now = new Date(), send = sendSms } = {}) {
  const { s } = await oneStop(jobId);
  if (!ours(s)) throw new Error("This is a client company's customer. Call them instead.");
  if (!await isOn(S.confirm)) throw new Error('Client texts for deliveries are switched off.');
  if (!isDaytime(now)) throw new Error('It is too late to text a client. Try after 8am.');
  const r = await textStop(s, 'photo_ask', `${LINE}hi ${first(s.customer_name)}, to plan your ${noun(s)}, could you reply with a photo of your entrance, stairs or the doorway? Thank you.`, { send, by: actor?.name });
  if (r !== 'sent') throw new Error(r === 'bad' ? 'The number did not accept the text.' : 'Not sent: already asked, no phone, or they opted out.');
  return { ok: true };
}

/** Everything said to or by the client on a stop, oldest first. */
export async function stopLog({ jobId }) {
  const { s } = await oneStop(jobId);
  const items = [];
  const add = async (sql, params, shape) => {
    try { for (const r of (await query(sql, params)).rows) items.push(shape(r)); }
    catch (e) { console.error('flow-delivery: log part unreadable', e?.message || e); }
  };
  await add(`SELECT direction, body, status, at FROM flow_delivery_msgs WHERE job_id = $1 AND direction IN ('in','out') ORDER BY at`, [s.id],
    (r) => ({ at: r.at, who: r.direction === 'in' ? 'Client wrote' : r.status === 'failed' ? 'Text FAILED' : 'We texted', text: r.body }));
  await add(`SELECT job, body, at FROM manager_auto_sends WHERE job IN ('window_text','late_text') AND sent_to = $1
               AND at >= $2::date - 2 AND at < $2::date + 2
               AND NOT EXISTS (SELECT 1 FROM flow_delivery_msgs m WHERE m.body = manager_auto_sends.body)`, [phoneKey(s.phone) || '', s.day],
    (r) => ({ at: r.at, who: 'We texted', text: r.body }));
  await add(`SELECT direction, driver_name, duration_sec, created_at FROM delivery_calls WHERE job_id = $1`, [s.id],
    (r) => ({ at: r.created_at, who: r.direction === 'in' ? 'Client rang' : `${r.driver_name || 'Driver'} rang`, text: r.duration_sec ? `${r.duration_sec}s, recorded` : 'no recording' }));
  await add(`SELECT body, received_at FROM client_texts WHERE job_id = $1`, [s.id],
    (r) => ({ at: r.received_at, who: 'Client wrote (delivery line)', text: r.body }));
  items.sort((a, b) => new Date(a.at) - new Date(b.at));
  return { ok: true, jobNumber: s.job_number, items, end: 'Anything not listed here, the system did not send.' };
}

export async function board({ date } = {}, { now = new Date(), leg = driveMinutes } = {}) {
  await ensureFlowDeliverySchema();
  const today = torontoToday(now);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? String(date) : today;
  const stops = await stopsOn(day);
  const etas = day === today ? await allEtas(stops, now, leg) : new Map();
  const { rows: owed } = await query(
    `SELECT f.job_id, f.day::text AS day, f.apology FROM flow_delivery_stops f
      WHERE f.apology_at IS NOT NULL AND f.apology_done_at IS NULL ORDER BY f.apology_at DESC LIMIT 30`);
  const manager = await getSetting('manager_auto', {});
  return {
    day, today,
    doubleTextWarning: !!(manager?.window_text?.on && await isOn(S.confirm)),
    stops: stops.map((s) => {
      const e = etas.get(s.id);
      return {
        id: s.id, jobNumber: s.job_number, name: s.customer_name, city: s.city, phone: s.phone, driver: s.driver,
        window: windowWords(s), status: s.status, ours: ours(s),
        state: stopState(s, e?.evidence ? e.eta : null, now),
        eta: e?.evidence && !closed(s) ? about(e.eta) : null,
        confirm: s.change_at ? 'wants a change' : s.confirmed_at ? 'confirmed' : s.bad_number ? 'bad number' : s.asked_at ? 'no reply' : 'not asked',
        reason: REASONS[s.reason]?.label || null, picked: s.picked
      };
    }),
    apologies: owed.map((o) => ({ jobId: o.job_id, day: o.day, text: o.apology })),
    attention: (await tomorrowList({ now })).rows
  };
}

async function apologyDone({ jobId, day }) {
  await ensureFlowDeliverySchema();
  await query('UPDATE flow_delivery_stops SET apology_done_at = now() WHERE job_id = $1 AND day = $2', [Number(jobId), String(day)]);
  return { ok: true };
}

async function officeConfirmed({ jobId }, actor) {
  const { s } = await oneStop(jobId);
  await touchStop(s.id, s.day, 'confirmed_at = COALESCE(confirmed_at, now()), change_at = NULL');
  await noteJobEvent(s.id, 'confirmed', 'Confirmed by phone', actor);
  return { ok: true };
}

const staff = (handler) => ({ who: 'staff', handler });
const driver = (handler) => ({ who: 'driver', handler });

export const ACTIONS = {
  delivery_board: staff((b) => board(b)),
  delivery_log: staff((b) => stopLog(b)),
  delivery_room: staff((b) => windowRoom(b.date)),
  delivery_check_day: staff((b) => tomorrowList({ day: /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || '')) ? b.date : null, routes: true })),
  delivery_scores: staff((b) => crewScores({ days: b.days })),
  delivery_confirmed: staff((b, a) => officeConfirmed(b, a)),
  delivery_ask_photo: staff((b, a) => askPhoto(b, a)),
  delivery_message_crew: staff((b, a) => messageCrew(b, a)),
  delivery_apology_done: staff((b) => apologyDone(b)),
  delivery_crew_reason: driver((b, a) => crewReason(b, a)),
  delivery_not_home: driver((b, a) => clientNotHome(b, a)),
  delivery_not_home_next: driver((b, a) => notHomeNext(b, a)),
  delivery_client_upset: driver((b, a) => clientUpset(b, a)),
  delivery_crew_info: driver((b, a) => crewInfo(b, a))
};
