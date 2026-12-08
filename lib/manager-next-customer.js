// The Manager and the customer: where is my delivery, who is unhappy, whose
// warranty is ending, what came in after hours; and (after his yes) "your order
// is ready, book your time", a balance link, a delivery update, a referral ask.
//
// Nothing here moves money. Every message goes through lib/email / lib/sms, so a
// non-production deployment redirects or refuses it. The two automatic customer
// jobs are OFF until somebody switches them on. The referral ask is marketing:
// email only (a marketing text needs its own number) and only with consent.
//
// Messages are claimed in manager_auto_sends (migration 0099), the same ledger
// the automatic jobs use, so the spoken one and the scheduled one never both go.
//
// Do NOT import manager-auto* statically: they merge JOBS_CU / PLANS_CU in.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import {
  torontoToday, torontoTime, money, round2, phoneKey, formatPhone, warrantyLabel, extendedWarrantyYears, isQuickSaleEmail,
  SALES_PHONE, SALES_EMAIL, SERVICE_EMAIL, CUSTOMER_SERVICE_EMAIL, PICKUP_ADDRESS, BUSINESS_ADDRESS
} from './constants';
import { SITE_URL } from './site';
import { brandFor } from './brands';
import { linkToken } from './links';
import { consentStatus, filterAudience } from './consent';
import { pickupLabel } from './pickup';

const KINDS = ['pickup_ready', 'payment_link', 'delivery_update', 'referral'];
const VIEWS = ['where_delivery', 'unhappy', 'warranty', 'after_hours'];

export const TOOLS_CU = [
  {
    name: 'customer_care',
    description: 'Read only. where_delivery (status and estimate), unhappy (customers at risk), warranty (one customer, or ending soon), after_hours (enquiries that came in while shut).',
    input_schema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: VIEWS },
        who: { type: 'string', description: 'Name, phone, email, or BB / invoice / RS number.' },
        days: { type: 'number', description: 'Look back (or ahead for warranty).' }
      },
      required: ['view']
    }
  },
  {
    name: 'customer_message',
    description: 'Message ONE customer: pickup_ready (with link to book a time), payment_link (balance owing), delivery_update, referral (needs consent). Runs after his yes.',
    input_schema: {
      type: 'object',
      properties: { kind: { type: 'string', enum: KINDS }, who: { type: 'string', description: 'Name, phone, email, or BB / invoice / RS number.' } },
      required: ['kind', 'who']
    }
  }
];
export const NAMES_CU = new Set(TOOLS_CU.map((t) => t.name));
export const GATED_CU = new Set(['customer_message']);

// ── Helpers ─────────────────────────────────────────────────────────────────
const text = (v) => String(v ?? '').trim();
const words = (s) => text(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const hasWords = (name, said) => { const have = new Set(words(name)); const w = words(said); return w.length > 0 && w.every((x) => have.has(x)); };
const tail = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const first = (name) => text(name).split(/\s+/)[0] || 'there';
const plural = (n, w, many = `${w}s`) => `${n} ${n === 1 ? w : many}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const realEmail = (e) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(String(e || '')) && !isQuickSaleEmail(e) && !/@drivers\.|noemail|no-email|\.invalid$/i.test(e);
const digitsSql = (c) => `right(regexp_replace(coalesce(${c},''), '[^0-9]', '', 'g'), 10)`;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const niceDay = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
const clock = (t) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  if (!m) return '';
  const h = Number(m[1]);
  return `${h % 12 || 12}${m[2] === '00' ? '' : `:${m[2]}`} ${h < 12 ? 'am' : 'pm'}`;
};
const windowWords = (a, b) => (a && b ? `between ${clock(a)} and ${clock(b)}` : a ? `from ${clock(a)}` : b ? `before ${clock(b)}` : '');
const clampDays = (v, dflt, max) => { const n = Math.round(Number(v)); return n >= 1 ? Math.min(n, max) : dflt; };

// WHERE for "who": a record number, an email, a phone, or a name.
function whoClause(who, { numbers = [], email, phone, name }) {
  const q = text(who);
  const ref = q.replace(/[\s-]+/g, '').toUpperCase();
  if (/^(INV|BB|RS)\d+$/.test(ref) && numbers.length) {
    return { sql: `(${numbers.map((c) => `upper(replace(coalesce(${c},''),'-','')) = $1`).join(' OR ')})`, param: ref, exact: true };
  }
  if (/^[^\s@]+@[^\s@]+$/.test(q)) return { sql: `lower(${email}) = $1`, param: q.toLowerCase(), exact: true };
  if (/^[+\d\s().-]+$/.test(q) && tail(q).length === 10) return { sql: `${digitsSql(phone)} = $1`, param: tail(q), exact: true };
  const w = words(q)[0];
  if (!w) return null;
  return { sql: `lower(coalesce(${name},'')) LIKE $1`, param: `%${w}%`, exact: false, said: q };
}
const named = (rows, w, key = 'name') => (w.exact ? rows : rows.filter((r) => hasWords(r[key], w.said)));
const person = (r) => tail(r.phone) || text(r.email).toLowerCase() || text(r.name).toLowerCase();

// One record, or a question. Rows come newest/most relevant first.
function oneOf(rows, who, label) {
  if (!rows.length) return null;
  if (new Set(rows.map(person)).size > 1) return { error: `More than one matches ${who}: ${rows.slice(0, 5).map(label).join('; ')}. Which one?` };
  if (rows.length > 1) return { error: `${who} has more than one: ${rows.slice(0, 5).map(label).join('; ')}. Which number?` };
  return { row: rows[0] };
}

async function textStopped(phone) {
  const key = phoneKey(phone);
  if (!key) return true;
  try { return (await consentStatus([key], 'sms')).get(key)?.basis === 'withdrawn'; }
  catch (e) { console.error('manager customer: consent unreadable', e?.message || e); return true; }
}

async function ensureLedger() {
  await query(`CREATE TABLE IF NOT EXISTS manager_auto_sends (
    job text NOT NULL, ref text NOT NULL, at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'claimed',
    sent_to text, body text, reason text, PRIMARY KEY (job, ref))`);
}
const sentRefs = async (job) => {
  await ensureLedger();
  return new Set((await query('SELECT ref FROM manager_auto_sends WHERE job = $1', [job])).rows.map((r) => String(r.ref)));
};

// A transactional message: text first, email if there is no usable number.
async function reach({ name, phone, email }, { body, subject, brand, link, linkText }) {
  const key = phoneKey(phone);
  if (key && !(await textStopped(key))) {
    return { channel: 'sms', to: key, name, body: link ? `${body} ${link}` : body };
  }
  if (realEmail(email)) {
    return { channel: 'email', to: email.trim(), name, subject, brand,
      body: link ? `${body} ${link}` : body,
      html: `<p>${esc(body)}</p>${link ? `<p><a href="${link}">${esc(linkText || 'Open')}</a></p>` : ''}` };
  }
  return null;
}
const NO_WAY = (name) => `I have no way to reach ${name || 'them'}: no usable email, and no number we may text.`;

// ── 10 and 11. Your order is ready, book your pickup time ───────────────────
// The link is the order page they already have: it books a slot from
// lib/pickup.js (10am to 8pm, no double booking) once the order is Ready.
const ORDER_COLS = 'o.id, o.order_number, o.name, o.phone, o.email, o.status, o.delivery_method, o.pickup_slot';

async function readyMessage(o) {
  const token = linkToken('order', o.order_number);
  if (!token) return { error: 'I cannot make a secure link on this server.' };
  const link = `${SITE_URL}/order/${encodeURIComponent(o.order_number)}?t=${token}`;
  const body = o.pickup_slot
    ? `Bargain Bay: hi ${first(o.name)}, your order ${o.order_number} is ready at ${PICKUP_ADDRESS}. Your pickup time is ${pickupLabel(o.pickup_slot)}. Change it here:`
    : `Bargain Bay: hi ${first(o.name)}, your order ${o.order_number} is ready to pick up at ${PICKUP_ADDRESS}. Open 7 days, 10am to 8pm. Pick your time here:`;
  const msg = await reach(o, { body, subject: `Your order ${o.order_number} is ready for pickup`, link, linkText: 'Book your pickup time' });
  return msg ? { msg } : { error: NO_WAY(o.name) };
}

async function planReady(who, today) {
  const w = whoClause(who, { numbers: ['o.order_number', 'i.number'], email: 'o.email', phone: 'o.phone', name: 'o.name' });
  if (!w) return { error: 'Whose order?' };
  const { rows } = await query(
    `SELECT DISTINCT ${ORDER_COLS} FROM orders o LEFT JOIN invoices i ON i.order_id = o.id
      WHERE ${w.sql} AND o.status NOT IN ('cancelled','delivered') ORDER BY o.id DESC LIMIT 50`, [w.param]);
  const found = named(rows, w);
  if (!found.length) return { error: `I cannot find an open order for ${who}.` };
  const ready = found.filter((o) => o.delivery_method === 'pickup' && o.status === 'ready');
  if (!ready.length) {
    const o = found[0];
    return { error: o.delivery_method !== 'pickup'
      ? `${o.order_number} is a delivery, not a pickup.`
      : `${o.order_number} is not marked ready yet, so they could not book a time. Mark it ready first.` };
  }
  const pick = oneOf(ready, who, (o) => `${o.name || 'no name'} ${o.order_number}`);
  if (pick.error) return pick;
  const o = pick.row;
  const built = await readyMessage(o);
  if (built.error) return built;
  const done = await sentRefs('cu_pickup_ready');
  const ref = done.has(String(o.id)) ? `${o.id}:${today}` : String(o.id);
  // Once a day, whether he asked for it or the automatic job sent it.
  const { rows: sentToday } = await query(
    `SELECT 1 FROM manager_auto_sends WHERE job = 'cu_pickup_ready' AND (ref = $1 OR ref LIKE $1 || ':%')
        AND (at AT TIME ZONE 'America/Toronto')::date = $2::date LIMIT 1`, [String(o.id), today]);
  if (sentToday.length || done.has(ref)) return { error: `${o.name} was already sent that today.` };
  return { ...built, job: 'cu_pickup_ready', ref, what: `told ${o.name} ${o.order_number} is ready` };
}

// ── 14. A balance, with the link to the invoice (how to pay is on it) ───────
async function planPayment(who, today) {
  const w = whoClause(who, { numbers: ['i.number', 'o.order_number'], email: 'i.email', phone: 'i.phone', name: 'i.name' });
  if (!w) return { error: 'Whose balance?' };
  await (await import('./jobs')).ensureJobSchema();
  const { rows } = await query(
    `SELECT i.id, i.number, i.name, i.email, i.phone, i.brand, i.order_id,
            (i.total - COALESCE((SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id), 0))::float AS balance
       FROM invoices i LEFT JOIN orders o ON o.id = i.order_id
      WHERE ${w.sql} AND i.status IN ('open','partial') ORDER BY i.id DESC LIMIT 50`, [w.param]);
  const owing = named(rows, w).filter((r) => r.balance >= 0.5);
  if (!owing.length) return { error: `I find nothing owing for ${who}.` };
  const pick = oneOf(owing, who, (r) => `${r.name || 'no name'} ${r.number} ${money(round2(r.balance))}`);
  if (pick.error) return pick;
  const inv = pick.row;
  if (inv.order_id) {
    const { rows: claimed } = await query(
      `SELECT 1 FROM job_collections c JOIN jobs j ON j.id = c.job_id WHERE j.order_id = $1 AND c.status = 'pending' LIMIT 1`, [inv.order_id]);
    if (claimed.length) return { error: `A driver says money was already collected on ${inv.number}. Confirm or reject that first.` };
  }
  const token = linkToken('invoice', inv.number);
  if (!token) return { error: 'I cannot make a secure link on this server.' };
  const B = brandFor(inv.brand);
  const msg = await reach(inv, {
    body: `${B.name}: hi ${first(inv.name)}, invoice ${inv.number} has ${money(round2(inv.balance))} still owing. See it and how to pay here:`,
    subject: `Invoice ${inv.number}: ${money(round2(inv.balance))} owing`, brand: inv.brand || undefined,
    link: `${B.url()}/invoice/${encodeURIComponent(inv.number)}?t=${token}`, linkText: 'View the invoice and how to pay'
  });
  if (!msg) return { error: NO_WAY(inv.name) };
  const done = await sentRefs('cu_payment_link');
  const ref = `${inv.id}:${today}`;
  if (done.has(ref)) return { error: `${inv.name} was already sent the link for ${inv.number} today.` };
  return { msg, job: 'cu_payment_link', ref, what: `sent ${inv.name} the payment link for ${inv.number}` };
}

// ── 12. Where is my delivery ────────────────────────────────────────────────
const km = (a, b) => {
  const r = (d) => (d * Math.PI) / 180;
  const s = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(s));
};

async function findStop(who) {
  const w = whoClause(who, { numbers: ['j.job_number', 'o.order_number', 'i.number'], email: 'j.email', phone: 'j.phone', name: 'j.customer_name' });
  if (!w) return { error: 'Whose delivery?' };
  await (await import('./jobs')).ensureJobSchema();
  const { rows } = await query(
    `SELECT DISTINCT j.id, j.job_number, j.type, j.status, j.customer_name AS name, j.phone, j.email, j.city, j.client_id,
            j.job_date::text AS day, j.window_start::text AS ws, j.window_end::text AS we, j.driver_id, j.seq, j.fail_reason,
            j.lat::float AS lat, j.lng::float AS lng, j.completed_at, u.name AS driver, o.order_number
       FROM jobs j LEFT JOIN orders o ON o.id = j.order_id LEFT JOIN invoices i ON i.order_id = j.order_id LEFT JOIN users u ON u.id = j.driver_id
      WHERE ${w.sql} AND j.type <> 'return_to_base' ORDER BY j.id DESC LIMIT 50`, [w.param]);
  const found = named(rows, w);
  if (found.length && new Set(found.map(person)).size > 1) {
    return { error: `More than one matches ${who}: ${found.slice(0, 5).map((r) => `${r.name} ${r.job_number}${r.city ? `, ${r.city}` : ''}`).join('; ')}. Which one?` };
  }
  const open = found.filter((r) => !['done', 'failed', 'cancelled'].includes(r.status))
    .sort((a, b) => String(a.day || '9999').localeCompare(String(b.day || '9999')));
  if (found.length) return { stop: open[0] || found[0], others: open.slice(1).map((r) => r.job_number) };

  // Nothing on the board: say where the order stands instead.
  const o = whoClause(who, { numbers: ['o.order_number', 'i.number'], email: 'o.email', phone: 'o.phone', name: 'o.name' });
  const { rows: orders } = await query(
    `SELECT DISTINCT ${ORDER_COLS} FROM orders o LEFT JOIN invoices i ON i.order_id = o.id WHERE ${o.sql} ORDER BY o.id DESC LIMIT 20`, [o.param]);
  const hit = named(orders, o)[0];
  return hit ? { order: hit } : { error: `I find no delivery or order for ${who}.` };
}

// What can honestly be said. `customer` is the sentence safe to send them.
async function estimate(j, now) {
  const today = torontoToday(now);
  const win = windowWords(j.ws, j.we);
  const what = j.type === 'service_call' ? 'service visit' : j.type === 'pickup' ? 'pickup' : 'delivery';
  if (j.status === 'done') return { line: `completed${j.completed_at ? ` ${niceDay(torontoToday(new Date(j.completed_at)))} at ${torontoTime(j.completed_at)}` : ''}` };
  if (j.status === 'cancelled') return { line: 'cancelled' };
  if (j.status === 'failed') return { line: `could not be completed${j.fail_reason ? ` (${j.fail_reason.replace(/_/g, ' ')})` : ''}; needs rebooking` };
  if (!j.day) return { line: 'not booked to a day yet' };
  if (j.day < today) return { line: `was booked for ${niceDay(j.day)} and was never closed, so I do not know what happened; ask ${j.driver || 'the office'}` };
  if (j.day > today) {
    const when = `${niceDay(j.day)}${win ? ` ${win}` : ''}`;
    return { line: `booked for ${when}${j.driver ? ` with ${j.driver}` : ', no driver yet'}`, customer: `your ${what} is booked for ${when}.${win ? '' : ' We will confirm the time window.'}` };
  }
  if (j.status === 'arrived') return { line: `${j.driver || 'the driver'} has arrived`, customer: `our driver has arrived for your ${what}.` };

  let ahead = null;
  if (j.driver_id && j.seq != null) {
    ahead = (await query(
      `SELECT count(*)::int AS n FROM jobs WHERE driver_id = $1 AND job_date = $2::date AND seq < $3 AND id <> $4
          AND status NOT IN ('done','failed','cancelled') AND type <> 'return_to_base'`, [j.driver_id, j.day, j.seq, j.id])).rows[0].n;
  }
  let away = null;
  if (j.status === 'on_the_way' && j.driver_id && j.lat != null && j.lng != null) {
    const ping = await query(
      `SELECT lat::float AS lat, lng::float AS lng FROM driver_pings
        WHERE user_id = $1 AND at > $2::timestamptz - interval '10 minutes' AND at <= $2::timestamptz + interval '1 minute'
        ORDER BY at DESC LIMIT 1`, [j.driver_id, now.toISOString()]).then((r) => r.rows[0]).catch(() => null);
    // Straight line, padded for roads, at town speed. Rough on purpose.
    if (ping) away = Math.max(5, Math.round(((km(ping, j) * 1.35) / 35) * 60 / 5) * 5);
  }
  const usual = (await query(
    `SELECT count(*)::int AS n, percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (time_out - time_in)) / 60) AS m
       FROM jobs WHERE status = 'done' AND time_out - time_in BETWEEN interval '5 minutes' AND interval '6 hours'
        AND completed_at > $1::timestamptz - interval '90 days'`, [now.toISOString()]).catch(() => ({ rows: [{ n: 0 }] }))).rows[0];

  const parts = [j.status === 'on_the_way' ? `${j.driver || 'the driver'} is on the way` : `booked for today${j.driver ? ` with ${j.driver}` : ', no driver yet'}`];
  if (win) parts.push(`promised ${win}`);
  if (ahead != null && j.status !== 'on_the_way') parts.push(ahead ? `${plural(ahead, 'stop')} before it${usual.n >= 5 ? `, a stop usually takes about ${Math.round(usual.m)} minutes plus driving` : ''}` : 'it is next');
  if (away) parts.push(`roughly ${away} minutes away from their last position`);
  const customer = away ? `our driver is on the way, roughly ${away} minutes out. That is an estimate.`
    : j.status === 'on_the_way' ? `our driver is on the way${win ? `; your window is ${win}` : ''}. Timing is an estimate.`
      : `your ${what} is booked for today${win ? ` ${win}` : ''}. Timing is an estimate.`;
  return { line: parts.join('; '), customer };
}

async function whereDelivery({ who }, now) {
  const f = await findStop(who);
  if (f.error) return f;
  if (f.order) {
    const o = f.order;
    const line = o.delivery_method === 'pickup'
      ? `${o.name}'s ${o.order_number} is a pickup, ${o.status.replace(/_/g, ' ')}${o.pickup_slot ? `, booked ${pickupLabel(o.pickup_slot)}` : ', no time booked'}`
      : `${o.name}'s ${o.order_number} is ${o.status.replace(/_/g, ' ')} and has no stop on the delivery board yet`;
    return { headline: line };
  }
  const j = f.stop;
  const e = await estimate(j, now);
  return {
    headline: `${j.name || 'no name'}, ${j.job_number}${j.order_number ? ` (${j.order_number})` : ''}: ${e.line}`,
    note: 'Any time given is an estimate, say so.', ...(f.others.length ? { alsoOpen: f.others } : {})
  };
}

async function planUpdate(who, now) {
  const f = await findStop(who);
  if (f.error) return f;
  if (f.order) return { error: `${f.order.order_number} has no stop on the delivery board, so there is no update to send.` };
  const j = f.stop;
  const e = await estimate(j, now);
  if (!e.customer) return { error: `I will not text that: ${j.job_number} ${e.line}. Better to ring them.` };
  const brand = j.client_id ? 'rs_solutions' : 'bargain_bay';
  const msg = await reach(j, {
    body: `${brandFor(brand).name}: hi ${first(j.name)}, ${e.customer} Questions? Call ${SALES_PHONE}.`,
    subject: 'Your delivery update', brand: j.client_id ? brand : undefined
  });
  if (!msg) return { error: NO_WAY(j.name) };
  const ref = `${j.id}:${createHash('sha1').update(msg.body).digest('base64url').slice(0, 10)}`;
  if ((await sentRefs('cu_delivery_update')).has(ref)) return { error: `${j.name} was already sent exactly that.` };
  return { msg, job: 'cu_delivery_update', ref, what: `sent ${j.name} an update on ${j.job_number}` };
}

// ── 16. Referral ask (marketing: consent, unsubscribe, email only) ──────────
async function unhappyAlready(email, phone) {
  const tickets = await query(
    `SELECT 1 FROM service_tickets WHERE status IN ('open','awaiting_parts','scheduled')
        AND (lower(coalesce(email,'')) = $1 OR (length($2) = 10 AND ${digitsSql('phone')} = $2)) LIMIT 1`,
    [email.toLowerCase(), tail(phone)]);
  if (tickets.rows.length) return 'they have an open service call';
  const low = await query(
    `SELECT 1 FROM order_ratings r JOIN orders o ON o.id = r.order_id WHERE r.rating <= 3 AND lower(o.email) = $1 LIMIT 1`, [email.toLowerCase()])
    .catch((e) => { if (/does not exist/i.test(e?.message || '')) return { rows: [] }; throw e; });
  return low.rows.length ? 'they gave us a low rating' : null;
}

async function referralMessage({ name, email }) {
  const { unsubscribeUrl } = await import('./campaigns');
  const url = unsubscribeUrl(email);
  const body = `Hi ${first(name)}, thank you for buying from Bargain Bay. If somebody you know needs an appliance, we would be glad if you sent them our way: ${SITE_URL}`;
  return {
    channel: 'email', to: email, name, subject: 'Know somebody who needs an appliance?', body,
    html: `<p>${esc(body)}</p><p style="font-size:12px;color:#666">Bargain Bay (RS Solutions), ${esc(BUSINESS_ADDRESS)}, ${esc(SALES_EMAIL)}.<br/><a href="${url}">Unsubscribe</a></p>`,
    headers: { 'List-Unsubscribe': `<${url}>, <mailto:${SALES_EMAIL}?subject=unsubscribe>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
  };
}

async function planReferral(who) {
  const w = whoClause(who, { numbers: ['o.order_number', 'i.number'], email: 'o.email', phone: 'o.phone', name: 'o.name' });
  if (!w) return { error: 'Ask whom?' };
  const { rows } = await query(
    `SELECT DISTINCT o.id, o.name, o.email, o.phone FROM orders o LEFT JOIN invoices i ON i.order_id = o.id
      WHERE ${w.sql} AND o.status IN ('confirmed','ready','out_for_delivery','delivered') ORDER BY o.id DESC LIMIT 50`, [w.param]);
  const found = named(rows, w);
  if (!found.length) return { error: `I find no purchase for ${who}.` };
  if (new Set(found.map(person)).size > 1) return { error: `More than one matches ${who}: ${found.slice(0, 5).map((r) => `${r.name} ${r.email}`).join('; ')}. Which one?` };
  const o = found[0];
  if (!realEmail(o.email)) return { error: `${o.name} has no email address. I do not send referral asks by text.` };
  const email = o.email.trim().toLowerCase();
  const gate = await filterAudience([{ email }], 'email');
  if (!gate.allowed.length) return { error: `I may not send ${o.name} marketing: ${gate.failed ? 'the consent list could not be read' : 'they opted out or there is no consent on record'}.` };
  const why = await unhappyAlready(email, o.phone);
  if (why) return { error: `Not now: ${why}.` };
  if ((await sentRefs('cu_referral_ask')).has(email)) return { error: `${o.name} has already been asked once.` };
  return { msg: await referralMessage({ name: o.name, email }), job: 'cu_referral_ask', ref: email, what: `asked ${o.name} for referrals` };
}

// ── 13. Unhappy customers ───────────────────────────────────────────────────
// `covered` = another automatic job already tells him (owner_alert,
// repeat_service, the pulse reply), so this job only repeats it as part of a
// customer showing two different warning signs.
export async function unhappySignals({ now = new Date(), days = 14, mailbox } = {}) {
  const { soundsAngry } = await import('./manager-auto-rules');
  await (await import('./jobs')).ensureJobSchema();
  const args = [now.toISOString(), days];
  const since = (c) => `${c} > $1::timestamptz - make_interval(days => $2::int) AND ${c} <= $1::timestamptz`;
  const out = [];
  const unread = [];
  const add = (key, kind, r, line, covered = false) => out.push({
    key, kind, covered, line, name: r.name || r.email || r.phone || 'no name',
    who: tail(r.phone) || text(r.email).toLowerCase() || text(r.name).toLowerCase() || key
  });
  const read = async (label, sql, each) => {
    try { (await query(sql, args)).rows.forEach(each); }
    catch (e) { if (!/does not exist/i.test(e?.message || '')) { console.error(`unhappy: ${label}`, e?.message || e); unread.push(label); } }
  };
  const short = (s) => text(s).replace(/\s+/g, ' ').slice(0, 140);

  await read('ratings', `SELECT r.id, r.rating, r.comment, r.order_number, o.name, o.email, o.phone FROM order_ratings r
      LEFT JOIN orders o ON o.id = r.order_id WHERE r.rating <= 3 AND ${since('r.created_at')}`,
  (r) => add(`rating:${r.id}`, 'low rating', r, `rated ${r.order_number} ${r.rating} of 5${r.comment ? `: ${short(r.comment)}` : ''}`, r.rating <= 2));
  await read('delivery texts', `SELECT id, name, phone, score, comment FROM customer_pulse WHERE score <= 3 AND ${since('replied_at')}`,
    (r) => add(`pulse:${r.id}`, 'low rating', r, `rated the delivery ${r.score} of 5${r.comment ? `: ${short(r.comment)}` : ''}`, true));
  await read('service calls', `SELECT n.id, n.ticket_number, n.customer_name AS name, n.phone, n.email, n.appliance FROM service_tickets n
      WHERE n.status <> 'cancelled' AND ${since('n.opened_at')} AND EXISTS (SELECT 1 FROM service_tickets p WHERE p.id < n.id AND p.status <> 'cancelled'
        AND p.opened_at > n.opened_at - interval '90 days' AND ((length(${digitsSql('n.phone')}) = 10 AND ${digitsSql('p.phone')} = ${digitsSql('n.phone')})
          OR (coalesce(n.email,'') <> '' AND lower(p.email) = lower(n.email))))`,
  (r) => add(`repeat:${r.id}`, 'repeat service call', r, `second service call in 90 days, ${r.ticket_number}${r.appliance ? ` (${r.appliance})` : ''}`, true));
  await read('service call wording', `SELECT id, ticket_number, customer_name AS name, phone, email, issue FROM service_tickets WHERE ${since('opened_at')}`,
    (r) => { if (soundsAngry(r.issue)) add(`ticket:${r.id}`, 'angry words', r, `${r.ticket_number}: ${short(r.issue)}`); });
  await read('order notes', `SELECT n.id, n.body, COALESCE(o.name, j.customer_name) AS name, COALESCE(o.phone, j.phone) AS phone, COALESCE(o.email, j.email) AS email
      FROM order_notes n LEFT JOIN orders o ON o.id = n.order_id LEFT JOIN jobs j ON j.id = n.job_id WHERE ${since('n.created_at')}`,
  (r) => { if (soundsAngry(r.body)) add(`onote:${r.id}`, 'angry words', r, `order note: ${short(r.body)}`); });
  await read('customer notes', `SELECT a.id, a.body, c.name, c.phone, c.email FROM customer_activity a JOIN customers c ON c.id = a.customer_id
      WHERE a.kind <> 'system' AND ${since('a.created_at')}`,
  (r) => { if (soundsAngry(r.body)) add(`cnote:${r.id}`, 'angry words', r, `note: ${short(r.body)}`, true); });
  await read('lead notes', `SELECT a.id, a.notes, l.contact_name AS name, l.phone, l.email FROM lead_activities a JOIN leads l ON l.id = a.lead_id WHERE ${since('a.created_at')}`,
    (r) => { if (soundsAngry(r.notes)) add(`lnote:${r.id}`, 'angry words', r, `lead note: ${short(r.notes)}`); });

  // Email SUBJECT LINES only; the bodies are not read.
  let emailChecked = false;
  try {
    let load = mailbox;
    if (!load) {
      const gmail = await import('./gmail');
      if (gmail.gmailConfigured()) load = async () => (await gmail.listSubjects(CUSTOMER_SERVICE_EMAIL, { query: `newer_than:${days}d -from:me`, max: 100 })).emails;
    }
    if (load) {
      for (const m of await load()) {
        if (!soundsAngry(m.subject)) continue;
        const address = (/<([^>]+)>/.exec(m.from || '')?.[1] || text(m.from)).toLowerCase();
        add(`mail:${m.id}`, 'angry words', { name: text(m.from).replace(/\s*<.*$/, '').replace(/"/g, '') || address, email: address }, `email: ${short(m.subject)}`);
      }
      emailChecked = true;
    }
  } catch (e) { console.error('unhappy: email', e?.message || e); unread.push('email'); }

  return { signals: out, unread, emailChecked };
}

function byCustomer(signals) {
  const m = new Map();
  for (const s of signals) m.set(s.who, [...(m.get(s.who) || []), s]);
  return [...m.values()].map((list) => ({ name: list[0].name, signs: new Set(list.map((s) => s.kind)).size, list }))
    .sort((a, b) => b.signs - a.signs || b.list.length - a.list.length);
}

async function unhappyView({ days }, now, mailbox) {
  const span = clampDays(days, 14, 90);
  const u = await unhappySignals({ now, days: span, mailbox });
  const people = byCustomer(u.signals);
  return {
    headline: people.length ? `${plural(people.length, 'customer')} with warning signs in ${span} days` : `no warning signs in ${span} days`,
    rows: people.slice(0, 10).map((p) => `${p.name}: ${p.list.map((s) => s.line).slice(0, 3).join('. ')}`),
    ...(u.emailChecked ? {} : { note: 'Email was not checked.' }), ...(u.unread.length ? { couldNotRead: u.unread } : {})
  };
}

// ── 15. Warranty register: derived from the invoices, never stored ──────────
// Starts on the delivery date where we have one, else the sale date.
const WARRANTY_FROM = `
  FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id LEFT JOIN orders o ON o.id = i.order_id
 WHERE i.status NOT IN ('void','refunded') AND ii.refunded_at IS NULL AND COALESCE(ii.kind,'unit') = 'unit'
   AND COALESCE(i.brand,'bargain_bay') = 'bargain_bay'`;
const START = `(COALESCE(o.delivered_at, i.created_at) AT TIME ZONE 'America/Toronto')::date`;
const ENDS = `(${START} + make_interval(months => ii.warranty_months))::date`;
const WARRANTY_COLS = `i.id AS invoice_id, i.number, i.name, i.phone, i.email, ii.description, ii.warranty_months,
  ${START}::text AS starts, ${ENDS}::text AS ends, (o.delivered_at IS NOT NULL) AS from_delivery`;

async function warrantyView({ who, days }, now) {
  const today = torontoToday(now);
  const span = clampDays(days, 30, 365);
  let rows;
  if (text(who)) {
    const w = whoClause(who, { numbers: ['i.number', 'o.order_number'], email: 'i.email', phone: 'i.phone', name: 'i.name' });
    if (!w) return { error: 'Whose warranty?' };
    rows = named((await query(`SELECT ${WARRANTY_COLS} ${WARRANTY_FROM} AND ${w.sql} ORDER BY i.id DESC LIMIT 100`, [w.param])).rows, w);
    if (!rows.length) return { error: `I find no appliance sold to ${who}.` };
    if (new Set(rows.map(person)).size > 1) return { error: `More than one matches ${who}: ${[...new Set(rows.map((r) => `${r.name} ${r.number}`))].slice(0, 5).join('; ')}. Which one?` };
  } else {
    rows = (await query(
      `SELECT ${WARRANTY_COLS} ${WARRANTY_FROM} AND ii.warranty_months IS NOT NULL AND ${ENDS} BETWEEN $1::date AND $2::date ORDER BY ${ENDS}, i.id LIMIT 200`,
      [today, addDays(today, span)])).rows;
  }
  const ext = new Map();
  if (rows.length) {
    const lines = await query('SELECT invoice_id, kind, description FROM invoice_items WHERE invoice_id = ANY($1::int[]) AND refunded_at IS NULL', [rows.map((r) => r.invoice_id)]);
    for (const l of lines.rows) { const y = extendedWarrantyYears(l.kind, l.description); if (y) ext.set(l.invoice_id, y); }
  }
  const line = (r) => {
    const term = !r.warranty_months ? 'no warranty term recorded'
      : `${warrantyLabel(r.warranty_months) || `${r.warranty_months} months`}, ${r.ends < today ? 'ENDED' : 'ends'} ${r.ends} (from ${r.from_delivery ? 'delivery' : 'sale'} ${r.starts})`;
    return `${r.name || 'no name'} ${r.number}: ${r.description}, ${term}${ext.has(r.invoice_id) ? `, plus a ${ext.get(r.invoice_id)} year extended warranty on the invoice` : ''}`;
  };
  const missing = text(who) ? 0 : (await query(
    `SELECT count(*)::int AS n ${WARRANTY_FROM} AND ii.warranty_months IS NULL AND i.created_at > $1::timestamptz - interval '13 months'`, [now.toISOString()])).rows[0].n;
  return {
    headline: text(who) ? `${rows[0].name}: ${plural(rows.length, 'appliance')}` : `${plural(rows.length, 'warranty', 'warranties')} ending in the next ${span} days`,
    rows: rows.slice(0, 15).map(line),
    ...(missing ? { note: `${plural(missing, 'appliance line')} from the last 13 months record no warranty term (website sales among them), so are not in this.` } : {})
  };
}

// ── 9. What came in while we were shut (open 10am to 8pm) ───────────────────
// Only what this system records. Calls themselves are not stored here.
const SHUT = (c) => `(EXTRACT(HOUR FROM ${c} AT TIME ZONE 'America/Toronto') < 10 OR EXTRACT(HOUR FROM ${c} AT TIME ZONE 'America/Toronto') >= 20)`;

export async function afterHours({ now = new Date(), days = 1 } = {}) {
  const args = [now.toISOString(), days];
  const since = (c) => `${c} > $1::timestamptz - make_interval(days => $2::int) AND ${c} <= $1::timestamptz AND ${SHUT(c)}`;
  const optional = (e) => { if (/does not exist/i.test(e?.message || '')) return { rows: [] }; throw e; };
  const leads = (await query(
    `SELECT id, contact_name, company, phone, email, source, created_at, first_touch_at FROM leads
      WHERE ${since('created_at')} AND COALESCE(source,'') NOT IN ('self_sourced','imported','assigned') ORDER BY created_at`, args).catch(optional)).rows;
  const quotes = (await query(
    `SELECT id, number, name, email, memo, created_at FROM quotes
      WHERE ${since('created_at')} AND (source = 'customer' OR memo ILIKE 'Phone lead:%') ORDER BY created_at`, args).catch(optional)).rows;
  const when = (d) => `${niceDay(torontoToday(new Date(d)))} ${torontoTime(d)}`;
  return [
    ...leads.map((l) => ({ key: `lead:${l.id}`, line: `${when(l.created_at)}: ${l.contact_name || l.company || 'no name'}, ${l.phone ? formatPhone(l.phone) : l.email} (${(l.source || 'enquiry').replace(/_/g, ' ')})${l.first_touch_at ? ', already contacted' : ', NOT contacted yet'}` })),
    ...quotes.map((q) => ({ key: `quote:${q.id}`, line: `${when(q.created_at)}: ${q.name || q.email} asked for a quote, ${q.number}${/^Phone lead/i.test(q.memo || '') ? ' (phone agent)' : ''}` }))
  ];
}

async function afterHoursView({ days }, now) {
  const span = clampDays(days, 1, 14);
  const rows = await afterHours({ now, days: span });
  return {
    headline: rows.length ? `${plural(rows.length, 'enquiry', 'enquiries')} came in after hours in the last ${plural(span, 'day')}` : `nothing recorded after hours in the last ${plural(span, 'day')}`,
    rows: rows.slice(0, 15).map((r) => r.line),
    note: 'Web, chat and ad enquiries only. Missed phone calls and voicemails are not recorded here.'
  };
}

// ── Tool entry points ───────────────────────────────────────────────────────
async function plan(input, now) {
  const who = text(input.who);
  if (!KINDS.includes(input.kind)) return { error: 'What should I send them?' };
  if (!who) return { error: 'Which customer?' };
  if (!hasDb()) return { error: 'I cannot reach the records right now.' };
  const today = torontoToday(now);
  if (input.kind === 'pickup_ready') return planReady(who, today);
  if (input.kind === 'payment_link') return planPayment(who, today);
  if (input.kind === 'delivery_update') return planUpdate(who, now);
  return planReferral(who);
}

const spoken = (m) => (m.channel === 'sms'
  ? `text ${m.name || 'them'} at ${formatPhone(m.to)}, saying: "${m.body}"`
  : `email ${m.name || 'them'} at ${m.to}, subject "${m.subject}", saying: "${m.body}"`);

export async function precheckCU(name, input = {}, ctx = {}) {
  if (!GATED_CU.has(name)) return null;
  const p = await plan(input, ctx.now || new Date());
  return p.error ? { error: p.error } : null;
}

export async function readBackCU(name, input = {}, ctx = {}) {
  if (!GATED_CU.has(name)) return name;
  const p = await plan(input, ctx.now || new Date());
  return p.error ? `nothing yet, because: ${p.error}` : spoken(p.msg);
}

async function send(p) {
  await ensureLedger();
  const m = p.msg;
  const claim = await query(
    'INSERT INTO manager_auto_sends (job, ref, sent_to, body) VALUES ($1,$2,$3,$4) ON CONFLICT (job, ref) DO NOTHING RETURNING ref',
    [p.job, p.ref, m.to, m.body.slice(0, 2000)]);
  if (!claim.rows.length) return { ok: false, error: 'it was already sent' };
  let r;
  try {
    r = m.channel === 'sms'
      ? await (await import('./sms')).sendSms({ to: m.to, body: m.body })
      : await (await import('./email')).sendEmail({ to: m.to, subject: m.subject, html: m.html, ...(m.brand ? { brand: m.brand } : {}), ...(m.headers ? { headers: m.headers } : {}) });
  } catch (e) { r = { ok: false, error: e?.message }; }
  if (r?.ok) await query(`UPDATE manager_auto_sends SET status = 'sent' WHERE job = $1 AND ref = $2`, [p.job, p.ref]);
  else await query('DELETE FROM manager_auto_sends WHERE job = $1 AND ref = $2', [p.job, p.ref]);
  return r || { ok: false };
}

export async function runToolCU(name, input = {}, ctx = {}, said = async () => {}) {
  if (!NAMES_CU.has(name)) return { error: 'Unknown tool.' };
  if (!hasDb()) return { error: 'I cannot reach the records right now.' };
  const now = ctx.now || new Date();
  try {
    if (name === 'customer_care') {
      if (input.view === 'where_delivery') return await whereDelivery(input, now);
      if (input.view === 'unhappy') return await unhappyView(input, now, ctx.mailbox);
      if (input.view === 'warranty') return await warrantyView(input, now);
      if (input.view === 'after_hours') return await afterHoursView(input, now);
      return { error: 'What do you want to know?' };
    }
    const p = await plan(input, now);
    if (p.error) return { error: p.error };
    if (ctx.dry) return { ok: true, said: `would ${spoken(p.msg)}` };
    const r = await send(p);
    if (!r.ok) return { error: `The message did NOT go (${r.reason || r.error || 'send failed'}).` };
    await said(ctx.callId, ctx.dept, name, p.what, { kind: input.kind, to: p.msg.to });
    return { ok: true, said: p.what };
  } catch (e) {
    console.error(`${name} failed`, e?.message || e);
    return { error: 'I could not work that out from the records.' };
  }
}

// ── Automatic jobs (same shape as lib/manager-auto-floor.js) ────────────────
export const JOBS_CU = {
  cu_pickup_ready: { label: 'Text a customer whose pickup is ready and has no time booked', audience: 'customer', defaultOn: false, hours: [10, 19], cap: 10 },
  cu_referral_ask: { label: 'Ask happy buyers for referrals (consent only)', audience: 'customer', defaultOn: false, hours: [11, 17], cap: 5 },
  cu_unhappy: { label: 'A customer who looks unhappy', audience: 'owner', defaultOn: true, hours: [8, 20], cap: 1 },
  cu_after_hours: { label: 'Morning list of enquiries that came in after hours', audience: 'office', defaultOn: true, hours: [10, 12], cap: 1 }
};

// One order once. Never reaches back more than two weeks before switch-on.
async function pickupReady({ now = new Date(), since } = {}) {
  const floor = addDays(since?.date || torontoToday(now), -14);
  const { rows } = await query(
    `SELECT ${ORDER_COLS} FROM orders o WHERE o.delivery_method = 'pickup' AND o.status = 'ready' AND o.pickup_slot IS NULL
        AND (o.created_at AT TIME ZONE 'America/Toronto')::date >= $1::date ORDER BY o.id`, [floor]);
  const done = await sentRefs('cu_pickup_ready');
  const told = new Set([...done].map((r) => r.split(':')[0]));
  const out = [];
  for (const o of rows) {
    if (told.has(String(o.id))) continue;
    const built = await readyMessage(o);
    if (built.msg) out.push({ ...built.msg, ref: String(o.id), label: `${o.order_number} ${o.name || ''}` });
  }
  return out;
}

// Happy = rated us 4 or 5. Once per person, ever.
async function referralAsk({ now = new Date(), since } = {}) {
  const from = new Date(Date.parse(since?.at || now.toISOString()) - 7 * 86400_000).toISOString();
  const { ensureRatingsSchema } = await import('./ratings');
  const { ensureEliteSchema } = await import('./elite');
  await ensureRatingsSchema();
  await ensureEliteSchema();
  await (await import('./jobs')).ensureJobSchema();
  const { rows } = await query(
    `SELECT o.name, lower(o.email) AS email, o.phone, h.at FROM (
        SELECT order_id, created_at AS at FROM order_ratings WHERE rating >= 4
        UNION ALL
        SELECT j.order_id, p.replied_at FROM customer_pulse p JOIN jobs j ON j.id = p.job_id WHERE p.score >= 4
      ) h JOIN orders o ON o.id = h.order_id
      WHERE h.at >= $1::timestamptz AND h.at > $2::timestamptz - interval '30 days' AND h.at < $2::timestamptz - interval '1 day'
      ORDER BY h.at`, [from, now.toISOString()]);
  const done = await sentRefs('cu_referral_ask');
  const people = new Map(rows.filter((r) => realEmail(r.email) && !done.has(r.email)).map((r) => [r.email, r]));
  if (!people.size) return [];
  const gate = await filterAudience([...people.values()], 'email');
  const out = [];
  for (const r of gate.allowed) {
    if (await unhappyAlready(r.email, r.phone)) continue;
    out.push({ ...(await referralMessage(r)), ref: r.email, label: `${r.name || r.email}` });
  }
  return out;
}

// Each problem once: the ref lists the problems in the message.
const mark = (key) => createHash('sha1').update(String(key)).digest('base64url').slice(0, 10);
async function digest(job, problems, { subject, intro }) {
  const done = new Set([...(await sentRefs(job))].flatMap((r) => r.split('.')));
  const take = problems.filter((p) => !done.has(mark(p.key))).slice(0, 100);
  if (!take.length) return [];
  const title = subject(take.length);
  return [{
    ref: take.map((p) => mark(p.key)).join('.'), channel: 'email', to: SERVICE_EMAIL, subject: title, label: title,
    body: take.map((p) => p.line).join('\n'),
    html: `<p>${esc(intro)}</p><ul>${take.map((p) => `<li>${esc(p.line)}</li>`).join('')}</ul>`
  }];
}

async function unhappyJob({ now = new Date(), mailbox } = {}) {
  const u = await unhappySignals({ now, days: 3, mailbox });
  const problems = [];
  for (const p of byCustomer(u.signals)) {
    if (p.signs >= 2) problems.push({ key: p.list.map((s) => s.key).sort().join('|'), line: `${p.name}, ${p.signs} warning signs: ${p.list.map((s) => s.line).slice(0, 4).join('. ')}` });
    else for (const s of p.list.filter((x) => !x.covered)) problems.push({ key: s.key, line: `${p.name}: ${s.line}` });
  }
  // A source that cannot be read is a problem of its own, never "all fine".
  for (const what of u.unread) problems.push({ key: `blind:${what}:${torontoToday(now).slice(0, 7)}`, line: `I could not read the ${what}, so I cannot see complaints there.` });
  return digest('cu_unhappy', problems, { subject: (n) => `${plural(n, 'customer warning')} to look at`, intro: 'Ring them before they ring you.' });
}

async function afterHoursJob({ now = new Date() } = {}) {
  return digest('cu_after_hours', await afterHours({ now, days: 1 }), {
    subject: (n) => `${plural(n, 'enquiry', 'enquiries')} came in after hours`, intro: 'Call these first.'
  });
}

export const PLANS_CU = {
  cu_pickup_ready: pickupReady, cu_referral_ask: referralAsk, cu_unhappy: unhappyJob, cu_after_hours: afterHoursJob
};
