// The Manager's third set of risk checks: suspicious orders, HST on invoices, a
// payment recorded twice, renewals, who has access, whether a backup restores, and
// service bills that jumped.
//
// IT ONLY REPORTS. Nothing here cancels or blocks an order, removes a payment,
// grants or removes access, or writes to the live database during a restore check.
// The one write is `risk_record` (a renewal date), gated on his yes.
//
// Already covered elsewhere and not repeated: the same bank reference or supplier
// invoice number twice (manager-brain-money), insurance / plate / licence expiry
// warnings (manager-auto-risk, record_expiry), a day with no off-site backup.
//
// lib/manager-auto-rules is meant to import JOBS_RK, so anything heavy is imported
// inside the function that needs it, and manager-auto* is never imported (except
// manager-auto-risk's expiry reader, which imports nothing back).
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { torontoToday, money as dollars, SERVICE_EMAIL, HST_RATE } from './constants';
import { getSetting, setSetting } from './settings';
import { isBlocked, isDisposableEmail, MAX_UNPAID_UNITS } from './antifraud';
import { EXPIRY_KINDS, listExpiries } from './manager-auto-risk';
import { SITE_URL } from './site';

const BY = 'manager@bargainbay.ca';
const MAX_ROWS = 10;
const TZ = `AT TIME ZONE 'America/Toronto'`;
const n = (v) => Number(v) || 0;
const c2 = (v) => Math.round(n(v) * 100) / 100;
const money = (v) => (n(v) < 0 ? `-${dollars(-n(v))}` : dollars(n(v)));
const plural = (k, w, many = `${w}s`) => `${k} ${k === 1 ? w : many}`;
const fold = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const why = (e) => String(e?.message || e).slice(0, 150);
const todayOf = (ctx) => torontoToday(ctx?.now || new Date());
const nowOf = (ctx) => ctx?.now || new Date();
const addDays = (iso, k) => new Date(Date.parse(`${iso}T12:00:00Z`) + k * 86400_000).toISOString().slice(0, 10);
const missingTable = (e) => /does not exist/i.test(e?.message || '');

// No full phone number leaves here, including one hidden in a driver's made-up address.
export const maskPhonesRK = (s) => String(s ?? '')
  .replace(/(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, (m) => `…${m.replace(/\D/g, '').slice(-4)}`)
  .replace(/\d{7,}/g, (m) => `…${m.slice(-4)}`);
const clean = maskPhonesRK;

async function attempt(notRead, label, fn, fallback = null) {
  try { return await fn(); } catch (e) {
    console.error(`manager-third-risk: ${label}`, e?.message || e);
    notRead.push(`${label} (${why(e)})`);
    return fallback;
  }
}
const blind = (notRead) => (notRead.length ? ` I could NOT check ${notRead.map((x) => x.split(' (')[0]).join(' or ')}.` : '');

// ── Storage. Mirrors migration 0118. Not memoised. ──────────────────────────
export async function ensureRiskSchema() {
  await query(`CREATE TABLE IF NOT EXISTS manager_renewals (
    id serial PRIMARY KEY, kind text NOT NULL, subject text NOT NULL, subject_key text NOT NULL, expires_on date NOT NULL,
    set_by text, set_at timestamptz NOT NULL DEFAULT now(), UNIQUE (kind, subject_key))`);
  await query(`CREATE TABLE IF NOT EXISTS manager_access_seen (
    email text PRIMARY KEY, first_seen timestamptz NOT NULL DEFAULT now(), last_seen timestamptz NOT NULL DEFAULT now())`);
}

// ── 26. Suspicious orders ───────────────────────────────────────────────────
export const FLAG_SCORE = 3;

const junkPhone = (p) => {
  const d = String(p || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  if (!d) return null;
  return d.length !== 10 || /^[01]/.test(d) || /^(\d)\1{9}$/.test(d) || /^\d{3}55501\d\d$/.test(d) || d === '1234567890' || d.slice(3) === '1234567';
};
const junkName = (s) => {
  const t = String(s || '').trim();
  if (!t) return false;
  return t.length < 3 || /\d/.test(t) || /^(test|asdf|qwer|abc|xxx|fake|none)\b/i.test(t) || /(.)\1{3,}/.test(t) || (/^[a-z]{6,}$/i.test(t) && !/[aeiouy]/i.test(t));
};

// What is odd about one buyer. Works before an order exists (no id) or after.
export async function scoreOrderRK(o = {}, { now = new Date() } = {}) {
  const reasons = [];
  const notRead = [];
  const add = (points, text) => reasons.push({ points, text });
  const email = String(o.email || '').trim().toLowerCase();
  const phone = String(o.phone || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  const ip = o.ip && o.ip !== 'unknown' ? String(o.ip) : '';
  const id = Number(o.id) || 0;
  const at = now.toISOString();

  if (await isBlocked({ email, ip, phone })) add(5, 'on your block list');
  if (isDisposableEmail(email)) add(3, 'throwaway email address');
  if (junkPhone(phone)) add(2, 'phone number is not a real one');
  if (junkName(o.name)) add(2, 'name looks made up');

  await attempt(notRead, 'earlier orders', async () => {
    const { rows } = await query(
      `SELECT lower(email) AS email, regexp_replace(COALESCE(phone,''), '\\D', '', 'g') AS phone, ip, status, payment_method,
              (created_at > $5::timestamptz - interval '24 hours') AS day,
              (SELECT count(*)::int FROM order_items oi WHERE oi.order_id = orders.id AND oi.sku IS NOT NULL) AS units
         FROM orders
        WHERE id <> $4 AND created_at > $5::timestamptz - interval '90 days'
          AND (lower(email) = $1 OR ($2 <> '' AND right(regexp_replace(COALESCE(phone,''), '\\D', '', 'g'), 10) = $2) OR ($3 <> '' AND ip = $3))`,
      [email, phone, ip, id, at]);
    const otherEmails = new Set(rows.filter((r) => ip && r.ip === ip && r.day && r.email !== email).map((r) => r.email));
    if (otherEmails.size >= 2) add(3, `same internet address used with ${otherEmails.size} other emails in a day`);
    const phoneEmails = new Set(rows.filter((r) => phone && r.phone.slice(-10) === phone && r.email !== email).map((r) => r.email));
    if (phoneEmails.size) add(2, `same phone used with ${plural(phoneEmails.size, 'other email')}`);
    const dead = rows.filter((r) => r.status === 'cancelled' && !r.payment_method).length;
    if (dead >= 2) add(3, `${dead} earlier orders cancelled and never paid`);
    if (rows.filter((r) => r.day && r.status !== 'cancelled').length >= 2) add(2, 'several orders in one day');
    const held = rows.filter((r) => r.status === 'pending_payment').reduce((a, r) => a + r.units, 0) + n(o.units);
    if (held >= MAX_UNPAID_UNITS) add(3, `${held} units held unpaid at once`);
  });
  if (!o.userId && o.unverifiedHours >= 2) add(1, 'email never confirmed');
  if (!o.userId && n(o.total) >= 3000) add(1, `guest order of ${money(o.total)}`);
  const score = reasons.reduce((a, r) => a + r.points, 0);
  return { score, flagged: score >= FLAG_SCORE, reasons: reasons.map((r) => r.text), notRead };
}

// Unpaid storefront orders (a staff-raised invoice is a sale, not a stranger).
export async function suspiciousOrdersRK({ now = new Date(), days = 14 } = {}) {
  const { rows } = await query(
    `SELECT o.id, o.order_number, o.email, o.name, o.phone, o.user_id, o.total::float AS total,
            to_jsonb(o)->>'ip' AS ip, to_jsonb(o)->>'verify_token' AS token, to_jsonb(o)->>'verified_at' AS verified,
            EXTRACT(EPOCH FROM ($1::timestamptz - o.created_at))/3600 AS age,
            (SELECT count(*)::int FROM order_items oi WHERE oi.order_id = o.id AND oi.sku IS NOT NULL) AS units
       FROM orders o
      WHERE o.status = 'pending_payment' AND o.created_at > $1::timestamptz - ($2::int * interval '1 day')
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id AND COALESCE(i.channel,'manual') <> 'web')
        AND NOT EXISTS (SELECT 1 FROM invoices i JOIN invoice_payments p ON p.invoice_id = i.id WHERE i.order_id = o.id)
      ORDER BY o.created_at DESC LIMIT 100`, [now.toISOString(), Math.round(days)]);
  const flagged = [];
  const notRead = [];
  for (const o of rows) {
    const s = await scoreOrderRK({
      ...o, userId: o.user_id, unverifiedHours: o.token && !o.verified ? n(o.age) : 0
    }, { now });
    notRead.push(...s.notRead);
    if (s.flagged) flagged.push({ order: o.order_number, name: clean(o.name || o.email), total: o.total, units: o.units, score: s.score, reasons: s.reasons });
  }
  flagged.sort((a, b) => b.score - a.score);
  return { looked: rows.length, flagged, notRead: [...new Set(notRead)] };
}
const orderLine = (f) => `${f.order} ${f.name}, ${money(f.total)}, ${plural(f.units, 'unit')} held: ${f.reasons.join('; ')}.`;
const ORDER_NOTE = 'A flag is a reason to ring them, not proof. Nothing was cancelled or blocked; the units stay held until you decide.';

// ── 27. HST on every invoice ────────────────────────────────────────────────
export async function hstCheckRK({ since = null } = {}) {
  const { rows } = await query(
    `SELECT i.id, i.number, i.name, i.status, i.subtotal::float AS subtotal, i.hst::float AS hst, i.total::float AS total,
            to_char(i.created_at ${TZ}, 'YYYY-MM-DD') AS day, to_jsonb(i)->>'hide_hst_number' AS hidden,
            (SELECT SUM(t.amount)::float FROM invoice_items t WHERE t.invoice_id = i.id) AS lines
       FROM invoices i
      WHERE i.status <> 'void' AND ($1::date IS NULL OR (i.created_at ${TZ})::date >= $1::date)
      ORDER BY i.id DESC`, [since]);
  const problems = [];
  let hiddenNumber = 0;
  for (const r of rows) {
    const found = [];
    const sub = n(r.subtotal), hst = n(r.hst), total = n(r.total);
    const want = c2(sub * HST_RATE);
    if (r.subtotal === null || r.hst === null || r.total === null) found.push('subtotal, HST or total is blank');
    else {
      if (Math.abs(sub + hst - total) > 0.011) found.push(`${money(sub)} plus ${money(hst)} HST is not the total ${money(total)}`);
      if (sub > 0 && hst === 0) found.push(`no HST on ${money(sub)}`);
      else if (Math.abs(hst - want) > 0.021) found.push(`HST is ${money(hst)}, 13% would be ${money(want)}`);
      if (r.lines !== null && Math.abs(r.lines - sub) > 0.021) found.push(`lines add to ${money(r.lines)}, subtotal says ${money(sub)}`);
    }
    if (hst > 0 && r.hidden === 'true') hiddenNumber += 1;
    if (found.length) problems.push({ id: r.id, number: r.number, name: clean(r.name || ''), day: r.day, status: r.status, subtotal: sub, hst, found });
  }
  return { checked: rows.length, problems, hiddenNumber };
}
const hstRow = (p) => `${p.number} ${p.name} ${p.day} (${p.status}): ${p.found.join('; ')}.`;

// ── 28. The same payment recorded twice ─────────────────────────────────────
export async function doublePaymentsRK({ today = torontoToday(), days = 120 } = {}) {
  const notRead = [];
  const found = [];
  const since = addDays(today, -days);

  await attempt(notRead, 'payments on invoices', async () => {
    const { rows } = await query(
      `SELECT a.id AS a, b.id AS b, i.number, i.name, a.amount::float AS amount, a.method,
              to_char(a.paid_at ${TZ}, 'YYYY-MM-DD') AS d1, to_char(b.paid_at ${TZ}, 'YYYY-MM-DD') AS d2,
              ((SELECT SUM(amount) FROM invoice_payments x WHERE x.invoice_id = i.id) > i.total + 0.01) AS over
         FROM invoice_payments a
         JOIN invoice_payments b ON b.invoice_id = a.invoice_id AND b.id > a.id AND b.amount = a.amount
              AND lower(b.method) = lower(a.method) AND abs((b.paid_at ${TZ})::date - (a.paid_at ${TZ})::date) <= 3
         JOIN invoices i ON i.id = a.invoice_id
        WHERE i.status <> 'void' AND a.paid_at >= $1::date ORDER BY a.id`, [since]);
    for (const r of rows) {
      found.push({ key: `inv:${r.a}:${r.b}`, strong: !!r.over, text: `${r.number} ${clean(r.name || '')}: ${money(r.amount)} by ${r.method} entered twice (${r.d1} and ${r.d2})${r.over ? ', and the invoice is now OVERPAID' : '; could be two real instalments'}.` });
    }
  });

  await attempt(notRead, 'overpaid invoices', async () => {
    const { rows } = await query(
      `SELECT i.id, i.number, i.name, i.total::float AS total, SUM(p.amount)::float AS paid
         FROM invoices i JOIN invoice_payments p ON p.invoice_id = i.id
        WHERE i.status <> 'void' AND COALESCE(i.refund_total,0) = 0
        GROUP BY i.id HAVING SUM(p.amount) > i.total + 0.01 AND MAX(p.paid_at) >= $1::date ORDER BY i.id`, [since]);
    for (const r of rows) {
      if (found.some((f) => f.strong && f.text.startsWith(`${r.number} `))) continue;
      found.push({ key: `over:${r.id}:${r.paid}`, strong: true, text: `${r.number} ${clean(r.name || '')}: ${money(r.paid)} recorded against a total of ${money(r.total)}.` });
    }
  });

  await attempt(notRead, 'money reported at the door', async () => {
    const { rows } = await query(
      `SELECT DISTINCT c.id, c.invoice_number, c.amount::float AS amount, c.method, to_char(p.paid_at ${TZ}, 'YYYY-MM-DD') AS day
         FROM job_collections c JOIN invoice_payments p ON p.invoice_id = c.invoice_id AND p.amount = c.amount
              AND abs((p.paid_at ${TZ})::date - (c.collected_at ${TZ})::date) <= 3
        WHERE c.status = 'pending' ORDER BY c.id`);
    for (const r of rows) found.push({ key: `door:${r.id}`, strong: true, text: `${r.invoice_number}: ${money(r.amount)} from the driver is waiting to be confirmed, but the same amount is already recorded (${r.day}). Confirming would count it twice.` });
  });

  await attempt(notRead, 'the same amount on two invoices', async () => {
    const { rows } = await query(
      `SELECT a.id AS a, b.id AS b, i.number AS n1, j.number AS n2, i.name, a.amount::float AS amount, a.method, to_char(a.paid_at ${TZ}, 'YYYY-MM-DD') AS day
         FROM invoice_payments a JOIN invoices i ON i.id = a.invoice_id
         JOIN invoice_payments b ON b.id > a.id AND b.invoice_id <> a.invoice_id AND b.amount = a.amount AND lower(b.method) = lower(a.method)
              AND (b.paid_at ${TZ})::date = (a.paid_at ${TZ})::date
         JOIN invoices j ON j.id = b.invoice_id AND lower(j.email) = lower(i.email)
        WHERE a.amount >= 100 AND a.paid_at >= $1::date AND i.status <> 'void' AND j.status <> 'void'
          AND position('@' IN i.email) > 0 AND lower(i.email) NOT LIKE '%@bargainbay.ca' ORDER BY a.id`, [since]);
    for (const r of rows) found.push({ key: `two:${r.a}:${r.b}`, strong: false, text: `${clean(r.name || '')}: ${money(r.amount)} by ${r.method} on both ${r.n1} and ${r.n2} on ${r.day}. Check it was paid twice, not typed twice.` });
  });

  await attempt(notRead, 'costs from two sources', async () => {
    await (await import('./finance')).ensureFinanceSchema();
    const { rows } = await query(
      `SELECT id, to_char(incurred_on,'YYYY-MM-DD') AS day, (amount + COALESCE(tax,0))::float AS gross, COALESCE(source,'manual') AS source,
              COALESCE(NULLIF(payee_override,''), NULLIF(payee,''), vendor, '') AS who
         FROM expenses WHERE incurred_on >= $1::date AND amount >= 20 ORDER BY incurred_on, id`, [since]);
    const used = new Set();
    for (let i = 0; i < rows.length; i += 1) {
      const a = rows[i];
      if (used.has(a.id)) continue;
      const b = rows.slice(i + 1).find((x) => !used.has(x.id) && x.source !== a.source && Math.abs(x.gross - a.gross) < 0.015
        && Date.parse(x.day) - Date.parse(a.day) <= 86400_000
        && fold(a.who).length >= 3 && fold(x.who).length >= 3 && (fold(a.who).includes(fold(x.who)) || fold(x.who).includes(fold(a.who))));
      if (!b) continue;
      used.add(b.id);
      found.push({ key: `exp:${a.id}:${b.id}`, strong: false, text: `Cost ${money(a.gross)} to ${clean(a.who)} on ${a.day} is in twice (${a.source} and ${b.source}), so profit may be understated.` });
    }
  });

  found.sort((x, y) => Number(y.strong) - Number(x.strong));
  return { found, notRead, days };
}

// ── 29. Renewals manager_expiries cannot hold, and dates never given ────────
export const RENEWAL_KINDS = {
  business_licence: 'business licence', permit: 'permit', vehicle_safety: 'vehicle safety certificate',
  cvor: 'CVOR', wsib: 'WSIB clearance', other: 'renewal'
};

async function renewalRows(today) {
  try {
    return (await query(`SELECT id, kind, subject, expires_on::text AS expires_on, (expires_on - $1::date)::int AS days FROM manager_renewals ORDER BY expires_on, id`, [today])).rows;
  } catch (e) {
    if (missingTable(e)) return [];
    throw e;
  }
}

export async function renewalsRK({ today = torontoToday() } = {}) {
  const notRead = [];
  const old = await attempt(notRead, 'insurance, plate and licence dates', () => listExpiries(today), null);
  const more = await attempt(notRead, 'other renewal dates', () => renewalRows(today), []);
  const dates = [
    ...(old || []).map((r) => ({ ...r, what: EXPIRY_KINDS[r.kind] || r.kind, from: 'expiry' })),
    ...more.map((r) => ({ ...r, what: RENEWAL_KINDS[r.kind] || r.kind, from: 'renewal' }))
  ].sort((a, b) => a.days - b.days);

  const gaps = [];
  if (old) {
    const have = (kind, name) => old.some((r) => r.kind === kind && fold(r.subject) === fold(name));
    await attempt(notRead, 'the vans and drivers', async () => {
      const vans = (await query('SELECT name FROM vehicles WHERE active = true ORDER BY name')).rows;
      const drivers = (await query(`SELECT name FROM users WHERE is_driver = true AND name IS NOT NULL ORDER BY name`)).rows;
      // One fleet policy may cover every van, so insurance is a gap only when none is on file.
      if (vans.length && !old.some((r) => r.kind === 'insurance')) gaps.push({ key: 'gap:insurance', text: 'No insurance expiry date at all.' });
      for (const v of vans) if (!have('plate', v.name)) gaps.push({ key: `gap:plate:${fold(v.name)}`, text: `${v.name}: no plate sticker date.` });
      for (const d of drivers) if (!have('licence', d.name)) gaps.push({ key: `gap:licence:${fold(d.name)}`, text: `${clean(d.name)}: no driver licence date.` });
    });
  }
  const noKind = Object.entries(RENEWAL_KINDS).filter(([k]) => k !== 'other' && !more.some((r) => r.kind === k)).map(([, label]) => label);
  return { dates, gaps, noKind, notRead };
}
const when = (r) => (r.days < 0 ? `EXPIRED ${plural(-r.days, 'day')} ago` : r.days === 0 ? 'expires today' : `expires in ${plural(r.days, 'day')}`);
const renewalLine = (r) => `${clean(r.subject)}: ${r.what} ${when(r)} (${r.expires_on}).`;

// ── 30. Who has access, and when they last used it ──────────────────────────
const emailList = (v) => String(v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const ENV_ROLES = [['ADMIN_EMAILS', 'admin'], ['SALES_EMAILS', 'sales'], ['SALES_REP_EMAILS', 'sales_rep']];
const OFFICE = new Set(['admin', 'sales', 'sales_rep', 'dispatch', 'accountant']);
const seenMemo = new Map();

// THE HOOK: await this from lib/auth.js after a session is verified. Records only
// people who hold some access, at most once an hour per instance. Never throws.
export async function noteAccessSeen(email, { env = process.env, now = Date.now() } = {}) {
  try {
    const key = String(email || '').trim().toLowerCase();
    if (!key || !hasDb() || now - (seenMemo.get(key) || 0) < 3600_000) return false;
    seenMemo.set(key, now);
    const listed = ENV_ROLES.some(([v]) => emailList(env[v]).includes(key));
    if (!listed) {
      const { rows: [r] } = await query(
        `SELECT (EXISTS (SELECT 1 FROM staff_access WHERE lower(email) = $1 AND revoked_at IS NULL)
              OR EXISTS (SELECT 1 FROM dispatch_access WHERE lower(email) = $1 AND revoked_at IS NULL)
              OR EXISTS (SELECT 1 FROM accountant_access WHERE lower(email) = $1 AND revoked_at IS NULL)
              OR EXISTS (SELECT 1 FROM vendor_users WHERE lower(email) = $1 AND revoked_at IS NULL)
              OR EXISTS (SELECT 1 FROM employees WHERE lower(email) = $1 AND active)
              OR EXISTS (SELECT 1 FROM users WHERE lower(email) = $1 AND is_driver)) AS yes`, [key]);
      if (!r?.yes) return false;
    }
    const save = () => query(
      `INSERT INTO manager_access_seen (email) VALUES ($1) ON CONFLICT (email) DO UPDATE SET last_seen = now()`, [key]);
    try { await save(); } catch (e) {
      if (!missingTable(e)) throw e;
      await ensureRiskSchema();
      await save();
    }
    return true;
  } catch (e) {
    seenMemo.delete(String(email || '').trim().toLowerCase());
    console.error('manager-third-risk: could not note access use', e?.message || e);
    return false;
  }
}
export const __forgetRK = () => seenMemo.clear();

export async function accessRK({ today = torontoToday(), env = process.env } = {}) {
  const notRead = [];
  const people = new Map();
  const hold = (email, role, from, name) => {
    const key = String(email || '').trim().toLowerCase();
    if (!key) return;
    const p = people.get(key) || { email: key, name: '', roles: new Map(), uses: [], account: false };
    if (name && !p.name) p.name = name;
    if (!p.roles.has(role)) p.roles.set(role, from);
    people.set(key, p);
  };
  for (const [v, role] of ENV_ROLES) for (const e of emailList(env[v])) hold(e, role, 'server settings');

  const table = (label, sql, role) => attempt(notRead, label, async () => {
    for (const r of (await query(sql)).rows) hold(r.email, role || r.role, 'granted', r.name);
  });
  await table('office access', 'SELECT email, role, NULL AS name FROM staff_access WHERE revoked_at IS NULL');
  await table('dispatch access', 'SELECT email, name FROM dispatch_access WHERE revoked_at IS NULL', 'dispatch');
  await table('accountant access', 'SELECT email, name FROM accountant_access WHERE revoked_at IS NULL', 'accountant');
  await table('drivers', 'SELECT email, name FROM users WHERE is_driver = true', 'driver');
  await table('clock-in staff', 'SELECT email, name FROM employees WHERE active', 'clock');
  await table('marketplace sellers', 'SELECT email, name FROM vendor_users WHERE revoked_at IS NULL', 'seller');

  const emails = [...people.keys()];
  await attempt(notRead, 'which have an account', async () => {
    for (const r of (await query('SELECT lower(email) AS email, name FROM users WHERE lower(email) = ANY($1::text[])', [emails])).rows) {
      const p = people.get(r.email);
      p.account = true;
      if (!p.name) p.name = r.name || '';
    }
  });
  const accountsRead = !notRead.some((x) => x.startsWith('which have an account'));

  const uses = (label, sql, how) => attempt(notRead, label, async () => {
    try {
      for (const r of (await query(sql, [emails])).rows) if (r.day) people.get(r.email)?.uses.push({ day: r.day, how });
    } catch (e) { if (!missingTable(e)) throw e; }
  });
  const day = (col) => `to_char(max(${col}) ${TZ}, 'YYYY-MM-DD') AS day`;
  await uses('sign-in record', `SELECT lower(email) AS email, ${day('last_seen')} FROM manager_access_seen WHERE lower(email) = ANY($1::text[]) GROUP BY 1`, 'signed in');
  await uses('driver app', `SELECT lower(email) AS email, ${day('driver_last_seen')} FROM users WHERE lower(email) = ANY($1::text[]) GROUP BY 1`, 'driver app');
  await uses('Google or Microsoft sign-ins', `SELECT lower(u.email) AS email, ${day('x.last_login')} FROM user_identities x JOIN users u ON u.id = x.user_id WHERE lower(u.email) = ANY($1::text[]) GROUP BY 1`, 'signed in with Google or Microsoft');
  await uses('change log', `SELECT lower(actor) AS email, ${day('at')} FROM audit_log WHERE lower(actor) = ANY($1::text[]) GROUP BY 1`, 'made a change');
  await uses('staff clock', `SELECT lower(e.email) AS email, ${day('s.started_at')} FROM staff_shifts s JOIN employees e ON e.id = s.employee_id WHERE lower(e.email) = ANY($1::text[]) GROUP BY 1`, 'clocked in');
  await uses('driver clock', `SELECT lower(u.email) AS email, ${day('s.started_at')} FROM driver_shifts s JOIN users u ON u.id = s.user_id WHERE lower(u.email) = ANY($1::text[]) GROUP BY 1`, 'started a shift');

  let recordingSince = null;
  try {
    recordingSince = (await query(`SELECT to_char(min(first_seen) ${TZ}, 'YYYY-MM-DD') AS d FROM manager_access_seen`)).rows[0]?.d || null;
  } catch (e) { if (!missingTable(e)) notRead.push(`sign-in record (${why(e)})`); }

  const list = [...people.values()].map((p) => {
    const last = p.uses.sort((a, b) => b.day.localeCompare(a.day))[0] || null;
    const synthetic = p.email.endsWith('@drivers.bargainbay.ca');
    return {
      who: clean(p.name ? (synthetic ? p.name : `${p.name} (${p.email})`) : synthetic ? 'a driver with no name' : p.email),
      email: p.email, roles: [...p.roles.keys()], from: [...new Set(p.roles.values())], account: p.account,
      lastDay: last?.day || null, lastHow: last?.how || null
    };
  }).sort((a, b) => Number(b.roles.some((r) => OFFICE.has(r))) - Number(a.roles.some((r) => OFFICE.has(r))) || a.who.localeCompare(b.who));

  const problems = [];
  for (const p of list) {
    const office = p.roles.filter((r) => OFFICE.has(r));
    if (!office.length) continue;
    if (accountsRead && !p.account) {
      problems.push({ key: `noacct:${p.email}`, text: `${p.who} holds ${office.join(', ')} access but has no account. Sign-up does not check the email, so whoever registers that address first gets in.` });
    } else if (recordingSince && recordingSince <= addDays(today, -60) && (!p.lastDay || p.lastDay <= addDays(today, -60))) {
      problems.push({ key: `idle:${p.email}:${p.lastDay || 'never'}`, text: `${p.who} holds ${office.join(', ')} access and ${p.lastDay ? `has shown no use since ${p.lastDay}` : 'has shown no use at all'}.` });
    }
  }
  await attempt(notRead, 'removed access still in the server settings', async () => {
    const { rows } = await query('SELECT lower(email) AS email, role FROM staff_access WHERE revoked_at IS NOT NULL');
    for (const r of rows) {
      const v = ENV_ROLES.find(([, role]) => role === r.role)?.[0];
      if (v && emailList(env[v]).includes(r.email)) problems.push({ key: `still:${r.email}:${r.role}`, text: `${clean(r.email)}: ${r.role} access was removed on screen but the server settings still grant it.` });
    }
  });
  let portals = null;
  await attempt(notRead, 'client portal passwords', async () => {
    portals = (await query('SELECT count(*)::int AS k FROM clients WHERE portal_password_hash IS NOT NULL')).rows[0].k;
  });
  return { people: list, problems, portals, recordingSince, notRead };
}
const personLine = (p) => `${p.who}: ${p.roles.join(', ')}. ${p.lastDay ? `Last sign of use ${p.lastDay} (${p.lastHow}).` : 'No use recorded.'}${p.account ? '' : ' No account yet.'}`;
const accessNote = (a) => `${a.recordingSince ? `Sign-ins have been recorded since ${a.recordingSince}.` : 'Ordinary sign-ins are NOT recorded yet, so "no use recorded" does not mean unused.'} Not listed: referral partners, RS Ops logins, Vercel, Google, the bank and other outside services. I grant and remove nothing.`;

// ── 31. Does a backup actually restore? ─────────────────────────────────────
const MAX_DRILL_ROWS = 400_000;

// One statement with no parameters goes down the multi-statement path (migrations).
const adapt = (db) => ({
  query: async (sql, params) => {
    if (params && params.length) return db.query(sql, params);
    const res = await db.exec(sql);
    return Array.isArray(res) ? (res[res.length - 1] || { rows: [] }) : res;
  }
});

async function openThrowawayDb() {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  return { client: adapt(db), close: () => db.close() };
}

// Restores into a database made in memory, which is thrown away. restore() writes to
// the LIVE database when given no client, so it is never called without this one.
export async function restoreDrillRK({ dumpData = null, open = openThrowawayDb } = {}) {
  const out = { ran: false, ok: false, source: dumpData ? 'the backup file given' : 'a fresh copy of today\'s data', problems: [], verified: [], notVerified: [] };
  out.notVerified.push(
    dumpData ? 'That this file is the latest, or that anyone could find it on the day.' : 'No stored backup file: nothing here saves database backups automatically (npm run backup is run by hand).',
    'Neon point-in-time restore.',
    'The master tracker and the photos and signatures (copied to Drive; those copies were not opened).',
    'A restore into a real Postgres server with the real driver.'
  );
  let throwaway = null;
  try {
    const { dump, restore } = await import('./backup');
    let data = dumpData;
    if (!data) {
      const est = (await query(`SELECT COALESCE(SUM(GREATEST(c.reltuples,0)),0)::float AS k FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'public' AND c.relkind = 'r'`)).rows[0].k;
      if (est > MAX_DRILL_ROWS) throw new Error(`about ${Math.round(est)} rows is too many to copy in memory`);
      data = await dump();
    }
    if (!data?.tables) throw new Error('that is not a backup file');
    data = JSON.parse(JSON.stringify(data)); // exactly what a saved file would hold
    const rowCount = Object.values(data.tables).reduce((a, r) => a + r.length, 0);
    if (!rowCount) { out.ran = true; out.problems.push('The backup holds no rows at all.'); return out; }

    throwaway = await open();
    const { client } = throwaway;
    const { migrate } = await import('./migrate');
    const m = await migrate({ client });
    if (!m.ok) { out.ran = true; out.problems.push(`The migrations do not build a database: ${m.error}`); return out; }
    out.ran = true;

    const present = new Set((await client.query(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'public' AND c.relkind = 'r'`)).rows.map((r) => r.name));
    const jsonCols = (await client.query(`SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND data_type IN ('json','jsonb')`)).rows;
    let restored = 0, tables = 0;
    for (const [name, rows] of Object.entries(data.tables)) {
      if (name === 'schema_migrations') continue;
      if (!present.has(name)) {
        if (rows.length) out.problems.push(`${name}: ${plural(rows.length, 'row')} cannot be restored, no migration creates this table.`);
        continue;
      }
      try {
        await restore({ tables: { [name]: rows } }, { client, truncate: true });
        const got = (await client.query(`SELECT count(*)::int AS k FROM "${name}"`)).rows[0].k;
        if (got !== rows.length) out.problems.push(`${name}: ${got} of ${rows.length} rows came back.`);
        else { restored += got; tables += 1; }
      } catch (e) { out.problems.push(`${name}: would not restore (${why(e)}).`); }
      // The pg driver sends a JS array as a Postgres array, not JSON; the in-memory one does not.
      const arrays = jsonCols.filter((j) => j.t === name && rows.some((r) => Array.isArray(r[j.c])));
      for (const j of arrays) out.problems.push(`${name}.${j.c}: holds a JSON list, which the restore script would send wrongly to a real server (it would fail or save it as something else).`);
    }
    for (const [t, col] of [['invoices', 'total'], ['invoice_payments', 'amount'], ['orders', 'total']]) {
      if (!data.tables[t]?.length || !present.has(t)) continue;
      const want = c2(data.tables[t].reduce((a, r) => a + n(r[col]), 0));
      const got = c2((await client.query(`SELECT COALESCE(SUM("${col}"),0)::float AS v FROM "${t}"`)).rows[0].v);
      if (Math.abs(want - got) > 0.01) out.problems.push(`${t}: money adds to ${money(got)} after restore, ${money(want)} before.`);
      else out.verified.push(`${t} money adds up (${money(got)}).`);
    }
    out.verified.unshift(`${plural(restored, 'row')} in ${plural(tables, 'table')} restored into a throwaway database built from the migrations, counts matching.`);
    out.ok = out.problems.length === 0;
  } catch (e) {
    console.error('manager-third-risk: restore drill', e?.message || e);
    out.problems.push(`The restore check could not run: ${why(e)}.`);
  } finally {
    try { await throwaway?.close?.(); } catch {}
  }
  return out;
}

// ── 32. A service bill that jumped ──────────────────────────────────────────
const SERVICE_CAT = /insurance|software|utilit|rent|storage|phone|internet|lease|subscription|hosting|security/i;
const SERVICE_WHO = /\b(rogers|bell|telus|fido|koodo|freedom|virgin plus|twilio|google|microsoft|adobe|vercel|resend|anthropic|openai|elevenlabs|shopify|quickbooks|intuit|zoom|enbridge|hydro|alectra|elexicon)\b/i;
const JUMP_RATIO = 1.3;
const JUMP_MIN = 25;

export async function billJumpsRK({ today = torontoToday() } = {}) {
  await (await import('./finance')).ensureFinanceSchema();
  const { isMoneyOnly } = await import('./supplier-payments');
  const { rows } = await query(
    `SELECT to_char(incurred_on,'YYYY-MM') AS month, COALESCE(category,'') AS category,
            COALESCE(NULLIF(payee_override,''), NULLIF(payee,''), NULLIF(vendor,''), '') AS who, (amount + COALESCE(tax,0))::float AS amount
       FROM expenses WHERE incurred_on > $1::date - 220 AND incurred_on <= $1::date AND amount > 0`, [today]);
  const groups = new Map();
  for (const r of rows) {
    if (isMoneyOnly(r.category) || !(SERVICE_CAT.test(r.category) || SERVICE_WHO.test(r.who))) continue;
    const key = fold(r.who).replace(/\d+/g, '') || fold(r.category);
    const g = groups.get(key) || { key, who: r.who || r.category, months: new Map() };
    const m = g.months.get(r.month) || { total: 0, times: 0 };
    m.total += r.amount; m.times += 1;
    g.months.set(r.month, m);
    groups.set(key, g);
  }
  const thisMonth = today.slice(0, 7);
  const lastMonth = addDays(`${thisMonth}-01`, -1).slice(0, 7);
  const jumps = [];
  let tooNew = 0;
  for (const g of groups.values()) {
    // This month so far counts only if it is already high; otherwise judge last month.
    for (const month of [thisMonth, lastMonth]) {
      const cur = g.months.get(month);
      if (!cur) continue;
      const before = [...g.months].filter(([k]) => k < month).map(([, v]) => v.total).sort((a, b) => a - b);
      if (before.length < 2) { if (month === lastMonth) tooNew += 1; continue; }
      const mid = Math.floor(before.length / 2);
      const usual = before.length % 2 ? before[mid] : (before[mid - 1] + before[mid]) / 2;
      if (cur.total < usual * JUMP_RATIO || cur.total - usual < JUMP_MIN) continue;
      jumps.push({ key: `${g.key}:${month}`, who: clean(g.who), month, total: c2(cur.total), usual: c2(usual), times: cur.times, months: before.length });
      break;
    }
  }
  jumps.sort((a, b) => (b.total - b.usual) - (a.total - a.usual));
  return { jumps, watched: groups.size, tooNew };
}
const jumpLine = (j) => `${j.who}: ${money(j.total)} in ${j.month} over ${plural(j.times, 'payment')}, usually about ${money(j.usual)} a month (${j.months} months), up ${money(j.total - j.usual)}.`;
const JUMP_NOTE = 'Amounts include tax. A jump can be extra use, a yearly charge or two payments landing in one month, not a price rise.';

// ── The two tools ───────────────────────────────────────────────────────────
const page = (list, f) => ({ rows: list.slice(0, MAX_ROWS).map(f), more: Math.max(0, list.length - MAX_ROWS) });

const REPORTS = {
  async suspicious_orders(i, ctx) {
    const r = await suspiciousOrdersRK({ now: nowOf(ctx), days: Math.min(Math.max(n(i.days) || 14, 1), 90) });
    return {
      headline: `${r.flagged.length ? `${plural(r.flagged.length, 'unpaid order')} of ${r.looked} look suspicious.` : `None of the ${plural(r.looked, 'unpaid online order')} looks suspicious.`}${blind(r.notRead)}`,
      ...page(r.flagged, orderLine), notRead: r.notRead, note: ORDER_NOTE
    };
  },
  async invoice_hst(i, ctx) {
    const days = n(i.days);
    const r = await hstCheckRK({ since: days > 0 ? addDays(todayOf(ctx), -Math.round(days)) : null });
    return {
      headline: r.problems.length ? `${plural(r.problems.length, 'invoice')} of ${r.checked} have HST or totals that do not check.` : `All ${plural(r.checked, 'invoice')} checked: HST and totals agree.`,
      ...page(r.problems, hstRow),
      note: `Void invoices are skipped.${r.hiddenNumber ? ` ${plural(r.hiddenNumber, 'invoice charges', 'invoices charge')} HST with your HST number hidden.` : ''} Old no-HST sales may be on purpose. Nothing was changed.`
    };
  },
  async double_payments(i, ctx) {
    const r = await doublePaymentsRK({ today: todayOf(ctx), days: Math.min(Math.max(n(i.days) || 120, 7), 730) });
    return {
      headline: `${r.found.length ? `${plural(r.found.length, 'possible double entry', 'possible double entries')} in ${r.days} days, ${r.found.filter((f) => f.strong).length} strong.` : `I see no payment entered twice in ${r.days} days.`}${blind(r.notRead)}`,
      ...page(r.found, (f) => f.text), notRead: r.notRead, note: 'I remove nothing. Check each one against the bank, then fix it on the screen.'
    };
  },
  async renewals(i, ctx) {
    const r = await renewalsRK({ today: todayOf(ctx) });
    const soon = r.dates.filter((d) => d.days <= 60);
    return {
      headline: `${soon.length ? `${plural(soon.length, 'renewal')} due within 60 days or past.` : r.dates.length ? 'Nothing on record is due within 60 days.' : 'No renewal dates are on record, so nothing can warn.'}${r.gaps.length ? ` ${plural(r.gaps.length, 'date')} never given.` : ''}${blind(r.notRead)}`,
      ...page(r.dates, renewalLine), missing: r.gaps.slice(0, 12).map((g) => g.text), notOnRecord: r.noKind, notRead: r.notRead,
      note: 'Insurance, plate and licence dates go in with record_expiry; business licence, permit, safety certificate, CVOR, WSIB and others with risk_record.'
    };
  },
  async access(i, ctx) {
    const a = await accessRK({ today: todayOf(ctx), env: ctx.env || process.env });
    const from = Math.max(0, Math.floor(n(i.offset)));
    return {
      headline: `${plural(a.people.length, 'person has', 'people have')} some access.${a.problems.length ? ` ${plural(a.problems.length, 'thing')} to look at.` : ''}${blind(a.notRead)}`,
      problems: a.problems.slice(0, 10).map((p) => p.text),
      rows: a.people.slice(from, from + 15).map(personLine), more: Math.max(0, a.people.length - from - 15),
      clientPortals: a.portals === null ? 'unknown' : `${plural(a.portals, 'delivery client has', 'delivery clients have')} a shared portal password.`,
      notRead: a.notRead, note: accessNote(a)
    };
  },
  async backup_restore(i, ctx) {
    const r = await (ctx.drill || restoreDrillRK)({});
    return {
      headline: !r.ran ? 'I could NOT check that a backup restores.' : r.ok ? `A copy of ${r.source === 'the backup file given' ? 'that backup' : 'today\'s data'} restores. No stored backup was tested.` : `The restore FAILED in ${plural(r.problems.length, 'place')}.`,
      rows: r.problems.slice(0, 12), verified: r.verified, notVerified: r.notVerified,
      note: 'The live database was only read. Say what was not verified; never call this "backups are fine".'
    };
  },
  async bill_jumps(i, ctx) {
    const r = await billJumpsRK({ today: todayOf(ctx) });
    return {
      headline: r.jumps.length ? `${plural(r.jumps.length, 'service bill')} jumped.` : `No jump among ${plural(r.watched, 'service bill')} I can compare.`,
      ...page(r.jumps, jumpLine), note: `${JUMP_NOTE}${r.tooNew ? ` ${plural(r.tooNew, 'bill is', 'bills are')} too new to judge.` : ''}`
    };
  }
};

export const TOOLS_RK = [
  {
    name: 'risk_check',
    description: 'Read only: suspicious_orders, invoice_hst, double_payments, renewals, access (who and last use), backup_restore (slow), bill_jumps. Reports only; cancels, removes and changes nothing.',
    input_schema: {
      type: 'object',
      properties: {
        report: { type: 'string', enum: Object.keys(REPORTS) },
        days: { type: 'number', description: 'How far back (orders, HST, double payments)' },
        offset: { type: 'number', description: 'access: skip this many people' }
      },
      required: ['report']
    }
  },
  {
    name: 'risk_record',
    description: 'Record when a business licence, permit, vehicle safety certificate, CVOR, WSIB or other paper runs out. NOT insurance, plate or driver licence (record_expiry). His date only. Read back, runs after his yes.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: Object.keys(RENEWAL_KINDS) },
        subject: { type: 'string', description: 'Which one: the licence name or the van' },
        expires_on: { type: 'string', description: 'YYYY-MM-DD' }
      },
      required: ['kind', 'subject', 'expires_on']
    }
  }
];
export const NAMES_RK = new Set(TOOLS_RK.map((t) => t.name));
export const GATED_RK = new Set(['risk_record']);

export async function readBackRK(name, i = {}) {
  if (name !== 'risk_record') return name;
  return `record that the ${RENEWAL_KINDS[i.kind] || 'document'} for ${clean(i.subject)} expires on ${i.expires_on}`;
}

async function record(i, ctx, said) {
  if (!Object.hasOwn(RENEWAL_KINDS, i.kind)) return { error: 'What kind: business licence, permit, safety certificate, CVOR, WSIB or other?' };
  const subject = clean(String(i.subject || '').trim()).slice(0, 80);
  if (!fold(subject)) return { error: 'Which one is it for?' };
  const date = String(i.expires_on || '').trim();
  const t = Date.parse(`${date}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== date) return { error: 'I need the date as year, month and day.' };
  const days = (t - Date.parse(`${todayOf(ctx)}T12:00:00Z`)) / 86400_000;
  if (days < -366 || days > 3660) return { error: `${date} does not look right. Please check the year.` };
  const line = `${RENEWAL_KINDS[i.kind]} for ${subject} expires ${date}`;
  if (ctx.dry) return { ok: true, said: `I would record: ${line}` };
  await ensureRiskSchema();
  await query(
    `INSERT INTO manager_renewals (kind, subject, subject_key, expires_on, set_by) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (kind, subject_key) DO UPDATE SET subject = EXCLUDED.subject, expires_on = EXCLUDED.expires_on, set_by = EXCLUDED.set_by, set_at = now()`,
    [i.kind, subject, fold(subject), date, BY]);
  if (said) await said(ctx.callId, ctx.dept, 'risk_record', line, { kind: i.kind, subject, expiresOn: date });
  return { ok: true, said: line };
}

export async function runToolRK(name, input = {}, ctx = {}, said) {
  if (!NAMES_RK.has(name)) return { error: 'Unknown tool.' };
  if (!hasDb()) return { error: 'I cannot reach the records.' };
  try {
    if (name === 'risk_record') return await record(input, ctx || {}, said);
    if (!Object.hasOwn(REPORTS, input.report)) return { error: 'Which check?' };
    return await REPORTS[input.report](input, ctx || {});
  } catch (e) {
    console.error(`${name} ${input.report || ''} failed`, e?.message || e);
    return { error: `I could not check that, so do not read it as fine: ${why(e)}` };
  }
}

// ── The automatic jobs (email to the owner or office; each problem once) ────
export const JOBS_RK = {
  rk_orders: { label: 'Suspicious unpaid online orders', audience: 'office', defaultOn: true, hours: [8, 22], cap: 1 },
  rk_invoice_hst: { label: 'An invoice whose HST or totals do not check', audience: 'owner', defaultOn: true, hours: [9, 12], cap: 1 },
  rk_double_payment: { label: 'A payment that looks recorded twice', audience: 'owner', defaultOn: true, hours: [9, 13], cap: 1 },
  rk_renewals: { label: 'Licences, permits and certificates running out, and dates never given', audience: 'owner', defaultOn: true, hours: [8, 12], cap: 1 },
  rk_access: { label: 'Weekly: access that should be looked at', audience: 'owner', defaultOn: false, hours: [9, 12], cap: 1, weekday: 'Mon' },
  rk_backup_restore: { label: 'Monthly: a backup that would not restore', audience: 'owner', defaultOn: false, hours: [3, 7], cap: 1 },
  rk_bill_jumps: { label: 'A service bill that jumped', audience: 'owner', defaultOn: true, hours: [9, 12], cap: 1 }
};

const mark = (k) => createHash('sha1').update(String(k)).digest('base64url').slice(0, 10);

async function digest(job, problems, { subject, intro = '', link = '' }) {
  if (!problems.length) return [];
  let done = new Set();
  try {
    done = new Set((await query('SELECT ref FROM manager_auto_sends WHERE job = $1', [job])).rows.flatMap((r) => String(r.ref).split('.')));
  } catch (e) {
    if (!missingTable(e)) throw e; // unreadable ledger: send nothing rather than repeat everything
  }
  const fresh = problems.filter((p) => !done.has(mark(p.key))).slice(0, 30);
  if (!fresh.length) return [];
  const title = typeof subject === 'function' ? subject(fresh.length) : subject;
  return [{
    ref: fresh.map((p) => mark(p.key)).join('.'), channel: 'email', to: SERVICE_EMAIL, subject: title, label: title,
    body: fresh.map((p) => p.text).join('\n'),
    html: `${intro ? `<p>${esc(intro)}</p>` : ''}<ul>${fresh.map((p) => `<li>${esc(p.text)}</li>`).join('')}</ul>${link ? `<p><a href="${SITE_URL}${link}">Open it</a></p>` : ''}`
  }];
}
const unread = (what, e, today) => {
  console.error(`manager-third-risk: ${what} unreadable`, e?.message || e);
  return { key: `unread:${what}:${today.slice(0, 7)}`, text: `I could not check ${what} (${why(e)}). Do not read that as all fine.` };
};
const unreadAll = (list, today) => list.map((x) => unread(x.split(' (')[0], new Error(x), today));

function plan(job, what, gather, opts) {
  return async (ctx = {}) => {
    const today = todayOf(ctx);
    let problems;
    try { problems = await gather(ctx, today); } catch (e) { problems = [unread(what, e, today)]; }
    return digest(job, problems, opts);
  };
}

export const PLANS_RK = {
  rk_orders: plan('rk_orders', 'new orders', async (ctx, today) => {
    const r = await suspiciousOrdersRK({ now: nowOf(ctx) });
    return [...r.flagged.map((f) => ({ key: `order:${f.order}`, text: orderLine(f) })), ...unreadAll(r.notRead, today)];
  }, { subject: (k) => `${plural(k, 'order')} to check before the unit is held for them`, intro: ORDER_NOTE, link: '/admin/orders' }),

  rk_invoice_hst: plan('rk_invoice_hst', 'HST on invoices', async (ctx, today) => {
    const r = await hstCheckRK({ since: addDays(today, -45) });
    return r.problems.map((p) => ({ key: `hst:${p.id}:${p.subtotal}:${p.hst}`, text: hstRow(p) }));
  }, { subject: (k) => `${plural(k, 'invoice')} with HST to check`, intro: 'Invoices from the last 45 days. Nothing was changed.', link: '/admin/invoices' }),

  rk_double_payment: plan('rk_double_payment', 'payments entered twice', async (ctx, today) => {
    const r = await doublePaymentsRK({ today, days: 30 });
    return [...r.found, ...unreadAll(r.notRead, today)];
  }, { subject: (k) => `${plural(k, 'payment')} that may be recorded twice`, intro: 'Nothing was removed. Check against the bank.', link: '/admin/invoices' }),

  rk_renewals: plan('rk_renewals', 'renewal dates', async (ctx, today) => {
    const r = await renewalsRK({ today });
    // Insurance, plate and licence warnings are risk_expiry's; here only the others and the gaps.
    const due = r.dates.filter((d) => d.from === 'renewal' && d.days <= 60)
      .map((d) => ({ key: `ren:${d.id}:${d.expires_on}:${d.days < 0 ? 'expired' : d.days <= 14 ? 'soon' : 'due'}`, text: renewalLine(d) }));
    return [...due, ...r.gaps, ...unreadAll(r.notRead, today)];
  }, { subject: 'Renewals to look after', intro: 'Tell your Manager the date and it will warn you before it runs out.' }),

  rk_access: plan('rk_access', 'who has access', async (ctx, today) => {
    const a = await accessRK({ today, env: ctx.env || process.env });
    return [...a.problems, ...unreadAll(a.notRead, today)];
  }, { subject: (k) => `${plural(k, 'access item')} to look at`, intro: 'Nothing was granted or removed.', link: '/admin/operations' }),

  // Heavy, so once a month: the result is kept and later passes reuse it.
  rk_backup_restore: plan('rk_backup_restore', 'that a backup restores', async (ctx, today) => {
    if (Number(today.slice(8)) > 7) return [];
    const month = today.slice(0, 7);
    let last = await getSetting('manager_restore_drill', null);
    if (last?.month !== month) {
      const r = await (ctx.drill || restoreDrillRK)({});
      last = { month, problems: r.ok ? [] : r.problems.slice(0, 15) };
      if (!ctx.dry) await setSetting('manager_restore_drill', last);
    }
    return last.problems.map((text) => ({ key: `drill:${month}:${text}`, text }));
  }, { subject: 'A database backup would not restore cleanly', intro: 'Tested by copying the data into a throwaway database. The live one was only read.' }),

  rk_bill_jumps: plan('rk_bill_jumps', 'service bills', async (ctx, today) => {
    const r = await billJumpsRK({ today });
    return r.jumps.map((j) => ({ key: `jump:${j.key}`, text: jumpLine(j) }));
  }, { subject: (k) => `${plural(k, 'service bill')} jumped`, intro: JUMP_NOTE, link: '/admin/financial' })
};
