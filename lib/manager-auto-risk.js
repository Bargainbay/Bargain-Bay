// The Manager's risk checks: the same shape as JOBS / PLANS in manager-auto-rules
// and manager-auto-plans, run by the same runner (lib/manager-auto.js).
//
// Everything goes to the owner or office, by email, never to a customer. Each job
// is quiet unless something is wrong, and EACH PROBLEM IS REPORTED ONCE: a
// message's ref is the list of the problems in it. Plans only READ. A source that
// cannot be read says so (once a month), never "all fine".
//
// Already covered elsewhere, so NOT repeated here:
//   - a driver with stops and no shift (driver_not_started)
//   - somebody not clocked out (nightly_loose_ends and the evening "still working?")
//   - a backup that is failing now (the daily health email)
// Workshop seats are NOT checked: seats and payments live in the rssolutions.ca
// app, which has no door that reports them.
//
// Do NOT import manager-auto* from here: they merge these objects in.
import { createHash } from 'node:crypto';
import { query } from './db';
import { torontoToday, money, SERVICE_EMAIL, MAX_SHIFT_HOURS, LEDGER_START_DEFAULT } from './constants';
import { getSetting } from './settings';
import { notMoneyOnlySql } from './supplier-payments';
import { SITE_URL } from './site';

export const JOBS_RISK = {
  risk_staff_late: { label: 'Warehouse or office staff not clocked in at their usual time', audience: 'office', defaultOn: true, hours: [9, 18], cap: 1 },
  risk_overtime: { label: 'Someone heading into overtime this week (44 hours)', audience: 'owner', defaultOn: true, hours: [9, 21], cap: 1 },
  risk_truck_night: { label: 'A truck moving between 10pm and 5am', audience: 'owner', defaultOn: true, hours: [0, 24], cap: 1 },
  risk_expiry: { label: 'Insurance, plates or a driver licence expiring (only dates you have told me)', audience: 'owner', defaultOn: true, hours: [8, 12], cap: 1 },
  // Off: sales already gets an email for every abandoned cart.
  risk_big_cart: { label: 'An abandoned cart over $1,000', audience: 'owner', defaultOn: false, hours: [9, 20], cap: 1 },
  risk_consignment_owed: { label: 'A consignment vendor owed for over 14 days', audience: 'owner', defaultOn: true, hours: [9, 12], cap: 1 },
  risk_warranty_ending: { label: 'Open service call on a unit whose warranty is ending', audience: 'office', defaultOn: true, hours: [9, 13], cap: 1 },
  risk_backup_missed: { label: 'A whole day with no off-site backup that the health email would miss', audience: 'owner', defaultOn: true, hours: [8, 12], cap: 1 },
  risk_month_end: { label: 'Month-end items still open', audience: 'owner', defaultOn: true, hours: [9, 12], cap: 1 }
};

const OVERTIME_AT = 44;          // Ontario
const OVERTIME_WARN = 38;
const BIG_CART = 1000;
const VENDOR_DAYS = 14;
const MAX_PER_MESSAGE = 100;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const mondayOf = (iso) => addDays(iso, -((new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7));
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const fold = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const TZ = `AT TIME ZONE 'America/Toronto'`;
const todayOf = (ctx) => torontoToday(ctx.now || new Date());
const nowOf = (ctx) => ctx.now || new Date();
const minutesOf = (d) => {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d).split(':').map(Number);
  return h * 60 + m;
};
const clockOf = (mins) => `${Math.floor(mins / 60) % 12 || 12}:${String(mins % 60).padStart(2, '0')} ${mins < 720 ? 'am' : 'pm'}`;

// ── Once each ───────────────────────────────────────────────────────────────
const mark = (key) => createHash('sha1').update(String(key)).digest('base64url').slice(0, 10);

async function reported(job) {
  try {
    const { rows } = await query('SELECT ref FROM manager_auto_sends WHERE job = $1', [job]);
    return new Set(rows.flatMap((r) => String(r.ref).split('.')));
  } catch (e) {
    if (/does not exist/i.test(e?.message || '')) return new Set();
    throw e; // unreadable ledger: send nothing rather than repeat everything
  }
}

const unread = (what, e, today) => {
  console.error(`manager-risk: ${what} unreadable`, e?.message || e);
  return { key: `unread:${what}:${today.slice(0, 7)}`, line: `I could not check ${what} (${String(e?.message || e).slice(0, 150)}). Do not read that as all fine.` };
};

// problems: [{ key, line }] -> one email of the ones never reported, or nothing.
async function digest(job, problems, { subject, intro = '', link = '' }) {
  if (!problems.length) return [];
  const done = await reported(job);
  const todo = problems.filter((p) => !done.has(mark(p.key))).slice(0, MAX_PER_MESSAGE);
  if (!todo.length) return [];
  const lines = todo.map((p) => p.line);
  const title = typeof subject === 'function' ? subject(lines.length) : subject;
  return [{
    ref: todo.map((p) => mark(p.key)).join('.'), channel: 'email', to: SERVICE_EMAIL, subject: title, label: title, body: lines.join('\n'),
    html: `${intro ? `<p>${esc(intro)}</p>` : ''}<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>${link ? `<p><a href="${SITE_URL}${link}">Open it</a></p>` : ''}`
  }];
}

// ── 1. Late to start ────────────────────────────────────────────────────────
// No schedule is stored, so "late" is judged on their own habit: they worked this
// weekday in at least three of the last four weeks and are an hour past their
// usual start. Drivers with stops are driver_not_started's.
async function staffLate(ctx) {
  const now = nowOf(ctx);
  const today = todayOf(ctx);
  const problems = [];
  try {
    const days = [7, 14, 21, 28].map((n) => addDays(today, -n));
    const { rows: past } = await query(
      `SELECT e.id, COALESCE(NULLIF(e.name,''), e.email) AS name, e.email, (s.started_at ${TZ})::date::text AS day, MIN(s.started_at) AS first
         FROM staff_shifts s JOIN employees e ON e.id = s.employee_id
        WHERE e.active AND (s.started_at ${TZ})::date::text = ANY($1::text[])
        GROUP BY e.id, e.name, e.email, 4`, [days]);
    const people = new Map();
    for (const r of past) {
      const p = people.get(r.id) || { id: r.id, name: r.name, email: r.email, starts: [] };
      p.starts.push(minutesOf(new Date(r.first)));
      people.set(r.id, p);
    }
    const late = [...people.values()].filter((p) => p.starts.length >= 3).map((p) => {
      const s = [...p.starts].sort((a, b) => a - b);
      return { ...p, usual: s[Math.floor(s.length / 2)] };
    }).filter((p) => minutesOf(now) >= p.usual + 60);
    if (late.length) {
      const { rows: inToday } = await query(
        `SELECT employee_id AS id FROM staff_shifts
          WHERE (started_at ${TZ})::date = $1::date OR (ended_at IS NULL AND started_at > $2::timestamptz - interval '16 hours')`,
        [today, now.toISOString()]);
      // On the driver app today, or has stops today (then it is driver_not_started's).
      const { rows: driving } = await query(
        `SELECT u.email, u.name FROM users u
          WHERE EXISTS (SELECT 1 FROM driver_shifts s WHERE s.user_id = u.id AND (s.started_at ${TZ})::date = $1::date)
             OR EXISTS (SELECT 1 FROM jobs j WHERE j.job_date = $1::date AND j.status <> 'cancelled' AND (j.driver_id = u.id OR j.driver2_id = u.id))`,
        [today]);
      const here = new Set(inToday.map((r) => r.id));
      for (const p of late) {
        if (here.has(p.id)) continue;
        if (driving.some((d) => String(d.email).toLowerCase() === String(p.email).toLowerCase() || (fold(d.name) && fold(d.name) === fold(p.name)))) continue;
        problems.push({ key: `late:${p.id}:${today}`, line: `${p.name}: not clocked in; usually starts about ${clockOf(p.usual)} on this day` });
      }
    }
  } catch (e) { problems.push(unread('who has clocked in', e, today)); }
  return digest('risk_staff_late', problems, {
    subject: (n) => `${plural(n, 'person')} not clocked in at their usual time`,
    intro: 'No schedule or time off is recorded here, so this is judged on their own last four weeks.', link: '/admin/hours'
  });
}

// ── 2. Overtime ─────────────────────────────────────────────────────────────
// Both clocks, overlapping time counted once. A forgotten shift is not counted.
const unionHours = (spans) => {
  let total = 0; let end = -Infinity;
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }
  return total / 3600_000;
};

async function overtime(ctx) {
  const now = nowOf(ctx);
  const today = todayOf(ctx);
  const week = mondayOf(today);
  const problems = [];
  const people = [];
  const personFor = (email, name) => {
    const e = String(email || '').toLowerCase();
    let p = people.find((x) => x.emails.has(e));
    if (!p && fold(name)) {
      const same = people.filter((x) => x.fold === fold(name));
      if (same.length === 1) p = same[0];
    }
    if (!p) { p = { name: name || email, fold: fold(name), emails: new Set(), spans: [], open: 0 }; people.push(p); }
    p.emails.add(e);
    return p;
  };
  const add = (p, r) => {
    const a = new Date(r.started_at).getTime();
    const b = r.ended_at ? new Date(r.ended_at).getTime() : now.getTime();
    if (b - a > MAX_SHIFT_HOURS * 3600_000) p.open += 1;
    else if (b > a) p.spans.push([a, b]);
  };
  const range = `(s.started_at ${TZ})::date BETWEEN $1::date AND $2::date`;
  try {
    const { rows } = await query(
      `SELECT e.email, e.name, s.started_at, s.ended_at FROM staff_shifts s JOIN employees e ON e.id = s.employee_id WHERE ${range}`, [week, today]);
    for (const r of rows) add(personFor(r.email, r.name), r);
  } catch (e) { problems.push(unread('the staff clock', e, today)); }
  try {
    const { rows } = await query(
      `SELECT u.email, u.name, s.started_at, s.ended_at FROM driver_shifts s JOIN users u ON u.id = s.user_id
        WHERE ${range} AND NOT COALESCE((to_jsonb(u)->>'paid_as_owner')::boolean, false)`, [week, today]);
    for (const r of rows) add(personFor(r.email, r.name), r);
  } catch (e) { problems.push(unread('the driver clock', e, today)); }
  for (const p of people) {
    const h = unionHours(p.spans);
    if (h < OVERTIME_WARN) continue;
    const over = h > OVERTIME_AT;
    problems.push({
      key: `${over ? 'over' : 'soon'}:${[...p.emails].sort()[0]}:${week}`,
      line: `${p.name}: ${h.toFixed(1)} hours since Monday, ${over ? `${(h - OVERTIME_AT).toFixed(1)} over ${OVERTIME_AT}` : `${(OVERTIME_AT - h).toFixed(1)} left before overtime`}${p.open ? ` (${plural(p.open, 'forgotten shift')} not counted)` : ''}`
    });
  }
  return digest('risk_overtime', problems, { subject: (n) => `Overtime this week: ${plural(n, 'person')} to look at`, link: '/admin/hours' });
}

// ── 3. A truck moving at night ──────────────────────────────────────────────
// Only vans with a tracker. A van with its driver clocked in is a late run.
const km = (a, b) => {
  const r = Math.PI / 180;
  const x = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(x));
};

async function truckNight(ctx) {
  const now = nowOf(ctx);
  const today = todayOf(ctx);
  const problems = [];
  try {
    const { rows } = await query(
      `SELECT p.vehicle_id, v.name, p.lat::float AS lat, p.lng::float AS lng, p.speed_kmh::float AS speed, p.at,
              ((p.at ${TZ}) - interval '5 hours')::date::text AS night
         FROM driver_pings p JOIN vehicles v ON v.id = p.vehicle_id
        WHERE p.at > $1::timestamptz - interval '24 hours' AND p.at <= $1::timestamptz
          AND (extract(hour FROM p.at ${TZ}) >= 22 OR extract(hour FROM p.at ${TZ}) < 5)
          AND COALESCE(p.accuracy_m, 0) <= 200
          AND NOT EXISTS (SELECT 1 FROM driver_shifts s WHERE s.vehicle_id = p.vehicle_id AND s.driving
                AND s.started_at <= p.at AND (s.ended_at IS NULL OR s.ended_at >= p.at) AND s.started_at > p.at - interval '16 hours')
        ORDER BY p.vehicle_id, p.at`, [now.toISOString()]);
    const trips = new Map();
    for (const r of rows) {
      const k = `${r.vehicle_id}:${r.night}`;
      if (!trips.has(k)) trips.set(k, []);
      trips.get(k).push(r);
    }
    for (const [k, pts] of trips) {
      const far = Math.max(...pts.map((p) => km(pts[0], p)));
      const fast = pts.filter((p) => p.speed >= 10);
      if (fast.length < 2 && far < 1) continue;
      const moving = fast.length ? fast : pts;
      const top = Math.max(0, ...fast.map((p) => p.speed));
      problems.push({
        key: `truck:${k}`,
        line: `${pts[0].name}: moving on the night of ${pts[0].night}, ${clockOf(minutesOf(new Date(moving[0].at)))} to ${clockOf(minutesOf(new Date(moving[moving.length - 1].at)))}, up to ${far.toFixed(1)} km from where it started${top ? `, top ${Math.round(top)} km/h` : ''}, with nobody clocked in on it`
      });
    }
  } catch (e) { problems.push(unread('the truck trackers', e, today)); }
  return digest('risk_truck_night', problems, { subject: 'A truck moved after hours', link: '/admin/dispatch' });
}

// ── 4. Expiring papers ──────────────────────────────────────────────────────
export const EXPIRY_KINDS = { insurance: 'insurance', plate: 'plate sticker', licence: 'driver licence' };

export async function ensureExpirySchema() {
  await query(`CREATE TABLE IF NOT EXISTS manager_expiries (
    id serial PRIMARY KEY, kind text NOT NULL CHECK (kind IN ('insurance','plate','licence')),
    subject text NOT NULL, subject_key text NOT NULL, expires_on date NOT NULL,
    set_by text, set_at timestamptz NOT NULL DEFAULT now(), UNIQUE (kind, subject_key))`);
}

export async function listExpiries(today = torontoToday()) {
  try {
    const { rows } = await query(
      `SELECT id, kind, subject, expires_on::text AS expires_on, (expires_on - $1::date)::int AS days FROM manager_expiries ORDER BY expires_on, id`, [today]);
    return rows;
  } catch (e) {
    if (/does not exist/i.test(e?.message || '')) return []; // nothing has ever been recorded
    throw e;
  }
}

async function expiry(ctx) {
  const today = todayOf(ctx);
  const problems = [];
  try {
    for (const r of await listExpiries(today)) {
      if (r.days > 30) continue;
      const stage = r.days < 0 ? 'expired' : r.days <= 7 ? 'week' : 'month';
      const when = r.days < 0 ? `EXPIRED ${plural(-r.days, 'day')} ago` : r.days === 0 ? 'expires today' : `expires in ${plural(r.days, 'day')}`;
      problems.push({ key: `exp:${r.id}:${r.expires_on}:${stage}`, line: `${r.subject}: ${EXPIRY_KINDS[r.kind]} ${when} (${r.expires_on})` });
    }
  } catch (e) { problems.push(unread('expiry dates', e, today)); }
  return digest('risk_expiry', problems, { subject: (n) => `${plural(n, 'document')} expiring`, intro: 'Once renewed, tell your Manager the new date.' });
}

// ── 6. A big cart left behind ───────────────────────────────────────────────
async function bigCart(ctx) {
  const today = todayOf(ctx);
  const problems = [];
  try {
    // abandonedCarts answers "none" when it cannot read, so check it can first.
    await query('SELECT 1 FROM cart_sessions, products, clearance, orders LIMIT 0');
    const { abandonedCarts } = await import('./abandoned-carts');
    for (const c of await abandonedCarts({ limit: 300 })) {
      if (!(c.availableTotal > BIG_CART)) continue;
      const units = c.units.filter((u) => u.state === 'available').map((u) => u.sku).join(', ');
      problems.push({ key: `cart:${c.id}:${c.generation ?? 0}`, line: `${c.name || c.email || c.phone}: ${money(c.availableTotal)} still for sale (${units}). ${[c.phone, c.email].filter(Boolean).join(', ')}` });
    }
  } catch (e) { problems.push(unread('abandoned carts', e, today)); }
  return digest('risk_big_cart', problems, { subject: (n) => `${plural(n, 'abandoned cart')} over $1,000`, intro: 'Phone or email them yourself. Nothing has been sent to them.', link: '/admin/dashboard' });
}

// ── 7. Consignment vendor waiting ───────────────────────────────────────────
// The money is owed from the day the unit sold. One line per vendor.
async function consignmentOwed(ctx) {
  const today = todayOf(ctx);
  const problems = [];
  try {
    const { rows } = await query(
      `SELECT c.sku, c.vendor, COALESCE(c.cost,0)::float AS cost, (p.sold_at ${TZ})::date::text AS sold, ($1::date - (p.sold_at ${TZ})::date)::int AS days
         FROM consignment_units c JOIN products p ON p.sku = c.sku
        WHERE c.paid_on IS NULL AND p.sold_at IS NOT NULL AND (p.sold_at ${TZ})::date < $1::date - ${VENDOR_DAYS}
        ORDER BY p.sold_at, c.sku`, [today]);
    const done = await reported('risk_consignment_owed');
    const vendors = new Map();
    for (const r of rows) {
      const k = fold(r.vendor) || 'unnamed';
      if (!vendors.has(k)) vendors.set(k, { name: r.vendor || 'Unnamed vendor', units: [] });
      vendors.get(k).units.push(r);
    }
    // One ledger mark per unit, one line per vendor.
    const fresh = [];
    for (const v of vendors.values()) {
      const unsaid = v.units.filter((u) => !done.has(mark(`c:${u.sku}:${u.sold}`)));
      if (!unsaid.length) continue;
      const total = v.units.reduce((a, u) => a + u.cost, 0);
      const skus = v.units.slice(0, 8).map((u) => u.sku).join(', ') + (v.units.length > 8 ? ` and ${v.units.length - 8} more` : '');
      fresh.push({ units: unsaid, line: `${v.name}: ${money(total)} on record as unpaid for ${plural(v.units.length, 'sold unit')}, the oldest sold ${v.units[0].days} days ago (${skus})` });
    }
    if (fresh.length) {
      const lines = fresh.map((f) => f.line);
      const subject = `Consignment owed over ${VENDOR_DAYS} days`;
      return [{
        ref: fresh.flatMap((f) => f.units).slice(0, MAX_PER_MESSAGE * 2).map((u) => mark(`c:${u.sku}:${u.sold}`)).join('.'),
        channel: 'email', to: SERVICE_EMAIL, subject, label: subject, body: lines.join('\n'),
        html: `<p>If one was already paid, mark it paid so the books agree.</p><ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul><p><a href="${SITE_URL}/admin/reports/ledger">Open it</a></p>`
      }];
    }
  } catch (e) { problems.push(unread('consignment stock', e, today)); }
  return digest('risk_consignment_owed', problems, { subject: 'I could not check consignment', link: '/admin/reports/ledger' });
}

// ── 8. Complaint open, warranty running out ─────────────────────────────────
// Only tickets tied to one of our sales. Term: what the invoice records, else
// 3 months for a refurbished unit, else 12.
async function warrantyEnding(ctx) {
  const today = todayOf(ctx);
  const problems = [];
  try {
    const { rows } = await query(
      `WITH t AS (
         SELECT s.id, s.ticket_number, s.customer_name, s.appliance, o.order_number,
                (COALESCE(o.delivered_at, o.created_at) ${TZ})::date AS start, (s.opened_at ${TZ})::date AS opened,
                (SELECT MIN(ii.warranty_months) FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
                  WHERE i.order_id = o.id AND i.status <> 'void' AND ii.warranty_months > 0) AS recorded,
                EXISTS (SELECT 1 FROM order_items oi JOIN products p ON p.sku = oi.sku WHERE oi.order_id = o.id AND p.condition = 'Refurbished') AS refurb
           FROM service_tickets s JOIN orders o ON o.id = s.order_id
          WHERE s.status IN ('open','awaiting_parts','scheduled') AND o.status NOT IN ('cancelled','refunded')),
       e AS (SELECT t.*, (t.start + make_interval(months => COALESCE(t.recorded, CASE WHEN t.refurb THEN 3 ELSE 12 END)))::date AS ends FROM t)
       SELECT id, ticket_number, customer_name, appliance, order_number, recorded, refurb, ends::text AS ends, (ends - $1::date)::int AS days
         FROM e WHERE ends - $1::date BETWEEN -14 AND 30 AND opened <= ends ORDER BY ends, id`, [today]);
    for (const r of rows) {
      const assumed = r.recorded ? '' : ` (no term on the sale; I assumed ${r.refurb ? 3 : 12} months)`;
      problems.push({
        key: `w:${r.id}:${r.ends}:${r.days < 0 ? 'ended' : 'soon'}`,
        line: `${r.ticket_number || `ticket ${r.id}`} ${r.customer_name || 'no name'}, ${r.appliance || 'unit not named'} (${r.order_number}): still open, warranty ${r.days < 0 ? `ended ${r.ends}, after they raised it` : `ends ${r.ends}`}${assumed}`
      });
    }
  } catch (e) { problems.push(unread('service calls against warranty', e, today)); }
  return digest('risk_warranty_ending', problems, { subject: (n) => `${plural(n, 'open service call')} with warranty running out`, link: '/admin/dispatch' });
}

// ── 9. A day with no backup ─────────────────────────────────────────────────
// A backup that is failing NOW is the health email's. This is only the day lost
// before it recovered, which that email no longer sees.
async function backupMissed(ctx) {
  const env = ctx.env || process.env;
  if (!env.BACKUP_DRIVE_FOLDER_ID) return []; // the health email says this daily
  const today = todayOf(ctx);
  const yesterday = addDays(today, -1);
  const problems = [];
  try {
    const { rows: [h] } = await query(
      `SELECT ((last_ok_at ${TZ})::date >= $1::date) AS recovered FROM cron_heartbeats WHERE name = 'backup-offsite'`, [today]);
    if (h?.recovered) {
      const { rows: [d] } = await query(`SELECT runs, fails FROM cron_daily WHERE name = 'backup-offsite' AND day = $1::date`, [yesterday]);
      let why = '';
      if (d) { if (d.runs > 0 && d.fails >= d.runs) why = `all ${plural(d.runs, 'run')} failed`; }
      else {
        const { rows: [earlier] } = await query(`SELECT 1 AS x FROM cron_daily WHERE name = 'backup-offsite' AND day < $1::date LIMIT 1`, [yesterday]);
        if (earlier) why = 'it did not run at all';
      }
      if (why) problems.push({ key: `backup:${yesterday}`, line: `No off-site backup succeeded on ${yesterday} (${why}). It is working again today.` });
    }
  } catch (e) { problems.push(unread('the backup record', e, today)); }
  return digest('risk_backup_missed', problems, { subject: `No backup on ${yesterday}` });
}

// ── 10. Month end ───────────────────────────────────────────────────────────
// Last month, from the 3rd to the 20th. Each item is said once per month.
async function monthEnd(ctx) {
  const now = nowOf(ctx);
  const today = todayOf(ctx);
  const day = Number(today.slice(8));
  if (day < 3 || day > 20) return [];
  const to = addDays(`${today.slice(0, 7)}-01`, -1);
  const from = `${to.slice(0, 7)}-01`;
  const start = String((await getSetting('ledger_start', LEDGER_START_DEFAULT)) || LEDGER_START_DEFAULT);
  if (to < start) return [];
  const between = (c) => `${c} BETWEEN $1::date AND $2::date`;
  const long = `interval '${Number(MAX_SHIFT_HOURS)} hours'`;
  const shiftSql = (table, where) => `SELECT count(*)::int AS n FROM ${table} WHERE ${between(`(started_at ${TZ})::date`)} AND ${where}`;
  const items = [
    ['bank_out', 'bank payments', `SELECT count(*)::int AS n, COALESCE(-SUM(amount),0)::float AS total FROM bank_activity WHERE amount < 0 AND pending = false AND ${between('activity_date')}`,
      (r) => `${plural(r.n, 'payment')} out of the bank (${money(r.total)}) not sorted, so in no profit figure`],
    ['bank_in', 'money received', `SELECT count(*)::int AS n, COALESCE(SUM(amount),0)::float AS total FROM bank_activity WHERE amount > 0 AND pending = false AND COALESCE(income_category,'') = '' AND ${between('activity_date')}`,
      (r) => `${plural(r.n, 'deposit')} (${money(r.total)}) not labelled`],
    ['unconfirmed', 'unconfirmed expenses', `SELECT count(*)::int AS n FROM expenses WHERE reviewed_at IS NULL AND ${between('incurred_on')}`,
      (r) => `${plural(r.n, 'expense')} filed on a guess and not confirmed`],
    ['hst', 'HST on expenses', `SELECT count(*)::int AS n FROM expenses WHERE tax IS NULL AND ${notMoneyOnlySql('expenses')} AND ${between('incurred_on')}`,
      (r) => `${plural(r.n, 'expense')} with no HST answer`],
    ['staff_open', 'staff shifts', shiftSql('staff_shifts', `(ended_at IS NULL AND started_at < $3::timestamptz - ${long} OR ended_at - started_at > ${long})`),
      (r) => `${plural(r.n, 'staff shift')} left open or too long, so not costed`, true],
    ['driver_open', 'driver shifts', shiftSql('driver_shifts', `(ended_at IS NULL AND started_at < $3::timestamptz - ${long} OR ended_at - started_at > ${long})`),
      (r) => `${plural(r.n, 'driver shift')} left open or too long, so not costed`, true],
    ['stops', 'unclosed stops', `SELECT count(*)::int AS n FROM jobs WHERE status NOT IN ('done','failed','cancelled') AND ${between('job_date')}`,
      (r) => `${plural(r.n, 'stop')} never closed`],
    ['door', 'door money', `SELECT count(*)::int AS n, COALESCE(SUM(amount),0)::float AS total FROM job_collections WHERE status = 'pending' AND ${between(`(collected_at ${TZ})::date`)}`,
      (r) => `${money(r.total)} collected at the door (${r.n}) still not confirmed`]
  ];
  const problems = [];
  for (const [key, what, sql, line, needsNow] of items) {
    try {
      const { rows: [r] } = await query(sql, needsNow ? [from, to, now.toISOString()] : [from, to]);
      if (r?.n > 0) problems.push({ key: `me:${from}:${key}`, line: line(r) });
    } catch (e) { problems.push(unread(what, e, today)); }
  }
  const name = new Date(`${from}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return digest('risk_month_end', problems, { subject: (n) => `Month end, ${name}: ${plural(n, 'item')} still open`, link: '/admin/financial' });
}

export const PLANS_RISK = {
  risk_staff_late: staffLate, risk_overtime: overtime, risk_truck_night: truckNight, risk_expiry: expiry,
  risk_big_cart: bigCart, risk_consignment_owed: consignmentOwed, risk_warranty_ending: warrantyEnding,
  risk_backup_missed: backupMissed, risk_month_end: monthEnd
};
