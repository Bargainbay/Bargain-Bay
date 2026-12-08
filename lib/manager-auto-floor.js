// The Manager's floor checks: the same shape as JOBS / PLANS in manager-auto-rules
// and manager-auto-plans, run by the same runner (lib/manager-auto.js).
//
// Nothing here is ever sent to a customer. Each job is quiet unless something is
// wrong, and EACH PROBLEM IS REPORTED ONCE: a message's ref is the list of the
// problems in it, so the next pass reads the send ledger and leaves those out. A
// send that failed releases its claim, so those problems come back.
//
// Do NOT import manager-auto* from here: they merge these objects in.
import { createHash } from 'node:crypto';
import { query } from './db';
import { torontoToday, money, SERVICE_EMAIL, dispatchDesk } from './constants';
import { SITE_URL } from './site';
import { brandFor } from './brands';
import { linkToken } from './links';

export const JOBS_FLOOR = {
  driver_not_started: { label: '8:30: a driver with stops who has not started a shift', audience: 'owner', defaultOn: true, hours: [8, 12], cap: 1 },
  fuel_check: { label: 'Weekly: fuel money that does not match the distance driven', audience: 'owner', defaultOn: true, hours: [9, 13], cap: 1, weekday: 'Mon' },
  floor_stuck: { label: 'Units in cleaning or repair over five days', audience: 'office', defaultOn: true, hours: [9, 13], cap: 1 },
  part_arrived: { label: 'Text the tech when a unit\'s parts have arrived', audience: 'staff', defaultOn: false, hours: [8, 19], cap: 10 },
  listing_gaps: { label: 'Units with no photos or no price', audience: 'office', defaultOn: false, hours: [10, 14], cap: 1 },
  partner_ads_up: { label: 'Partner Facebook ads still up for sold units', audience: 'office', defaultOn: true, hours: [9, 13], cap: 1 },
  repeat_service: { label: 'A second service call for the same unit or customer', audience: 'owner', defaultOn: true, hours: [8, 20], cap: 1 },
  imports_waiting: { label: 'CDA and Freightcom work not on the dispatch board', audience: 'office', defaultOn: true, hours: [9, 19], cap: 1 },
  payment_link_check: { label: 'The invoice payment link still opens', audience: 'owner', defaultOn: true, hours: [8, 12], cap: 2 },
  friday_wrong: { label: 'Friday: only what went wrong this week and what it cost', audience: 'owner', defaultOn: true, hours: [15, 20], cap: 1, weekday: 'Fri' }
};

const STUCK_DAYS = 5;
const FUEL_OVER = 1.35;          // times the van's own usual cost per km
const MAX_PER_MESSAGE = 150;     // keeps the ledger's primary key under the index limit

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const list = (rows) => `<ul>${rows.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const mondayOf = (iso) => addDays(iso, -((new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7));
const torontoHHMM = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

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

// problems: [{ key, line }] -> the ones never reported, or null.
async function fresh(job, problems) {
  if (!problems.length) return null;
  const done = await reported(job);
  const todo = problems.filter((p) => !done.has(mark(p.key)));
  if (!todo.length) return null;
  const take = todo.slice(0, MAX_PER_MESSAGE);
  return { ref: take.map((p) => mark(p.key)).join('.'), lines: take.map((p) => p.line), more: todo.length - take.length };
}

async function email(job, problems, { to, subject, intro = '', link = '', linkText = 'Open' }) {
  const f = await fresh(job, problems);
  if (!f) return [];
  const title = typeof subject === 'function' ? subject(f.lines.length) : subject;
  return [{
    ref: f.ref, channel: 'email', to, subject: title, label: title,
    body: f.lines.join('\n'),
    html: `${intro ? `<p>${esc(intro)}</p>` : ''}${list(f.lines)}${f.more ? `<p>${f.more} more will follow.</p>` : ''}${link ? `<p><a href="${link}">${esc(linkText)}</a></p>` : ''}`
  }];
}

// ── 7. 8:30, stops to run and no shift ──────────────────────────────────────
async function driverNotStarted({ now = new Date() } = {}) {
  if (torontoHHMM(now) < '08:30') return [];
  const day = torontoToday(now);
  const { rows } = await query(
    `SELECT u.id, COALESCE(u.name, u.email) AS name, count(*)::int AS stops, min(j.window_start)::text AS first
       FROM jobs j JOIN users u ON u.id = j.driver_id OR u.id = j.driver2_id
      WHERE j.job_date = $1::date AND j.status NOT IN ('done','failed','cancelled') AND j.type <> 'return_to_base'
        AND NOT EXISTS (SELECT 1 FROM driver_shifts s WHERE s.user_id = u.id
              AND ((s.started_at AT TIME ZONE 'America/Toronto')::date = $1::date
                   OR (s.ended_at IS NULL AND s.started_at > $2::timestamptz - interval '16 hours')))
      GROUP BY u.id, u.name, u.email ORDER BY 2`, [day, now.toISOString()]);
  const f = await fresh('driver_not_started', rows.map((r) => ({
    key: `${r.id}:${day}`, line: `${r.name} (${plural(r.stops, 'stop')}${r.first ? `, first window ${r.first.slice(0, 5)}` : ''})`
  })));
  if (!f) return [];
  const speak = `no shift started yet by ${f.lines.join(', ')}`;
  return [{ ref: f.ref, channel: 'owner', to: 'you', severe: false, speak, label: speak, body: `Manager: ${speak}.` }];
}

// ── 8. Fuel against distance, the van against its own past ──────────────────
// Only periods where EVERY driving shift has both odometer readings count.
const complete = (v) => v && v.vehicleId && v.shifts > 0 && v.shiftsWithKm === v.shifts && v.km > 0 && v.fuelPaidBy !== 'carrier';

export async function fuelMismatches({ now = new Date() } = {}) {
  const { mileageReport } = await import('./shifts');
  const today = torontoToday(now);
  const recent = await mileageReport({ from: addDays(today, -14), to: addDays(today, -1) });
  const past = [];
  for (let w = 0; w < 8; w += 1) {
    past.push(await mileageReport({ from: addDays(today, -21 - w * 7), to: addDays(today, -15 - w * 7) }));
  }
  const out = [];
  for (const v of recent.vehicles) {
    if (!complete(v) || v.km < 300 || v.fills < 2 || !(v.spend > 0)) continue;
    const weeks = past.map((p) => p.vehicles.find((x) => x.vehicleId === v.vehicleId)).filter(complete);
    const km = weeks.reduce((a, x) => a + x.km, 0);
    const spend = weeks.reduce((a, x) => a + x.spend, 0);
    if (weeks.length < 3 || km < 500 || !(spend > 0)) continue;
    const usual = spend / km;
    const rate = v.spend / v.km;
    if (rate < usual * FUEL_OVER) continue;
    out.push({ vehicleId: v.vehicleId, name: v.name, km: v.km, spend: v.spend, rate, usual, extra: v.spend - usual * v.km });
  }
  return out;
}

async function fuelCheck(ctx) {
  const week = mondayOf(torontoToday(ctx.now || new Date()));
  const rows = await fuelMismatches(ctx);
  return email('fuel_check', rows.map((r) => ({
    key: `${r.vehicleId}:${week}`,
    line: `${r.name}: ${money(r.spend)} of fuel for ${r.km} km in two weeks, ${money(r.rate)} a km against its usual ${money(r.usual)}. About ${money(r.extra)} more than usual.`
  })), {
    to: SERVICE_EMAIL, subject: (n) => `Fuel does not match the distance on ${plural(n, 'van')}`,
    intro: 'Check the fuel receipts and odometer readings. A tank filled just before the period can cause this.',
    link: `${SITE_URL}/admin/dispatch`, linkText: 'Open dispatch'
  });
}

// ── 9 and 10 read the refurb floor in RS Ops ────────────────────────────────
async function readFloor({ floor, fetcher } = {}) {
  if (floor) return floor();
  const { fetchFloor } = await import('./exec-data');
  return fetchFloor(fetcher || fetch, 2);
}
const blindFloor = (job, error, now) => email(job,
  [{ key: `blind:${mondayOf(torontoToday(now))}`, line: `RS Ops could not be read: ${error}` }],
  { to: SERVICE_EMAIL, subject: 'I cannot check the refurb floor' });

const unitName = (u) => `${u.id}${u.model ? ` (${u.model})` : ''}`;

async function floorStuck(ctx) {
  const now = ctx.now || new Date();
  const f = await readFloor(ctx);
  if (!f.ok) return blindFloor('floor_stuck', f.error, now);
  const rows = f.units
    .filter((u) => (u.status === 'repair' || u.status === 'cleaning') && Number.isFinite(Date.parse(u.since || '')))
    .map((u) => ({ u, days: Math.floor((now.getTime() - Date.parse(u.since)) / 86400_000) }))
    .filter((x) => x.days > STUCK_DAYS)
    .sort((a, b) => b.days - a.days);
  return email('floor_stuck', rows.map(({ u, days }) => ({
    key: `${u.id}:${u.status}:${u.since}`,
    line: `${unitName(u)}: in ${u.status} ${days} days${u.own === false ? ' (a client\'s unit)' : ''}`
  })), { to: SERVICE_EMAIL, subject: (n) => `${plural(n, 'unit')} stuck in cleaning or repair` });
}

// RS Ops moves a unit from "parts" to "repair" when its parts are marked in. The
// feed shows only today's status, so we remember who we saw waiting.
export async function ensureFloorSchema() {
  await query(`CREATE TABLE IF NOT EXISTS manager_floor_parts (
    unit_id text PRIMARY KEY, waiting_since timestamptz NOT NULL, seen_at timestamptz NOT NULL, left_at timestamptz)`);
}

async function arrivedUnits(units, now) {
  await ensureFloorSchema();
  const at = now.toISOString();
  const waiting = units.filter((u) => u.status === 'parts').map((u) => String(u.id));
  const repair = new Map(units.filter((u) => u.status === 'repair').map((u) => [String(u.id), u]));
  for (const id of waiting) {
    await query(
      `INSERT INTO manager_floor_parts (unit_id, waiting_since, seen_at) VALUES ($1,$2,$2)
       ON CONFLICT (unit_id) DO UPDATE SET seen_at = EXCLUDED.seen_at, left_at = NULL,
         waiting_since = CASE WHEN manager_floor_parts.left_at IS NULL THEN manager_floor_parts.waiting_since ELSE EXCLUDED.waiting_since END`,
      [id, at]);
  }
  // Seen waiting within a day and now in repair = the parts just came in. After a
  // longer gap nobody can say when it happened, so nothing is claimed.
  await query(
    `UPDATE manager_floor_parts SET left_at = $2
      WHERE left_at IS NULL AND unit_id = ANY($1::text[]) AND seen_at > $2::timestamptz - interval '24 hours'`,
    [[...repair.keys()], at]);
  const { rows } = await query(
    `SELECT unit_id, waiting_since FROM manager_floor_parts
      WHERE left_at > $1::timestamptz - interval '3 days' ORDER BY left_at`, [at]);
  return rows.filter((r) => repair.has(r.unit_id))
    .map((r) => ({ ...repair.get(r.unit_id), episode: new Date(r.waiting_since).getTime() }));
}

async function techsWithPhones() {
  const { getTechConfig } = await import('./tech-manager');
  const { staffByEmail } = await import('./staff-texts');
  const out = [];
  for (const p of (await getTechConfig()).people) {
    const s = await staffByEmail(p.email);
    if (s?.phoneKey) out.push({ email: p.email, name: p.names?.[0] || s.name, phone: s.phoneKey });
  }
  return out;
}

async function partArrived(ctx) {
  const now = ctx.now || new Date();
  const f = await readFloor(ctx);
  if (!f.ok) return blindFloor('part_arrived', f.error, now);
  const units = await arrivedUnits(f.units, now);
  if (!units.length) return [];
  const techs = await techsWithPhones();
  if (!techs.length) {
    return email('part_arrived', units.map((u) => ({ key: `office:${u.id}:${u.episode}`, line: `${unitName(u)}: parts are in, back in repair` })),
      { to: SERVICE_EMAIL, subject: 'Parts arrived, and no tech has a phone number set', intro: 'Add the techs on the Tech Manager list to have them texted.' });
  }
  const out = [];
  for (const t of techs) {
    const m = await fresh('part_arrived', units.map((u) => ({ key: `${t.email}:${u.id}:${u.episode}`, line: unitName(u) })));
    if (!m) continue;
    const shown = m.lines.slice(0, 6).join(', ') + (m.lines.length > 6 ? ` and ${m.lines.length - 6} more` : '');
    out.push({ ref: m.ref, channel: 'sms', to: t.phone, label: `${t.name}: ${shown}`,
      body: `Bargain Bay: ${t.name}, parts are in for ${shown}. Back in the repair queue in RS Ops.` });
  }
  return out;
}

// ── 11. No photo of the unit, or no price ───────────────────────────────────
async function photosReadable(fetcher = fetch) {
  // The photo list silently reads "no photos" when RS Ops is down, so check first.
  try {
    const res = await fetcher(process.env.RSOPS_FEED_URL || 'https://rs-ops.vercel.app/api/storefront', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    return res.ok && Array.isArray((await res.json()).items);
  } catch { return false; }
}

async function unpricedRows({ trackerRows } = {}) {
  let rows = trackerRows;
  if (!rows) {
    const s = await import('./sheets');
    if (!s.sheetsConfigured()) return [];
    rows = s.readTrackerRows;
  }
  const { isSellableStatus, normStatus, IN_PROGRESS_STATUSES } = await import('./csv');
  const num = (v) => Number(String(v || '').replace(/[^0-9.]/g, '')) || 0;
  return (await rows()).filter((r) => isSellableStatus(r.status) && !IN_PROGRESS_STATUSES.includes(normStatus(r.status)) && !(num(r.price) > 0));
}

async function listingGaps(ctx) {
  const problems = [];
  try {
    for (const r of await unpricedRows(ctx)) {
      problems.push({ key: `price:${r.sku}`, line: `${r.sku} ${r.make || ''} ${r.model || ''}: no price, so not on the website` });
    }
  } catch (e) {
    console.error('manager-auto: tracker unreadable', e?.message || e);
    problems.push({ key: `blind:${mondayOf(torontoToday(ctx.now || new Date()))}`, line: 'I could not read the tracker for missing prices' });
  }
  if (await photosReadable(ctx.fetcher)) {
    const need = ctx.needPhotos || (await import('./photo-queue')).unitsNeedingPhotos;
    for (const u of (await need()).units) {
      problems.push({ key: `photo:${u.sku}`, line: `${u.sku} ${u.make} ${u.model}: no photo of the unit${u.spot ? ` (at ${u.spot})` : ''}` });
    }
  }
  return email('listing_gaps', problems, {
    to: SERVICE_EMAIL, subject: (n) => `${plural(n, 'listing')} missing a photo or price`,
    link: `${SITE_URL}/admin/photos`, linkText: 'Open Photos'
  });
}

// ── 13. Partner ads still up. Only partner posts are recorded anywhere. ─────
// The partners are already told each evening; this tells the office who has not
// acted after two days.
async function partnerAdsUp({ now = new Date() } = {}) {
  const { rows } = await query(
    `SELECT member_email, sku, gone_at, floor(extract(epoch FROM $1::timestamptz - gone_at) / 86400)::int AS days
       FROM affiliate_posts WHERE taken_down_at IS NULL AND gone_at < $1::timestamptz - interval '48 hours'
      ORDER BY gone_at`, [now.toISOString()]);
  return email('partner_ads_up', rows.map((r) => ({
    key: `${r.member_email}:${r.sku}:${new Date(r.gone_at).getTime()}`,
    line: `${r.sku}: ${r.member_email} still has it posted, ${r.days} days after it sold or came off sale`
  })), {
    to: SERVICE_EMAIL, subject: (n) => `${plural(n, 'partner ad')} still up for sold units`,
    intro: 'Partner posts only. Your own Facebook posts are not recorded, so I cannot check those.'
  });
}

// ── 17. Back again ──────────────────────────────────────────────────────────
async function repeatService({ now = new Date() } = {}) {
  const digits = (c) => `right(regexp_replace(coalesce(${c},''), '[^0-9]', '', 'g'), 10)`;
  const { rows } = await query(
    `SELECT n.id, n.ticket_number, n.customer_name, n.appliance, n.issue,
            p.ticket_number AS prev_number, p.id AS prev_id, p.appliance AS prev_appliance,
            to_char(p.opened_at AT TIME ZONE 'America/Toronto', 'Mon DD') AS prev_on,
            (n.order_id IS NOT NULL AND p.order_id = n.order_id) AS same_order
       FROM service_tickets n
       JOIN LATERAL (
         SELECT * FROM service_tickets p
          WHERE p.id < n.id AND p.status <> 'cancelled' AND p.opened_at > n.opened_at - interval '365 days'
            AND ((n.order_id IS NOT NULL AND p.order_id = n.order_id)
              OR (length(${digits('n.phone')}) = 10 AND ${digits('p.phone')} = ${digits('n.phone')})
              OR (coalesce(n.email,'') <> '' AND lower(p.email) = lower(n.email)))
          ORDER BY p.id DESC LIMIT 1) p ON true
      WHERE n.status <> 'cancelled' AND n.opened_at > $1::timestamptz - interval '7 days'
      ORDER BY n.id`, [now.toISOString()]);
  return email('repeat_service', rows.map((r) => ({
    key: `t:${r.id}`,
    line: `${r.customer_name || 'no name'}, ${r.ticket_number || `ticket ${r.id}`} (${r.appliance || 'unit not named'}): called before on ${r.prev_on}, ${r.prev_number || `ticket ${r.prev_id}`} (${r.prev_appliance || 'unit not named'})${r.same_order ? ', same sale' : ''}`
  })), { to: SERVICE_EMAIL, subject: (n) => `${plural(n, 'repeat service call')}`, link: `${SITE_URL}/admin/dispatch`, linkText: 'Open dispatch' });
}

// ── 18. Client work read in but not on the board ────────────────────────────
// A watcher that cannot read at all already emails the desk, and the health
// email covers its schedule. This is the work that WAS read and then sat.
async function importsWaiting({ now = new Date() } = {}) {
  const { rows } = await query(
    `SELECT id, batch_number, source_name, status, overrides, jsonb_array_length(rows) AS n, coalesce(cardinality(job_ids), 0) AS added,
            floor(extract(epoch FROM $1::timestamptz - created_at) / 3600)::int AS hours
       FROM import_batches
      WHERE created_by IN ('freightcom-watch','cda-watch')
        AND ((status = 'draft' AND created_at < $1::timestamptz - interval '3 hours')
          OR (status = 'approved' AND decided_at > $1::timestamptz - interval '7 days'))
      ORDER BY id`, [now.toISOString()]);
  const problems = [];
  for (const b of rows) {
    const name = `${b.batch_number || `import ${b.id}`} ${b.source_name || ''}`.trim();
    if (b.status === 'draft') {
      problems.push({ key: `draft:${b.id}`, line: `${name}: ${plural(b.n, 'row')} waiting ${b.hours < 48 ? `${b.hours} hours` : `${Math.floor(b.hours / 24)} days`} for approval` });
    } else {
      const dropped = Object.values(b.overrides || {}).filter((o) => o?.drop).length;
      const missing = b.n - dropped - b.added;
      if (missing > 0) problems.push({ key: `short:${b.id}`, line: `${name}: approved, but ${plural(missing, 'row')} never reached the board` });
    }
  }
  return email('imports_waiting', problems, {
    to: dispatchDesk(), subject: 'Client work is not on the board',
    link: `${SITE_URL}/admin/dispatch`, linkText: 'Open the Import tab'
  });
}

// ── 19. Can a customer still open the link we send them to pay? ─────────────
// Scheduled jobs are NOT checked here: the daily health email does that.
async function paymentLinkCheck({ now = new Date(), fetcher = fetch } = {}) {
  const { rows } = await query(
    `SELECT DISTINCT ON (COALESCE(brand,'bargain_bay')) COALESCE(brand,'bargain_bay') AS brand, number
       FROM invoices WHERE status IN ('open','partial') AND number IS NOT NULL
      ORDER BY COALESCE(brand,'bargain_bay'), id DESC`);
  const bad = [];
  for (const r of rows) {
    const url = `${brandFor(r.brand).url()}/invoice/${encodeURIComponent(r.number)}`;
    let why = '';
    try {
      const res = await fetcher(`${url}?t=${linkToken('invoice', r.number)}`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (!res.ok) why = `answers ${res.status}`;
      else {
        const page = await res.text();
        if (page.includes('Find your invoice')) why = 'asks the customer to prove who they are';
        else if (!page.includes(r.number)) why = 'opens without the invoice on it';
      }
    } catch (e) { why = `did not open (${e?.message || 'no answer'})`; }
    if (why) bad.push({ brand: r.brand, number: r.number, url, why });
  }
  const week = mondayOf(torontoToday(now));
  return email('payment_link_check', bad.map((b) => ({ key: `${b.brand}:${week}`, line: `The link for ${b.number} ${b.why}: ${b.url}` })),
    { to: SERVICE_EMAIL, subject: 'The payment link on invoices is broken' });
}

// ── 20. Friday: what went wrong, and what it cost ───────────────────────────
// Only money that is on record is added up. Nothing is estimated.
export async function weekProblems({ now = new Date() } = {}) {
  const to = torontoToday(now);
  const from = mondayOf(to);
  const lines = [];
  let cost = 0;
  const blind = [];
  const day = (c) => `(${c} AT TIME ZONE 'America/Toronto')::date BETWEEN $1::date AND $2::date`;
  const read = async (label, sql) => {
    try { return (await query(sql, [from, to])).rows; }
    catch (e) { console.error(`manager-auto friday: ${label}`, e?.message || e); blind.push(label); return []; }
  };

  const stops = await read('stops', `SELECT job_number, customer_name, status, fail_reason, pod_form, pay_amount::float AS pay FROM jobs
      WHERE job_date BETWEEN $1::date AND $2::date AND type <> 'return_to_base' AND status IN ('done','failed') ORDER BY job_date, id`);
  const failed = stops.filter((s) => s.status === 'failed' && s.fail_reason !== 'rescheduled');
  if (failed.length) {
    const pay = failed.reduce((a, s) => a + (s.pay || 0), 0);
    cost += pay;
    lines.push(`${plural(failed.length, 'stop')} failed (${failed.map((s) => `${s.job_number} ${s.customer_name || ''}`.trim()).slice(0, 6).join(', ')})${pay ? `: ${money(pay)} of stop pay` : ': driver time and fuel not priced'}`);
  }
  const damaged = stops.filter((s) => {
    let f = s.pod_form;
    if (typeof f === 'string') { try { f = JSON.parse(f); } catch { f = null; } }
    return f?.propertyDamageFree === 'no' || f?.productDamageFree === 'no' || s.fail_reason === 'damaged';
  });
  if (damaged.length) lines.push(`Damage reported on ${damaged.map((s) => s.job_number).join(', ')}: no cost recorded`);

  const refunds = await read('refunds', `SELECT i.number, r.amount::float AS amount, r.reason FROM invoice_refunds r JOIN invoices i ON i.id = r.invoice_id
      WHERE ${day('r.created_at')} ORDER BY r.amount DESC`);
  if (refunds.length) {
    const total = refunds.reduce((a, r) => a + r.amount, 0);
    cost += total;
    lines.push(`${money(total)} refunded or credited on ${refunds.slice(0, 6).map((r) => `${r.number}${r.reason ? ` (${String(r.reason).slice(0, 60)})` : ''}`).join(', ')}`);
  }
  const ratings = await read('ratings', `SELECT order_number, rating, comment FROM order_ratings WHERE rating <= 2 AND ${day('created_at')}`);
  for (const r of ratings) lines.push(`${r.order_number} rated ${r.rating} of 5${r.comment ? `: ${String(r.comment).slice(0, 120)}` : ''}`);

  const rejected = await read('door money', `SELECT invoice_number, amount::float AS amount, by_name FROM job_collections WHERE status = 'rejected' AND ${day('collected_at')}`);
  if (rejected.length) lines.push(`${money(rejected.reduce((a, r) => a + r.amount, 0))} reported collected at the door and not accepted (${rejected.map((r) => `${r.invoice_number || 'no invoice'} ${r.by_name || ''}`.trim()).join(', ')}): check it is still being collected`);

  const calls = await read('service calls', `SELECT customer_name, appliance FROM service_tickets WHERE order_id IS NOT NULL AND status <> 'cancelled' AND ${day('opened_at')}`);
  if (calls.length) lines.push(`${plural(calls.length, 'service call')} on units we sold (${calls.map((c) => `${c.customer_name || 'no name'}${c.appliance ? `, ${c.appliance}` : ''}`).slice(0, 5).join('; ')})`);

  return { from, to, lines, cost: Math.round(cost * 100) / 100, blind };
}

async function fridayWrong(ctx) {
  const w = await weekProblems(ctx);
  if (!w.lines.length && !w.blind.length) return [];
  const lines = [...w.lines, ...(w.blind.length ? [`I could not check: ${w.blind.join(', ')}`] : [])];
  const subject = `What went wrong this week: ${money(w.cost)} on record`;
  return [{ ref: w.from, channel: 'email', to: SERVICE_EMAIL, subject, label: subject, body: lines.join('\n'),
    html: `<p>${esc(w.from)} to ${esc(w.to)}.</p>${list(lines)}<p><b>Cost on record: ${money(w.cost)}</b> (refunds and recorded stop pay only).</p>` }];
}

export const PLANS_FLOOR = {
  driver_not_started: driverNotStarted, fuel_check: fuelCheck, floor_stuck: floorStuck, part_arrived: partArrived,
  listing_gaps: listingGaps, partner_ads_up: partnerAdsUp, repeat_service: repeatService,
  imports_waiting: importsWaiting, payment_link_check: paymentLinkCheck, friday_wrong: fridayWrong
};
