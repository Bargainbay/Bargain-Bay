// The Manager's service checks: customers, the website and the stock list. Same
// shape as lib/manager-auto-floor, run by the same runner (lib/manager-auto.js).
//
// Nothing here is ever sent to a customer. Each job is quiet unless something is
// wrong, and EACH PROBLEM IS REPORTED ONCE: a message's ref is the list of the
// problems in it, so the next pass reads the send ledger and leaves those out.
// Plans only READ. A source that cannot be read is a problem of its own (said
// once a week), never "all fine".
//
// Do NOT import manager-auto* from here: they merge these objects in.
import { createHash } from 'node:crypto';
import { query } from './db';
import { torontoToday, money, phoneKey, SERVICE_EMAIL, dispatchDesk } from './constants';
import { SITE_URL } from './site';

export const JOBS_SERVICE = {
  service_order_unbooked: { label: 'Paid order not booked for delivery', audience: 'office', defaultOn: true, hours: [9, 11], cap: 1 },
  service_no_proof: { label: 'Delivery closed with no signature and no photo', audience: 'office', defaultOn: true, hours: [9, 11], cap: 1 },
  service_email_waiting: { label: 'Customer email with no reply for one hour', audience: 'office', defaultOn: true, hours: [7, 23], cap: 1 },
  // Off: sees only our Twilio numbers, and a call returned from RingCentral is invisible.
  service_missed_call: { label: 'Missed call on a Twilio number, not returned (cannot see RingCentral)', audience: 'office', defaultOn: false, hours: [9, 19], cap: 1 },
  service_bad_rating: { label: 'Poor after-delivery rating on our own form (not Google reviews)', audience: 'office', defaultOn: true, hours: [9, 20], cap: 1 },
  service_site_down: { label: 'Website or checkout page not loading', audience: 'owner', defaultOn: true, hours: [0, 24], cap: 1 },
  // Off: overlaps the Manager's price and stock-photo issues and the stock-photo email.
  service_listing_blank: { label: 'Unit on the website with no price or no picture at all', audience: 'office', defaultOn: false, hours: [10, 11], cap: 1 },
  service_serial_twice: { label: 'Same serial number on two unsold units', audience: 'office', defaultOn: true, hours: [10, 11], cap: 1 },
  service_price_low: { label: 'Unit priced under half of others of the same model', audience: 'office', defaultOn: true, hours: [10, 11], cap: 1 },
  // Off: overlaps the weekly markdown proposal.
  service_unsold_60: { label: 'Weekly: units that have just reached 60 days unsold', audience: 'office', defaultOn: false, hours: [10, 11], cap: 1, weekday: 'Mon' }
};

const H = 3600_000;
const MAX_PER_MESSAGE = 100;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const mondayOf = (iso) => addDays(iso, -((new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7));
const nowOf = (ctx) => ctx.now || new Date();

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

const blind = (what, why, now) => {
  console.error(`manager-service: ${what} unreadable`, why);
  return { key: `blind:${what}:${mondayOf(torontoToday(now))}`, blind: true,
    line: `I could not check ${what} (${String(why).slice(0, 150)}). Do not read that as all fine.` };
};

// A source that throws becomes one "could not check" line beside whatever else was found.
async function look(problems, what, now, fn) {
  try { await fn(); } catch (e) { problems.push(blind(what, e?.message || e, now)); }
}

async function email(job, problems, { to = SERVICE_EMAIL, subject, intro = '', link = '' }) {
  if (!problems.length) return [];
  const done = await reported(job);
  const todo = problems.filter((p) => !done.has(mark(p.key)));
  if (!todo.length) return [];
  const take = todo.slice(0, MAX_PER_MESSAGE);
  const lines = take.map((p) => p.line);
  const title = take.every((p) => p.blind) ? `I could not run a check: ${JOBS_SERVICE[job].label}` : subject(take.filter((p) => !p.blind).length);
  return [{
    ref: take.map((p) => mark(p.key)).join('.'), channel: 'email', to, subject: title, label: title, body: lines.join('\n'),
    html: `${intro ? `<p>${esc(intro)}</p>` : ''}<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>${todo.length > take.length ? `<p>${todo.length - take.length} more will follow.</p>` : ''}${link ? `<p><a href="${SITE_URL}${link}">Open</a></p>` : ''}`
  }];
}

// ── 1. Paid, to be delivered, and not on a day ──────────────────────────────
// Tomorrow's promised orders with no stop are already in the evening plan.
async function orderUnbooked(ctx) {
  const now = nowOf(ctx);
  const today = torontoToday(now);
  const problems = [];
  await look(problems, 'orders against the dispatch board', now, async () => {
    const { rows } = await query(
      `SELECT o.id, o.order_number, o.name, o.delivery_date::text AS promised, j.job_number,
              ($1::date - (o.created_at AT TIME ZONE 'America/Toronto')::date)::int AS days
         FROM orders o
         LEFT JOIN LATERAL (
           SELECT j.job_number, j.job_date, j.status FROM jobs j
            WHERE j.order_id = o.id AND j.status <> 'cancelled'
              AND NOT (j.status = 'done' AND EXISTS (SELECT 1 FROM job_items i WHERE i.job_id = j.id AND i.delivered = false))
            ORDER BY j.id DESC LIMIT 1) j ON true
        WHERE o.delivery_method = 'delivery' AND o.status IN ('confirmed','ready','out_for_delivery')
          AND o.created_at > $2::timestamptz - interval '30 days'
          AND GREATEST(o.created_at, COALESCE((SELECT max(p.paid_at) FROM invoices v JOIN invoice_payments p ON p.invoice_id = v.id
                                                 WHERE v.order_id = o.id), o.created_at)) < $2::timestamptz - interval '24 hours'
          AND (o.preorder_eta IS NULL OR o.preorder_eta <= $1::date)
          AND (j.job_number IS NULL OR (j.job_date IS NULL AND j.status NOT IN ('done','failed')))
          AND NOT (j.job_number IS NULL AND o.delivery_date IS NOT DISTINCT FROM $1::date + 1)
        ORDER BY o.created_at`, [today, now.toISOString()]);
    for (const r of rows) {
      problems.push({ key: `order:${r.id}`,
        line: `${r.order_number} ${r.name || 'no name'}: sold ${plural(r.days, 'day')} ago, ${r.job_number ? `${r.job_number} has no delivery day` : 'not on the dispatch board'}${r.promised ? ` (date on the order ${r.promised})` : ''}` });
    }
  });
  return email('service_order_unbooked', problems, {
    to: dispatchDesk(), subject: (n) => `${plural(n, 'paid order')} not booked for delivery`, link: '/admin/dispatch'
  });
}

// ── 2. Closed with no proof ─────────────────────────────────────────────────
// Two hours' grace: a phone uploads the pictures when it finds signal.
async function noProof(ctx) {
  const now = nowOf(ctx);
  const problems = [];
  await look(problems, 'finished stops', now, async () => {
    const { rows } = await query(
      `SELECT j.id, j.job_number, j.customer_name, COALESCE(u.name, u.email) AS driver,
              to_char(COALESCE(j.completed_at, j.time_out) AT TIME ZONE 'America/Toronto', 'Mon DD') AS day
         FROM jobs j LEFT JOIN users u ON u.id = j.driver_id
        WHERE j.type = 'delivery' AND j.status = 'done' AND j.signature_path IS NULL
          AND NOT EXISTS (SELECT 1 FROM job_photos p WHERE p.job_id = j.id)
          AND COALESCE(j.completed_at, j.time_out) BETWEEN $1::timestamptz - interval '3 days' AND $1::timestamptz - interval '2 hours'
        ORDER BY COALESCE(j.completed_at, j.time_out)`, [now.toISOString()]);
    for (const r of rows) {
      problems.push({ key: `job:${r.id}`, line: `${r.job_number} ${r.customer_name || 'no name'}, ${r.day}, ${r.driver || 'no driver'}: no signature and no photo` });
    }
  });
  return email('service_no_proof', problems, {
    to: dispatchDesk(), subject: (n) => `${n} ${n === 1 ? 'delivery' : 'deliveries'} with no proof`, link: '/admin/dispatch'
  });
}

// ── 3. A customer wrote and nobody answered ─────────────────────────────────
// "Customer" = the sender is on an order, invoice, quote, lead or client record.
const OURS = /@(bargainbay\.ca|rssolutions\.ca|drivers\.bargainbay\.ca)$/;
const AUTO = /^\W*(automatic reply|auto[- ]?reply|autoreply|auto[- ]?response|out of office|accepted:|declined:|undeliverable)/i;
const addressOf = (from) => String(/<([^>]+)>/.exec(String(from || ''))?.[1] || from || '').trim().toLowerCase();
const sentAt = (m) => Number(m.internalDate) || Date.parse(m.date || '') || 0;

async function customerAddresses(addresses) {
  if (!addresses.length) return new Set();
  const { rows } = await query(
    `SELECT lower(email) AS e FROM orders WHERE lower(email) = ANY($1::text[])
     UNION SELECT lower(email) FROM invoices WHERE lower(email) = ANY($1::text[])
     UNION SELECT lower(email) FROM quotes WHERE lower(email) = ANY($1::text[])
     UNION SELECT lower(email) FROM leads WHERE lower(email) = ANY($1::text[])
     UNION SELECT lower(contact_email) FROM clients WHERE lower(contact_email) = ANY($1::text[])`, [addresses]);
  const staff = new Set(`${process.env.ADMIN_EMAILS || ''},${process.env.SALES_EMAILS || ''}`.toLowerCase().split(',').map((s) => s.trim()).filter(Boolean));
  return new Set(rows.map((r) => r.e).filter((e) => !staff.has(e)));
}

// "Thanks, see you then" after our answer needs no reply. Only the writer's own new
// words count (Gmail's preview, cut at the quoted message), and any question or
// problem word keeps it on the list.
export function isThanksOnly(snippet) {
  const own = String(snippet || '').replace(/&#39;/g, "'")
    .split(/\s(?:On (?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|\d)|Sent from my |Get Outlook|-----)/)[0].trim();
  if (!own || own.length > 120 || own.includes('?')) return false;
  if (/\b(but|not|n't|still|however|when|where|how|why|can|could|please|need|issue|problem|broken|leak|refund|cancel|call me)\b|n't/i.test(own)) return false;
  return /^(?:(?:hi|hello|hey)\b[^,!.]*[,!.]\s*)?(?:ok(?:ay)?[,!. ]+)?(?:thank|thanks|thx|ty\b|ok\b|okay\b|got it|perfect|great|awesome|sounds good|received|will do|appreciate|cheers|no problem)/i.test(own);
}

const EMAIL_WAIT = 1 * H;
const stamp = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(d));

// Where the order they are writing about stands: the invoice named in the subject,
// else one still to be delivered, else their latest. `doneAt` is set only when
// everything on it arrived: what they wrote before that needs no chasing.
async function orderNow(email, subject) {
  const invoice = /INV-\d+/i.exec(String(subject || ''))?.[0].toUpperCase() || null;
  try {
    const { rows } = await query(
      `SELECT o.order_number, j.status, j.job_date::text AS day,
              CASE WHEN j.short THEN NULL
                   ELSE COALESCE(o.delivered_at, CASE WHEN j.status = 'done' THEN COALESCE(j.completed_at, j.time_out) END) END AS done_at
         FROM orders o
         LEFT JOIN LATERAL (
           SELECT status, job_date, completed_at, time_out,
                  EXISTS (SELECT 1 FROM job_items i WHERE i.job_id = jobs.id AND i.delivered = false) AS short
             FROM jobs WHERE order_id = o.id AND status <> 'cancelled' ORDER BY id DESC LIMIT 1) j ON true
        WHERE o.status <> 'cancelled'
          AND (lower(o.email) = $1 OR o.id IN (SELECT order_id FROM invoices WHERE number = $2 AND lower(email) = $1))
        ORDER BY COALESCE(o.id IN (SELECT order_id FROM invoices WHERE number = $2), false) DESC,
                 (j.short IS TRUE OR (o.status <> 'delivered' AND j.status IS DISTINCT FROM 'done')) DESC,
                 o.created_at DESC
        LIMIT 1`, [email, invoice]);
    const r = rows[0];
    if (!r) return { note: '', doneAt: 0 };
    const doneAt = r.done_at ? new Date(r.done_at).getTime() : 0;
    const note = doneAt ? ` (${r.order_number} delivered ${stamp(doneAt)})`
      : r.status === 'failed' ? ` (${r.order_number} delivery failed)`
        : r.day && r.status !== 'done' ? ` (${r.order_number} delivery set for ${r.day})` : '';
    return { note, doneAt };
  } catch (e) {
    console.error('manager-service: order status unreadable', e?.message || e);
    return { note: '', doneAt: 0 }; // unknown: still report the email
  }
}

async function emailWaiting(ctx) {
  const now = nowOf(ctx);
  const problems = [];
  await look(problems, 'the mailboxes', now, async () => {
    const gmail = ctx.gmail || await import('./gmail');
    if (!ctx.gmail && !gmail.gmailConfigured()) throw new Error('email is not connected');
    const boxes = gmail.inboxes();
    if (!boxes.length) throw new Error('no mailbox is connected');
    const inbound = new Map();
    const readable = [];
    for (const box of boxes) {
      await look(problems, `the mailbox ${box}`, now, async () => {
        const { emails } = await gmail.listSubjects(box, { query: '{in:inbox deliveredto:bargain.bay.save@gmail.com label:dispatch} newer_than:3d -from:me -category:promotions -category:social', max: 200 });
        readable.push(box);
        for (const m of emails) {
          const from = addressOf(m.from);
          if (!from.includes('@') || OURS.test(from) || AUTO.test(m.subject || '')) continue;
          if (!inbound.has(from)) inbound.set(from, []);
          inbound.get(from).push({ ...m, box, at: sentAt(m) });
        }
      });
    }
    const customers = await customerAddresses([...inbound.keys()]);
    for (const [from, mails] of inbound) {
      if (!customers.has(from)) continue;
      mails.sort((a, b) => a.at - b.at);
      if (now.getTime() - mails[0].at < EMAIL_WAIT) continue;
      // A reply from ANY of our mailboxes counts.
      await look(problems, `replies to ${from}`, now, async () => {
        let replied = 0;
        for (const box of readable) {
          const { emails } = await gmail.listSubjects(box, { query: `in:sent newer_than:4d to:${from.replace(/[^a-z0-9@._+-]/g, '')}`, max: 20 });
          for (const m of emails) replied = Math.max(replied, sentAt(m));
        }
        let first = null;
        let order = null;
        for (const m of mails) {
          if (m.at <= replied || (replied && isThanksOnly(m.snippet))) continue;
          const o = await orderNow(from, m.subject);
          if (m.at < o.doneAt) continue; // delivered since they wrote
          first = m; order = o; break;
        }
        if (!first || now.getTime() - first.at < EMAIL_WAIT) return;
        const hours = Math.floor((now.getTime() - first.at) / H);
        problems.push({ key: `mail:${from}:${first.id}`,
          line: `${from} wrote to ${first.box} ${plural(hours, 'hour')} ago (${stamp(first.at)}), no reply: "${String(first.subject || 'no subject').slice(0, 90)}"${order.note}` });
      });
    }
  });
  return email('service_email_waiting', problems, {
    subject: (n) => `${plural(n, 'customer email')} waiting for a reply`,
    intro: 'An answer by phone or text is not visible to me.'
  });
}

// ── 4. Missed calls, as far as Twilio knows ─────────────────────────────────
const MISSED = ['no-answer', 'busy', 'canceled', 'failed'];

async function twilioCalls({ fetcher = fetch, env = process.env, now }) {
  const sid = env.TWILIO_ACCOUNT_SID;
  if (!sid || !env.TWILIO_AUTH_TOKEN) throw new Error('Twilio is not set up');
  const headers = { Authorization: 'Basic ' + Buffer.from(`${sid}:${env.TWILIO_AUTH_TOKEN}`).toString('base64') };
  let path = `/2010-04-01/Accounts/${sid}/Calls.json?PageSize=200&StartTime%3E=${addDays(torontoToday(now), -3)}`;
  const calls = [];
  for (let page = 0; path && page < 5; page += 1) {
    const res = await fetcher(`https://api.twilio.com${path}`, { headers, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`Twilio answered ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data.calls)) throw new Error('Twilio sent no call list');
    calls.push(...data.calls);
    path = data.next_page_uri || null;
  }
  return calls;
}

// A call written down by a rep after the missed one counts as returned.
async function loggedBack(number, since) {
  const key = phoneKey(number);
  if (!key) return false;
  const { rows } = await query(
    `SELECT 1 FROM leads l JOIN lead_activities a ON a.lead_id = l.id
      WHERE l.phone_key = $1 AND a.kind = 'call' AND a.occurred_at > $2::timestamptz
     UNION ALL SELECT 1 FROM customers c JOIN customer_activity a ON a.customer_id = c.id
      WHERE c.phone_key = $1 AND a.kind = 'call' AND a.at > $2::timestamptz LIMIT 1`, [key, since]);
  return rows.length > 0;
}

async function missedCall(ctx) {
  const now = nowOf(ctx);
  const problems = [];
  await look(problems, 'the Twilio call log', now, async () => {
    const calls = (await twilioCalls({ fetcher: ctx.fetcher, env: ctx.env, now }))
      .map((c) => ({ ...c, at: Date.parse(c.start_time || c.date_created || ''), out: String(c.direction || '').startsWith('outbound') }))
      .filter((c) => Number.isFinite(c.at))
      .sort((a, b) => a.at - b.at);
    const { callerFor } = await import('./manager-policy');
    const seen = new Set();
    for (const c of calls) {
      if (c.out || !MISSED.includes(c.status) || seen.has(c.from) || callerFor(c.from)) continue;
      const age = now.getTime() - c.at;
      if (age < H || age > 48 * H || !phoneKey(c.from)) continue;
      const answered = calls.some((x) => x.at > c.at
        && ((x.out && x.to === c.from) || (!x.out && x.from === c.from && x.status === 'completed' && Number(x.duration) > 0)));
      if (answered || await loggedBack(c.from, new Date(c.at).toISOString())) continue;
      seen.add(c.from);
      const when = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(c.at));
      problems.push({ key: `call:${c.sid}`, line: `${c.from} rang ${c.to} on ${when}, not answered and no call back on record` });
    }
  });
  return email('service_missed_call', problems, {
    subject: (n) => `${plural(n, 'missed call')} not returned`,
    intro: 'Twilio numbers only. Calls to the RingCentral lines, and call backs made from them, are not visible to me.'
  });
}

// ── 5. Poor ratings ─────────────────────────────────────────────────────────
// Google reviews are not read here: these are our own after-delivery ratings.
// 1 and 2 stars are already sent at once by owner_alert, so only what it missed.
async function badRating(ctx) {
  const now = nowOf(ctx);
  const problems = [];
  await look(problems, 'customer ratings', now, async () => {
    const { rows } = await query(
      `SELECT r.id, r.rating, r.comment, r.order_number, o.name, r.created_at
         FROM order_ratings r LEFT JOIN orders o ON o.id = r.order_id
        WHERE r.rating <= 3 AND r.created_at > $1::timestamptz - interval '7 days' ORDER BY r.created_at`, [now.toISOString()]);
    let told = new Set();
    if (rows.some((r) => r.rating <= 2)) {
      const sent = await query(`SELECT ref FROM manager_auto_sends WHERE job = 'owner_alert' AND ref LIKE 'rating:%'`)
        .catch((e) => { if (/does not exist/i.test(e?.message || '')) return { rows: [] }; throw e; });
      told = new Set(sent.rows.map((r) => r.ref));
    }
    for (const r of rows) {
      const fresh = now.getTime() - new Date(r.created_at).getTime() < 20 * H;
      if (r.rating <= 2 && (fresh || told.has(`rating:${r.id}`))) continue;
      problems.push({ key: `rating:${r.id}`, line: `${r.name || 'A customer'}, ${r.order_number}: ${r.rating} out of 5${r.comment ? `, "${String(r.comment).slice(0, 160)}"` : ''}` });
    }
  });
  return email('service_bad_rating', problems, {
    subject: (n) => `${plural(n, 'poor rating')} from customers`,
    intro: 'From our own rating form after delivery. I cannot read new Google reviews.'
  });
}

// ── 6. Is the shop up ───────────────────────────────────────────────────────
// Page loads only: it cannot prove an order can actually be placed.
export const SITE_PAGES = ['/', '/shop', '/cart', '/checkout'];

async function pageProblem(path, fetcher) {
  try {
    const res = await fetcher(`${SITE_URL}${path}`, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!res.ok) return `answers ${res.status}`;
    const text = res.text ? await res.text() : '';
    return /Application error: a (client|server)-side exception/i.test(text) ? 'shows an application error' : '';
  } catch (e) { return `did not answer (${String(e?.message || 'no answer').slice(0, 60)})`; }
}

async function siteDown(ctx) {
  const now = nowOf(ctx);
  const fetcher = ctx.fetcher || fetch;
  const wait = ctx.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const check = (paths) => Promise.all(paths.map(async (path) => ({ path, why: await pageProblem(path, fetcher) })));
  let bad = (await check(SITE_PAGES)).filter((p) => p.why);
  if (!bad.length) return [];
  await wait(8000); // one blip is not an outage
  bad = (await check(bad.map((p) => p.path))).filter((p) => p.why);
  if (!bad.length) return [];
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(now));
  // Said again only if it is still down in the next six hour block.
  const block = `${torontoToday(now)}:${Math.floor(hour / 6)}`;
  const done = await reported('service_site_down');
  const todo = bad.filter((p) => !done.has(mark(`${p.path}:${block}`)));
  if (!todo.length) return [];
  const speak = `the website is not loading: ${todo.map((p) => `${p.path === '/' ? 'home page' : p.path.slice(1)} ${p.why}`).join(', ')}`;
  return [{ ref: todo.map((p) => mark(`${p.path}:${block}`)).join('.'), channel: 'owner', to: 'you', severe: false, speak, label: speak,
    body: `Manager: ${speak}. ${SITE_URL}` }];
}

// ── Stock ───────────────────────────────────────────────────────────────────
// Live on the site, not sold, not held. Read directly so a failed read throws.
async function unsoldLive(now) {
  const { rows } = await query(
    `SELECT p.sku, p.make, p.model, p.category, p.title, p.image_url, p.price::float AS price,
            COALESCE(c.price, p.price)::float AS shown
       FROM products p LEFT JOIN clearance c ON upper(c.sku) = upper(p.sku) AND c.active
      WHERE p.active AND p.sold_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM order_items i JOIN orders o ON o.id = i.order_id
                         WHERE i.sku = p.sku AND o.status NOT IN ('cancelled','refunded','pending_payment'))
        AND NOT EXISTS (SELECT 1 FROM reservations r WHERE r.sku = p.sku AND r.expires_at > $1::timestamptz)
      ORDER BY p.sku`, [now.toISOString()]);
  return rows;
}

const unitName = (u) => `${u.sku} ${[u.make, u.model].filter(Boolean).join(' ')}`.trim();

async function trackerRows(ctx) {
  if (ctx.trackerRows) return ctx.trackerRows();
  const s = await import('./sheets');
  if (!s.sheetsConfigured()) throw new Error('the tracker is not connected');
  const rows = await s.readTrackerRows();
  if (!rows.length) throw new Error('the tracker read came back empty');
  return rows;
}

// ── 7. Nothing to look at, or nothing to pay ────────────────────────────────
// listing_gaps covers photos of the ACTUAL unit and unpriced tracker rows. This
// is only what a shopper sees blank: no price, or placeholder art with no photo.
async function listingBlank(ctx) {
  const now = nowOf(ctx);
  const problems = [];
  await look(problems, 'units on the website', now, async () => {
    const units = await unsoldLive(now);
    for (const u of units) {
      if (!(u.shown > 0)) problems.push({ key: `price:${u.sku}`, line: `${unitName(u)}: on the website with no price` });
    }
    await look(problems, 'pictures', now, async () => {
      const images = await import('./images');
      await (await import('./model-photos')).warmModelPhotos();
      const noStock = ctx.noPicture || ((u) => !images.hasRealImage({ id: u.sku, make: u.make, model: u.model, category: u.category, title: u.title, imageUrl: u.image_url }));
      let blankOnes = units.filter(noStock);
      if (!blankOnes.length) return;
      const own = await query('SELECT DISTINCT upper(sku) AS sku FROM unit_photos WHERE upper(sku) = ANY($1::text[])',
        [blankOnes.map((u) => u.sku.toUpperCase())]);
      const have = new Set(own.rows.map((r) => r.sku));
      // RS Ops down would look like "no photos", so it must answer first.
      const res = await (ctx.fetcher || fetch)(process.env.RSOPS_FEED_URL || 'https://rs-ops.vercel.app/api/storefront', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      const items = res.ok ? (await res.json()).items : null;
      if (!Array.isArray(items)) throw new Error('RS Ops photos could not be read');
      for (const i of items) if (i.photos?.length) have.add(String(i.id).trim().toUpperCase());
      blankOnes = blankOnes.filter((u) => !have.has(u.sku.toUpperCase()));
      for (const u of blankOnes) problems.push({ key: `picture:${u.sku}`, line: `${unitName(u)}: no stock picture and no photo, shoppers see a placeholder` });
    });
  });
  return email('service_listing_blank', problems, { subject: (n) => `${plural(n, 'listing')} with no price or picture`, link: '/admin/photos' });
}

// ── 8. One serial, two machines ─────────────────────────────────────────────
const GONE = /sold|salvage|return|scrap|dispos|part(ed)? ?out/i;
const serialKey = (s) => {
  const k = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return k.length >= 6 && /\d/.test(k) && !/^(.)\1+$/.test(k) && !/^(NA|NOSERIAL|UNKNOWN)/.test(k) ? k : '';
};

async function serialTwice(ctx) {
  const now = nowOf(ctx);
  const problems = [];
  await look(problems, 'serial numbers on the tracker', now, async () => {
    const by = new Map();
    for (const r of await trackerRows(ctx)) {
      const k = serialKey(r.serial);
      if (!k || GONE.test(r.status || '') || String(r.dateSold || '').trim()) continue;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(r);
    }
    for (const [k, rows] of by) {
      if (rows.length < 2) continue;
      const skus = rows.map((r) => r.sku).sort();
      problems.push({ key: `serial:${k}:${skus.join(',')}`,
        line: `Serial ${rows[0].serial} is on ${rows.map((r) => `${r.sku} (${r.model || 'no model'}${r.row ? `, row ${r.row}` : ''})`).join(' and ')}` });
    }
  });
  return email('service_serial_twice', problems, { subject: (n) => `${plural(n, 'serial number')} on two unsold units` });
}

// ── 9. Far cheaper than its twins ───────────────────────────────────────────
const median = (list) => {
  const s = [...list].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

async function priceLow(ctx) {
  const now = nowOf(ctx);
  const problems = [];
  await look(problems, 'prices on the website', now, async () => {
    const { normModel } = await import('./stock-match');
    const by = new Map();
    for (const u of await unsoldLive(now)) {
      const k = normModel(u.model);
      if (k.length < 5 || !(u.shown > 0)) continue;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(u);
    }
    for (const units of by.values()) {
      if (units.length < 2) continue;
      for (const u of units) {
        const others = median(units.filter((x) => x !== u).map((x) => x.shown));
        if (u.shown >= others / 2) continue;
        problems.push({ key: `low:${u.sku}:${u.shown}`,
          line: `${unitName(u)}: ${money(u.shown)} against ${money(others)} for ${units.length === 2 ? 'the other one' : `the other ${units.length - 1}`}` });
      }
    }
  });
  return email('service_price_low', problems, {
    subject: (n) => `${plural(n, 'unit')} priced under half of the same model`,
    intro: 'Check the price. It may be right for its condition, or the others may be too high. Nothing has been changed.',
    link: '/admin/member-pricing'
  });
}

// ── 10. Just reached 60 days ────────────────────────────────────────────────
// Only units that crossed 60 days since a week before the job was switched on,
// so switching it on never sends the whole backlog.
async function unsold60(ctx) {
  const now = nowOf(ctx);
  const problems = [];
  await look(problems, 'how long units have been here', now, async () => {
    const { ageDays } = await import('./manager-policy');
    const from = ctx.since?.date || torontoToday(now);
    const sinceOn = Math.max(0, Math.round((Date.parse(`${torontoToday(now)}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400_000));
    const live = await unsoldLive(now);
    if (!live.length) return;
    const received = new Map((await trackerRows(ctx)).map((r) => [String(r.sku).toUpperCase(), r.dateReceived]));
    for (const u of live) {
      const date = received.get(u.sku.toUpperCase());
      const age = ageDays(date, now.getTime());
      if (age == null || age < 60 || age > 67 + sinceOn) continue;
      problems.push({ key: `age:${u.sku}:${date}`, line: `${unitName(u)}: ${age} days, listed at ${money(u.shown)}` });
    }
  });
  return email('service_unsold_60', problems, { subject: (n) => `${plural(n, 'unit')} unsold for 60 days` });
}

export const PLANS_SERVICE = {
  service_order_unbooked: orderUnbooked, service_no_proof: noProof, service_email_waiting: emailWaiting,
  service_missed_call: missedCall, service_bad_rating: badRating, service_site_down: siteDown,
  service_listing_blank: listingBlank, service_serial_twice: serialTwice, service_price_low: priceLow,
  service_unsold_60: unsold60
};
