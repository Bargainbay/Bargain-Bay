// What each automatic job WOULD send right now. Reads only: nothing in this file
// sends, claims or changes anything, which is what makes the preview honest.
// Each plan returns [{ ref, channel, to, body, subject?, html?, severe?, label }].
import { PLANS_BRAINMONEY } from './manager-brain-money';
import { PLANS_CO } from './manager-brain-company';
import { PLANS_MN } from './manager-next-money';
import { PLANS_CU } from './manager-next-customer';
import { PLANS_TM } from './manager-next-team';
import { PLANS_ST } from './manager-next-stock';
import { PLANS_TR } from './manager-more-trust';
import { PLANS_AH } from './manager-more-ahead';
import { PLANS_CS } from './manager-more-customers';
import { PLANS_FL } from './manager-more-floor';
import { PLANS_YOU } from './manager-more-owner';
import { PLANS_CL } from './manager-third-clients';
import { PLANS_WB } from './manager-third-web';
import { PLANS_AS } from './manager-third-aftersale';
import { PLANS_RK } from './manager-third-risk';
import { PLANS_TV } from './manager-third-team';
import { PLANS_VA } from './manager-vac-decide';
import { PLANS_VD } from './manager-vac-day';
import { PLANS_VY } from './manager-vac-money';
import { PLANS_VC } from './manager-vac-customers';
import { PLANS_GG } from './manager-grow-gaps';
import { PLANS_GS } from './manager-grow-sales';
import { PLANS_GC } from './manager-grow-clients';
import { PLANS_GF } from './manager-grow-floor';
import { PLANS_GH } from './manager-grow-self';
import { PLANS_HW } from './manager-next40-workshop';
import { PLANS_HP } from './manager-next40-partners';
import { PLANS_HC } from './manager-next40-selling';
import { PLANS_HR } from './manager-next40-records';
import { PLANS_HT } from './manager-next40-time';
import { PLANS_FV } from './manager-five';
import { PLANS_RISK } from './manager-auto-risk';
import { PLANS_SERVICE } from './manager-auto-service';
import { PLANS_FLOOR } from './manager-auto-floor';
import { PLANS_MONEY } from './manager-auto-money';
import { query } from './db';
import { torontoToday, phoneKey, money, SALES_PHONE, SERVICE_EMAIL, dispatchDesk } from './constants';
import { ensureJobSchema, balancesForOrders, FAIL_REASONS } from './jobs';
import { cashAtTheDoor } from './cash-at-the-door';
import { consentStatus } from './consent';
import { brandFor } from './brands';
import { linkToken } from './links';
import { SITE_URL } from './site';
import {
  addDays, windowMessage, lateMessage, leadMessage, reminderStage, soundsAngry, soundsSevere
} from './manager-auto-rules';
import { PLANS_C100 } from './manager-hundred';
import { driverRuns, callListText } from './call-list';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const list = (rows) => `<ul>${rows.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`;
const OPEN = `j.status NOT IN ('done','failed','cancelled')`;

// An opt-out is respected even for their own delivery. Unreadable means no text.
export async function textBlocked(phone) {
  const key = phoneKey(phone);
  if (!key) return true;
  try { return (await consentStatus([key], 'sms')).get(key)?.basis === 'withdrawn'; }
  catch (e) { console.error('manager-auto: consent unreadable', e?.message || e); return true; }
}

const stopName = (j) => `${j.job_number} ${j.customer_name || 'no name'}${j.city ? `, ${j.city}` : ''}`;

// balance on the invoice, plus cash at the door that no invoice knows about
async function moneyOn(stops) {
  const balances = await balancesForOrders(stops.map((s) => s.order_id).filter(Boolean));
  return new Map(stops.map((s) => {
    const balance = balances.get(s.order_id)?.balanceDue || 0;
    const cash = cashAtTheDoor({ collectCash: s.collect_cash, collectCashNote: s.collect_cash_note, notes: s.notes });
    return [s.id, { balance, cash, total: balance + (cash?.amount || 0) }];
  }));
}

async function openStops(day) {
  await ensureJobSchema();
  const { rows } = await query(
    `SELECT j.id, j.job_number, j.type, j.status, j.customer_name, j.city, j.address, j.phone, j.driver_id, j.order_id, j.notes,
            j.collect_cash, j.collect_cash_note, j.window_start::text AS window_start, j.window_end::text AS window_end,
            COALESCE(u.name, u.email) AS driver
       FROM jobs j LEFT JOIN users u ON u.id = j.driver_id
      WHERE j.job_date = $1::date AND ${OPEN} AND j.type <> 'return_to_base'
      ORDER BY j.window_start NULLS LAST, j.id`, [day]);
  return rows;
}

// ── 11. Tomorrow: propose, and raise only the problems ───────────────────────
export async function tomorrowProblems({ now = new Date() } = {}) {
  const day = addDays(torontoToday(now), 1);
  const stops = await openStops(day);
  const owing = await moneyOn(stops);
  const load = new Map();
  for (const s of stops) {
    if (!s.driver_id) continue;
    const d = load.get(s.driver_id) || { name: s.driver, stops: 0, cities: new Set() };
    d.stops += 1; if (s.city) d.cities.add(s.city.toLowerCase());
    load.set(s.driver_id, d);
  }
  const problems = [];
  for (const s of stops) {
    const bad = [];
    if (!s.driver_id) {
      const drivers = [...load.values()];
      const near = drivers.filter((d) => s.city && d.cities.has(s.city.toLowerCase()));
      const pick = (near.length ? near : drivers).sort((a, b) => a.stops - b.stops)[0];
      bad.push(pick ? `no driver (suggest ${pick.name}${near.length ? ', already going to that city' : ', lightest run'})` : 'no driver (nobody is on tomorrow yet)');
    }
    if (!s.window_start && !s.window_end) bad.push('no time window');
    if (!String(s.address || '').trim()) bad.push('no address');
    const m = owing.get(s.id);
    if (m.total > 0) bad.push(`${money(m.total)} to collect${m.cash && !m.cash.typed ? ' (part read from the notes, check it)' : ''}`);
    if (bad.length) problems.push(`${stopName(s)}: ${bad.join('; ')}`);
  }
  try {
    const { rows } = await query(
      `SELECT o.order_number, o.name FROM orders o
        WHERE o.delivery_method = 'delivery' AND o.delivery_date = $1::date AND o.status NOT IN ('delivered','cancelled','refunded')
          AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.order_id = o.id AND j.status <> 'cancelled')`, [day]);
    for (const o of rows) problems.push(`${o.order_number} ${o.name || ''}: promised for tomorrow but not on the board`);
  } catch (e) {
    console.error('manager-auto: booked orders unreadable', e?.message || e);
    problems.push('I could not check for booked orders missing from the board');
  }
  return { day, stops: stops.length, problems };
}

async function eveningPlan(ctx) {
  const p = await tomorrowProblems(ctx);
  if (!p.problems.length) return [];
  return [{ ref: p.day, channel: 'email', to: dispatchDesk(), label: `${p.problems.length} problems for ${p.day}`,
    subject: `Tomorrow's run: ${p.problems.length} to sort out (${p.day})`,
    body: p.problems.join('\n'),
    html: `<p>${p.stops} stops on ${esc(p.day)}. Nothing has been changed; these need a person.</p>${list(p.problems)}<p><a href="${SITE_URL}/admin/dispatch">Open the board</a></p>` }];
}

// ── 17. Leaving with money owing and no plan to collect ──────────────────────
export async function uncollectedToday({ now = new Date() } = {}) {
  const day = torontoToday(now);
  const stops = await openStops(day);
  const owing = await moneyOn(stops);
  const out = [];
  for (const s of stops) {
    const m = owing.get(s.id);
    if (!(m.total > 0)) continue;
    const why = [];
    if (!s.driver_id) why.push('no driver on it');
    if (m.cash && !m.cash.typed) why.push('the amount is only in the notes, not entered as cash at the door');
    if (why.length) out.push(`${stopName(s)}: ${money(m.total)} owing, ${why.join('; ')}`);
  }
  return { day, problems: out };
}

async function collectCheck(ctx) {
  const p = await uncollectedToday(ctx);
  if (!p.problems.length) return [];
  return [{ ref: p.day, channel: 'email', to: dispatchDesk(), label: `${p.problems.length} with no plan to collect`,
    subject: `Money to collect today with no plan (${p.problems.length})`, body: p.problems.join('\n'),
    html: `${list(p.problems)}<p><a href="${SITE_URL}/admin/dispatch">Open the board</a></p>` }];
}

// ── 18. Nightly loose ends ──────────────────────────────────────────────────
export async function looseEnds({ now = new Date() } = {}) {
  const today = torontoToday(now);
  await ensureJobSchema();
  const { rows: stops } = await query(
    `SELECT j.job_number, j.customer_name, j.city, j.job_date::text AS day, COALESCE(u.name, u.email) AS driver
       FROM jobs j LEFT JOIN users u ON u.id = j.driver_id
      WHERE ${OPEN} AND j.job_date BETWEEN $1::date - 7 AND $1::date ORDER BY j.job_date, j.id`, [today]);
  const { rows: [older] } = await query(`SELECT count(*)::int AS n FROM jobs j WHERE ${OPEN} AND j.job_date < $1::date - 7`, [today]);
  const shifts = [];
  for (const [sql, where] of [
    [`SELECT COALESCE(e.name, e.email) AS name, s.started_at FROM staff_shifts s JOIN employees e ON e.id = s.employee_id
       WHERE s.ended_at IS NULL AND s.started_at <= $1::timestamptz - interval '12 hours'`, 'staff clock'],
    [`SELECT COALESCE(u.name, u.email) AS name, s.started_at FROM driver_shifts s JOIN users u ON u.id = s.user_id
       WHERE s.ended_at IS NULL AND s.started_at <= $1::timestamptz - interval '12 hours'`, 'driver app']
  ]) {
    try {
      const { rows } = await query(sql, [now.toISOString()]);
      for (const r of rows) shifts.push(`${r.name}: still clocked in on the ${where} since ${new Date(r.started_at).toLocaleString('en-CA', { timeZone: 'America/Toronto', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`);
    } catch (e) {
      console.error(`manager-auto: ${where} unreadable`, e?.message || e);
      shifts.push(`I could not check the ${where}`);
    }
  }
  return {
    day: today, shifts,
    stops: stops.map((s) => `${stopName(s)} (${s.day}${s.driver ? `, ${s.driver}` : ', no driver'}): never closed`),
    older: older?.n || 0
  };
}

async function nightly(ctx) {
  const p = await looseEnds(ctx);
  const rows = [...p.shifts, ...p.stops];
  if (!rows.length) return [];
  return [{ ref: p.day, channel: 'email', to: dispatchDesk(), label: `${p.shifts.length} clock-outs, ${p.stops.length} stops`,
    subject: `Loose ends tonight: ${p.shifts.length} clock-outs, ${p.stops.length} stops`, body: rows.join('\n'),
    html: `${list(rows)}${p.older ? `<p>${p.older} older stops are also still open.</p>` : ''}<p>Fix hours on <a href="${SITE_URL}/admin/hours">Hours</a>, stops on <a href="${SITE_URL}/admin/dispatch">Dispatch</a>.</p>` }];
}

// ── 12. Window text the day before ──────────────────────────────────────────
// Our own customers only (a stop with a Bargain Bay order): a client company's
// customer has never heard of us and is not ours to text.
async function windowText({ now = new Date() }) {
  const day = addDays(torontoToday(now), 1);
  const stops = (await openStops(day)).filter((s) => s.order_id && s.driver_id && (s.window_start || s.window_end) && ['delivery', 'service_call'].includes(s.type));
  const out = []; const seen = new Set();
  const nice = new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
  for (const s of stops) {
    const to = phoneKey(s.phone);
    if (!to || await textBlocked(to)) continue;
    const ref = `${to}:${day}:${s.window_start || ''}-${s.window_end || ''}`;
    if (seen.has(ref)) continue;
    seen.add(ref);
    out.push({ ref, channel: 'sms', to, label: stopName(s),
      body: windowMessage({ name: s.customer_name, day: nice, start: s.window_start, end: s.window_end, service: s.type === 'service_call', phone: SALES_PHONE }) });
  }
  return out;
}

// ── 13. Running late ────────────────────────────────────────────────────────
// There is no ETA. Late means: the window has ended, the driver has not arrived,
// AND there is a sign they are elsewhere or still driving (this stop is "on the
// way", or they are on another stop). A driver who simply did not tap is not
// enough to tell a customer we are late.
async function lateText({ now = new Date() }) {
  const day = torontoToday(now);
  await ensureJobSchema();
  const { rows } = await query(
    `SELECT j.id, j.job_number, j.type, j.customer_name, j.city, j.phone,
            j.window_start::text AS window_start, j.window_end::text AS window_end
       FROM jobs j
      WHERE j.job_date = $1::date AND j.order_id IS NOT NULL AND j.type IN ('delivery','service_call')
        AND j.status IN ('scheduled','on_the_way') AND j.driver_id IS NOT NULL AND j.window_end IS NOT NULL
        AND (($1::date + j.window_end) AT TIME ZONE 'America/Toronto') <= $2::timestamptz - interval '10 minutes'
        AND (($1::date + j.window_end) AT TIME ZONE 'America/Toronto') >  $2::timestamptz - interval '3 hours'
        AND (j.status = 'on_the_way' OR EXISTS (SELECT 1 FROM jobs o WHERE o.driver_id = j.driver_id AND o.job_date = j.job_date
               AND o.id <> j.id AND o.status IN ('on_the_way','arrived')))
      ORDER BY j.window_end, j.id`, [day, now.toISOString()]);
  const out = [];
  for (const s of rows) {
    const to = phoneKey(s.phone);
    if (!to || await textBlocked(to)) continue;
    out.push({ ref: `${s.id}:${day}`, channel: 'sms', to, label: stopName(s),
      body: lateMessage({ name: s.customer_name, start: s.window_start, end: s.window_end, service: s.type === 'service_call', phone: SALES_PHONE }) });
  }
  return out;
}

// ── 14. Overdue payment reminders ───────────────────────────────────────────
// Bargain Bay sales only. Left alone: storefront invoices (the order sweep owns
// those), RS client billing, a balance due on a delivery still to happen, and
// anything a driver says they already collected.
const realEmail = (e) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(String(e || '')) && !/@drivers\.|noemail|no-email|@example\./i.test(e);

async function paymentReminder({ now = new Date(), since }) {
  const today = torontoToday(now);
  const floor = addDays(since?.date || today, -14);
  await ensureJobSchema();
  const { rows } = await query(
    `SELECT i.id, i.number, i.name, i.email, i.phone, i.brand, i.due_date::text AS due, ($1::date - i.due_date)::int AS days,
            (i.total - COALESCE((SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id), 0))::float AS balance
       FROM invoices i LEFT JOIN orders o ON o.id = i.order_id
      WHERE i.status IN ('open','partial') AND COALESCE(i.channel,'manual') <> 'web' AND COALESCE(i.brand,'bargain_bay') = 'bargain_bay'
        AND i.due_date IS NOT NULL AND i.due_date >= $2::date AND $1::date - i.due_date BETWEEN 3 AND 17
        AND NOT (i.status = 'partial' AND o.id IS NOT NULL AND o.status <> 'delivered')
        AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.order_id = i.order_id AND ${OPEN})
        AND NOT EXISTS (SELECT 1 FROM job_collections c JOIN jobs j ON j.id = c.job_id WHERE j.order_id = i.order_id AND c.status = 'pending')
      ORDER BY i.due_date, i.id`, [today, floor]);
  const out = [];
  for (const r of rows) {
    const stage = reminderStage(r.days);
    if (!stage || !(r.balance >= 1)) continue;
    const B = brandFor(r.brand);
    const link = `${B.url()}/invoice/${encodeURIComponent(r.number)}?t=${linkToken('invoice', r.number)}`;
    const text = `invoice ${r.number} has ${money(r.balance)} still owing, due ${r.due}.`;
    const item = { ref: `${r.id}:${stage}`, label: `${r.number} ${r.name || ''} ${money(r.balance)}, ${r.days} days over` };
    if (realEmail(r.email)) {
      out.push({ ...item, channel: 'email', to: r.email, brand: r.brand || undefined,
        subject: `Payment reminder: ${r.number}, ${money(r.balance)} owing`,
        body: `Hi, ${text} ${link}`,
        html: `<p>Hi ${esc(String(r.name || '').split(' ')[0] || 'there')},</p><p>A reminder that ${esc(text)}</p><p><a href="${link}">View the invoice and how to pay</a></p><p>Already paid? Thank you, and please ignore this or reply to let us know.</p>` });
    } else {
      const to = phoneKey(r.phone);
      if (!to || await textBlocked(to)) continue;
      out.push({ ...item, channel: 'sms', to, body: `Bargain Bay: ${text} ${link} Already paid? Please ignore.` });
    }
  }
  return out;
}

// ── 15. First reply to a new lead ───────────────────────────────────────────
// Only people who enquired themselves (a web form, the chat, an ad, a Meta lead
// form), only ones that arrived after the job was switched on.
async function leadReply({ now = new Date(), since }) {
  const after = since?.at || now.toISOString();
  const { rows } = await query(
    `SELECT l.id, l.side, l.contact_name, l.company, l.phone, l.owner_email
       FROM leads l
      WHERE l.stage = 'new' AND l.first_touch_at IS NULL
        AND (l.source IN ('website','chat','google_ads') OR (l.source = 'social' AND l.utm_source = 'meta'))
        AND l.created_at >= $1::timestamptz AND l.created_at > $2::timestamptz - interval '12 hours'
        AND l.phone IS NOT NULL
      ORDER BY l.created_at`, [after, now.toISOString()]);
  const out = [];
  for (const l of rows) {
    const to = phoneKey(l.phone);
    if (!to || await textBlocked(to)) continue;
    const brand = l.side === 'bb' ? 'Bargain Bay' : 'RS Solutions';
    out.push({ ref: to, channel: 'sms', to, leadId: l.id, hasOwner: !!l.owner_email, label: `lead ${l.id} ${l.contact_name || l.company || ''}`,
      body: leadMessage({ name: l.contact_name, brand, phone: SALES_PHONE }) });
  }
  return out;
}

// ── 16. Tell the owner at once ──────────────────────────────────────────────
// Only the last 18 hours, so history is never replayed. A low delivery-pulse
// reply is NOT here: lib/elite pulseReply already texts and emails him.
export async function incidents({ now = new Date() } = {}) {
  await ensureJobSchema();
  const at = now.toISOString();
  const out = [];
  const { rows: stops } = await query(
    `SELECT j.id, j.job_number, j.status, j.type, j.customer_name, j.city, j.fail_reason, j.pod_form, j.job_date::text AS day,
            COALESCE(u.name, u.email) AS driver
       FROM jobs j LEFT JOIN users u ON u.id = j.driver_id
      WHERE j.status IN ('done','failed') AND j.completed_at > $1::timestamptz - interval '18 hours' AND j.completed_at <= $1::timestamptz
      ORDER BY j.completed_at DESC`, [at]);
  for (const j of stops) {
    let form = j.pod_form;
    if (typeof form === 'string') { try { form = JSON.parse(form); } catch { form = null; } }
    const property = form?.propertyDamageFree === 'no';
    const product = form?.productDamageFree === 'no' || j.fail_reason === 'damaged';
    const who = `${stopName(j)}${j.driver ? `, ${j.driver}` : ''}`;
    if (property || product) {
      const why = String(form?.explanation || '').slice(0, 160);
      out.push({ ref: `damage:${j.id}`, severe: property || soundsSevere(why),
        speak: `${property ? 'damage to a customer\'s property' : 'a damaged item'} was reported on ${who}${why ? `: ${why}` : ''}` });
    } else if (j.status === 'failed' && j.type !== 'return_to_base' && j.fail_reason !== 'rescheduled') {
      out.push({ ref: `failed:${j.id}:${j.day}`, severe: false, speak: `a stop failed: ${who}, ${FAIL_REASONS[j.fail_reason] || 'no reason given'}` });
    }
  }
  try {
    const { rows } = await query(
      `SELECT r.id, r.rating, r.comment, r.order_number, o.name FROM order_ratings r LEFT JOIN orders o ON o.id = r.order_id
        WHERE r.rating <= 2 AND r.created_at > $1::timestamptz - interval '18 hours'`, [at]);
    for (const r of rows) out.push({ ref: `rating:${r.id}`, severe: soundsSevere(r.comment),
      speak: `${r.name || 'a customer'} rated order ${r.order_number} ${r.rating} out of 5${r.comment ? `: ${String(r.comment).slice(0, 160)}` : ''}` });
  } catch (e) { console.error('manager-auto: ratings unreadable', e?.message || e); }
  try {
    const { rows } = await query(
      `SELECT a.id, a.body, COALESCE(c.name, c.email, c.phone) AS who FROM customer_activity a JOIN customers c ON c.id = a.customer_id
        WHERE a.kind <> 'system' AND a.created_at > $1::timestamptz - interval '18 hours'`, [at]);
    for (const r of rows.filter((x) => soundsAngry(x.body))) out.push({ ref: `note:${r.id}`, severe: soundsSevere(r.body),
      speak: `an unhappy customer, ${r.who || 'no name'}: ${String(r.body).slice(0, 160)}` });
  } catch (e) { console.error('manager-auto: customer notes unreadable', e?.message || e); }
  return out;
}

async function ownerAlert(ctx) {
  return (await incidents(ctx)).map((i) => ({ ref: i.ref, channel: 'owner', to: 'you', severe: i.severe, label: i.speak,
    speak: i.speak, body: `Manager: ${i.speak}.` }));
}

// ── 19. Weekly markdown proposal. Proposes only: no price is touched. ───────
async function markdownProposal({ now = new Date(), aging = null }) {
  const run = aging || (await import('./elite')).agingPlan;
  const a = await run({ limit: 10, now: now.getTime() });
  if (a.error) throw new Error(a.error);
  if (!a.units) return [];
  const rows = a.worst.map((x) => `${x.sku} ${x.title || ''}: ${x.ageDays} days, ${money(x.now)} to ${money(x.suggest)}`);
  return [{ ref: torontoToday(now), channel: 'email', to: SERVICE_EMAIL, label: `${a.units} units due a markdown`, units: a.worst,
    subject: `Old stock: mark down ${rows.length} units? Yes or no`,
    body: rows.join('\n'),
    html: `<p>${a.units} units are due a markdown (${money(a.moneyTied)} tied up at cost). The ${rows.length} with the most money in them:</p>${list(rows)}<p>No price has changed. Tell your Manager yes or no, or give your own numbers; each price still needs your yes.</p>` }];
}

// ── 20. Is the phone line alive. Reported by EMAIL, never by phone. ─────────
export async function phoneLineProblems({ now = new Date(), env = process.env, fetcher = fetch } = {}) {
  const problems = [];
  const { callers } = await import('./manager-policy');
  const { callConfigured } = await import('./import-call');
  const { managerTarget } = await import('./manager-call');
  const { toE164 } = await import('./manager-rules');
  if (!callers(env).length) problems.push('MANAGER_CALLERS is missing or not readable, so every call in is refused');
  if (env.MANAGER_CALL_TO && !toE164(env.MANAGER_CALL_TO)) problems.push('MANAGER_CALL_TO is not a valid phone number');
  if (!(await managerTarget())) problems.push('There is no valid number for the Manager to ring (MANAGER_CALL_TO)');
  if (!callConfigured()) problems.push('Calling is not set up (Twilio and ANTHROPIC_API_KEY)');
  else {
    try {
      const sid = env.TWILIO_ACCOUNT_SID;
      const res = await fetcher(`https://api.twilio.com/2010-04-01/Accounts/${sid}.json`, {
        headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${env.TWILIO_AUTH_TOKEN}`).toString('base64') },
        signal: AbortSignal.timeout(8000)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) problems.push(`Twilio refused our sign-in (${res.status})`);
      else if (data.status && data.status !== 'active') problems.push(`The Twilio account is ${data.status}`);
    } catch (e) { problems.push(`Twilio could not be reached (${e?.message || 'no answer'})`); }
  }
  try {
    const { rows: [r] } = await query(
      `SELECT count(*)::int AS n FROM manager_calls WHERE status = 'failed' AND trigger NOT IN ('text','rehearsal')
        AND started_at > $1::timestamptz - interval '24 hours'`, [now.toISOString()]);
    if (r?.n) problems.push(`${r.n} call${r.n === 1 ? '' : 's'} failed in the last day`);
  } catch (e) { if (!/does not exist/i.test(e?.message || '')) problems.push('I could not read the call log'); }
  try {
    const { rows: [h] } = await query(`SELECT last_status, last_error FROM cron_heartbeats WHERE name = 'manager-call'`);
    if (h && h.last_status >= 400) problems.push(`The scheduled call run failed: ${h.last_error || h.last_status}`);
  } catch (e) { if (!/does not exist/i.test(e?.message || '')) problems.push('I could not read the scheduled call record'); }
  return problems;
}

async function phoneLine(ctx) {
  const problems = await phoneLineProblems(ctx);
  if (!problems.length) return [];
  return [{ ref: torontoToday(ctx.now || new Date()), channel: 'email', to: SERVICE_EMAIL, label: problems.join('; '),
    subject: 'Your Manager phone line is broken', body: problems.join('\n'),
    html: `<p>The morning check of your Manager's phone line found:</p>${list(problems)}<p>Sent by email because the phone may not work.</p>` }];
}

async function driverCallList({ now = new Date() } = {}) {
  const day = torontoToday(now);
  const runs = await driverRuns(day);
  return runs.filter((r) => phoneKey(r.phone)).map((r) => (
    { ref: `${r.id}:${day}`, channel: 'sms', to: phoneKey(r.phone), body: callListText(r), label: `${r.name}: ${r.stops.length} to ring` }));
}

export const PLANS = {
  driver_call_list: driverCallList,
  ...PLANS_BRAINMONEY,
  ...PLANS_CO,
  ...PLANS_MN,
  ...PLANS_CU,
  ...PLANS_TM,
  ...PLANS_ST,
  ...PLANS_TR,
  ...PLANS_AH,
  ...PLANS_CS,
  ...PLANS_FL,
  ...PLANS_YOU,
  ...PLANS_CL,
  ...PLANS_WB,
  ...PLANS_AS,
  ...PLANS_RK,
  ...PLANS_TV,
  ...PLANS_VA,
  ...PLANS_VD,
  ...PLANS_VY,
  ...PLANS_VC,
  ...PLANS_GG,
  ...PLANS_GS,
  ...PLANS_GC,
  ...PLANS_GF,
  ...PLANS_GH,
  ...PLANS_HW,
  ...PLANS_HP,
  ...PLANS_HC,
  ...PLANS_HR,
  ...PLANS_HT,
  ...PLANS_FV,
  ...PLANS_C100,
  ...PLANS_RISK,
  ...PLANS_SERVICE,
  ...PLANS_FLOOR,
  ...PLANS_MONEY,
  evening_plan: eveningPlan, window_text: windowText, late_text: lateText, payment_reminder: paymentReminder,
  lead_reply: leadReply, owner_alert: ownerAlert, collect_check: collectCheck, nightly_loose_ends: nightly,
  markdown_proposal: markdownProposal, phone_line: phoneLine
};
