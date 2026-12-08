// The Manager's automatic money jobs. Same shape as lib/manager-auto-rules (JOBS)
// and lib/manager-auto-plans (PLANS), merged into them by lib/manager-auto.
//
// Plans only READ. AFTER_MONEY holds the two writes that follow a message that
// went (the rep's follow-up task, the review-ask record).
//
// "Each problem once": most jobs send ONE digest whose ref is the list of the
// problem keys in it, so a problem already in a sent ref is never listed again.
// A failed office send gives the ref back, so it is retried.
// A source that cannot be read is a problem of its own, never "all fine".
import { query } from './db';
import { torontoToday, money, SERVICE_EMAIL, SALES_EMAIL, CUSTOMER_SERVICE_EMAIL, BUSINESS_ADDRESS, LEDGER_START_DEFAULT } from './constants';
import { getSetting, getSettingStrict } from './settings';
import { SALE } from './analytics';
import { consignedSkus, preTaxCostSql } from './consignment';
import { notMoneyOnlySql } from './supplier-payments';
import { adReturn, platformOf, hstDueDate, quarterBounds, addDays, daysFrom } from './finance-insights-math';
import { filterAudience } from './consent';
import { unsubToken } from './links';
import { SITE_URL } from './site';

const BY = 'manager@bargainbay.ca';
const TZ = `AT TIME ZONE 'America/Toronto'`;
const DIGEST_MAX = 25;

export const JOBS_MONEY = {
  money_bill_due: { label: 'Supplier bill due in three days', audience: 'owner', defaultOn: true, hours: [8, 12], cap: 1 },
  money_cash_short: { label: 'Cash likely to run short within two weeks', audience: 'owner', defaultOn: true, hours: [8, 12], cap: 2 },
  money_below_cost: { label: 'A sale raised below cost', audience: 'owner', defaultOn: true, hours: [8, 21], cap: 1 },
  money_double_payment: { label: 'Payments entered twice or e-transfers with no bank record', audience: 'office', defaultOn: true, hours: [9, 12], cap: 1 },
  money_quote_followup: { label: 'Quotes unanswered after two days (task to the rep)', audience: 'office', defaultOn: true, hours: [9, 17], cap: 5 },
  money_review_ask: { label: 'Ask customers for a Google review the day after delivery', audience: 'customer', defaultOn: false, hours: [10, 18], cap: 15 },
  money_supplier_missing: { label: 'Supplier invoices or stock that never reached the system', audience: 'office', defaultOn: true, hours: [9, 12], cap: 1 },
  money_ad_waste: { label: 'Ad spend that brought no leads', audience: 'owner', defaultOn: true, hours: [9, 12], cap: 1 },
  money_sales_behind: { label: 'Sales far behind target at noon', audience: 'owner', defaultOn: true, hours: [12, 14], cap: 1 },
  money_hst_due: { label: 'HST due soon, with the amount', audience: 'owner', defaultOn: true, hours: [9, 12], cap: 1 }
};

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const list = (rows) => `<ul>${rows.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>`;
const keyOf = (s) => String(s).toLowerCase().replace(/[|]+/g, ' ').slice(0, 60);
const todayOf = (ctx) => torontoToday(ctx.now || new Date());
const n = (v) => Number(v) || 0;

// Repeats once a month while a source stays unreadable.
const unread = (what, e, today) => {
  console.error(`manager-money: ${what} unreadable`, e?.message || e);
  return { key: keyOf(`unread:${what}:${today.slice(0, 7)}`), text: `I could not check ${what} (${String(e?.message || e).slice(0, 150)}). Do not read that as all fine.` };
};

async function reported(job) {
  try {
    const { rows } = await query('SELECT ref FROM manager_auto_sends WHERE job = $1', [job]);
    return new Set(rows.flatMap((r) => String(r.ref).split('|')));
  } catch (e) {
    if (/does not exist/i.test(e?.message || '')) return new Set();
    throw e; // not knowing what was already said must not repeat it
  }
}

async function digest(job, problems, { to = SERVICE_EMAIL, subject, intro = '', link = null, done = null } = {}) {
  const said = done || await reported(job);
  const fresh = problems.filter((p) => !said.has(p.key)).slice(0, DIGEST_MAX);
  if (!fresh.length) return [];
  const lines = fresh.map((p) => p.text);
  const title = typeof subject === 'function' ? subject(fresh.length) : subject;
  return [{
    ref: fresh.map((p) => p.key).join('|'), channel: 'email', to, label: title, subject: title, body: lines.join('\n'),
    html: `${intro ? `<p>${esc(intro)}</p>` : ''}${list(lines)}${link ? `<p><a href="${SITE_URL}${link}">Open it</a></p>` : ''}`
  }];
}

// ── 1. Supplier bill due in three days ──────────────────────────────────────
// Bills deliberately not being paid yet. Setting `manager_money_held_bills` replaces this list.
const HELD_DEFAULT = ['PS-INV117078'];

async function billDue(ctx) {
  const today = todayOf(ctx);
  const problems = [];
  try {
    const held = await getSetting('manager_money_held_bills', HELD_DEFAULT);
    const skip = (Array.isArray(held) ? held : HELD_DEFAULT).map((s) => String(s).trim().toLowerCase());
    const { rows } = await query(
      `WITH b AS (
         SELECT i.id, COALESCE(s.name, i.vendor, 'unnamed supplier') AS supplier, i.invoice_number, s.terms_days,
                (i.invoice_date + s.terms_days) AS due,
                (i.total - COALESCE((SELECT SUM(a.amount) FROM supplier_payment_applications a WHERE a.purchase_invoice_id = i.id), 0))::float AS owing
           FROM purchase_invoices i LEFT JOIN suppliers s ON s.id = i.supplier_id
          WHERE i.paid_at IS NULL AND NOT (lower(btrim(COALESCE(i.invoice_number,''))) = ANY($2::text[])))
       SELECT id, supplier, invoice_number, terms_days, due::text AS due, (due - $1::date)::int AS days, owing FROM b
        WHERE owing > 0.5 AND (terms_days IS NULL OR due BETWEEN $1::date AND $1::date + 3)
        ORDER BY due NULLS LAST, id`, [today, skip]);
    for (const r of rows.filter((x) => x.terms_days != null)) {
      problems.push({ key: keyOf(`bill:${r.id}`), text: `${r.supplier} ${r.invoice_number || '(no number)'}: ${money(r.owing)} due ${r.due}${r.days === 0 ? ' (today)' : ` (in ${r.days} day${r.days === 1 ? '' : 's'})`}` });
    }
    const blind = new Map();
    for (const r of rows.filter((x) => x.terms_days == null)) {
      const b = blind.get(r.supplier) || { n: 0, owing: 0 };
      b.n += 1; b.owing += r.owing; blind.set(r.supplier, b);
    }
    for (const [name, b] of blind) {
      problems.push({ key: keyOf(`noterms:${name}`), text: `${name}: ${b.n} unpaid bill${b.n === 1 ? '' : 's'} (${money(b.owing)}) and no payment terms set, so I cannot tell when they are due` });
    }
  } catch (e) { problems.push(unread('supplier bills', e, today)); }
  return digest('money_bill_due', problems, { subject: (k) => `Supplier bills: ${k} to look at`, link: '/admin/reports/suppliers' });
}

// ── 2. Cash short within two weeks ──────────────────────────────────────────
async function cashShort(ctx) {
  const today = todayOf(ctx);
  const problems = [];
  let f = null;
  try {
    const run = ctx.forecast || (await import('./elite')).cashForecast;
    f = await run({ today });
  } catch (e) { problems.push(unread('the cash forecast', e, today)); }
  if (f?.error) {
    // Too little history is not a fault: say nothing.
    if (!/not enough bank history/i.test(f.error)) problems.push(unread('the cash forecast', new Error(f.error), today));
  } else if (f && f.balanceOld) {
    problems.push(unread('the cash forecast', new Error('the bank balance is out of date'), today));
  } else if (f && n(f.basedOnWeeks) >= 4) {
    const week = (f.rows || []).slice(0, 2).find((r) => r.expected < f.floor);
    const ref = keyOf(`cash:short:${today.slice(0, 7)}`);
    if (week) {
      const bills = f.unpaidSupplierBills?.total > 0 ? ` Unpaid supplier bills of ${money(f.unpaidSupplierBills.total)} are on top of that.` : '';
      const speak = `cash is likely to drop to ${money(week.expected)} within ${week.week === 1 ? 'a week' : 'two weeks'}, from ${money(f.start)} today${f.floor ? `, under your floor of ${money(f.floor)}` : ''}`;
      const done = await reported('money_cash_short');
      if (!done.has(ref)) return [{ ref, channel: 'owner', to: 'you', severe: false, label: speak, speak, body: `Manager: ${speak}.${bills}` }];
    }
  }
  return digest('money_cash_short', problems, { subject: 'I could not check your cash', link: '/admin/financial' });
}

// ── 3. A sale raised below cost ─────────────────────────────────────────────
// Cost on the dashboards' basis (a consigned unit before tax). Trade-ins are left
// out: that credit buys us a unit.
async function belowCost(ctx) {
  const today = todayOf(ctx);
  const now = (ctx.now || new Date()).toISOString();
  const problems = [];
  try {
    const consigned = [...(await consignedSkus())];
    const COST = preTaxCostSql('oi.sku', 'COALESCE(oi.cost, p.cost)', '$2');
    const UNIT = `COALESCE(oi.kind,'unit') = 'unit' AND oi.vendor_id IS NULL`;
    const { rows } = await query(
      `SELECT o.order_number, o.name, o.sales_rep,
              (COALESCE(SUM(oi.price - ${COST}) FILTER (WHERE ${UNIT} AND COALESCE(oi.cost, p.cost) IS NOT NULL), 0)
                + COALESCE(SUM(oi.price) FILTER (WHERE oi.kind = 'discount'), 0) - COALESCE(MAX(o.discount), 0))::float AS profit,
              COUNT(*) FILTER (WHERE ${UNIT} AND COALESCE(oi.cost, p.cost) IS NULL)::int AS uncosted,
              json_agg(json_build_object('title', COALESCE(oi.title, oi.sku), 'price', oi.price, 'cost', round((${COST})::numeric, 2)))
                FILTER (WHERE ${UNIT} AND COALESCE(oi.cost, p.cost) IS NOT NULL AND oi.price < (${COST}) - 1) AS under
         FROM orders o JOIN order_items oi ON oi.order_id = o.id LEFT JOIN products p ON p.sku = oi.sku
        WHERE ${SALE('o')} AND o.created_at > $1::timestamptz - interval '14 days' AND o.created_at <= $1::timestamptz
        GROUP BY o.id, o.order_number, o.name, o.sales_rep
        ORDER BY o.order_number`, [now, consigned]);
    for (const r of rows) {
      const under = r.under || [];
      const losing = r.profit < -1 && !r.uncosted;
      if (!under.length && !losing) continue;
      const lines = under.map((l) => `${l.title} sold ${money(n(l.price))}, cost ${money(n(l.cost))}`).join('; ');
      problems.push({
        key: keyOf(`below:${r.order_number}`),
        text: `${r.order_number} ${r.name || ''}${r.sales_rep ? ` (${r.sales_rep})` : ''}: ${lines || 'the discounts take the whole sale under cost'}. Profit on the goods: ${money(r.profit)}${r.uncosted ? ' (some units have no cost recorded)' : ''}`
      });
    }
  } catch (e) { problems.push(unread('sales against cost', e, today)); }
  return digest('money_below_cost', problems, { subject: (k) => `Sold below cost: ${k}`, link: '/admin/invoices' });
}

// ── 4. Entered twice, or no bank record ─────────────────────────────────────
async function doublePayment(ctx) {
  const today = todayOf(ctx);
  const now = (ctx.now || new Date()).toISOString();
  const problems = [];
  try {
    // Two entries each tied to its own bank email are two real e-transfers.
    const linked = new Set((await query(`SELECT note FROM manager_payments WHERE note ~ '^payment:[0-9]+$'`).catch(() => ({ rows: [] })))
      .rows.map((r) => Number(r.note.slice(8))));
    const { rows } = await query(
      `SELECT a.id AS a_id, b.id AS b_id, a.note AS a_note, b.note AS b_note, i.number, i.name, a.amount::float AS amount, a.method,
              (a.paid_at ${TZ})::date::text AS first, (b.paid_at ${TZ})::date::text AS second
         FROM invoice_payments a
         JOIN invoice_payments b ON b.invoice_id = a.invoice_id AND b.id > a.id AND b.amount = a.amount AND b.method = a.method
         JOIN invoices i ON i.id = a.invoice_id
        WHERE a.amount > 0 AND lower(a.method) <> 'store credit' AND i.status <> 'void'
          AND b.paid_at > $1::timestamptz - interval '14 days'
          AND abs(extract(epoch FROM (b.paid_at - a.paid_at))) <= 3 * 86400
          AND ((a.paid_at ${TZ})::date = (b.paid_at ${TZ})::date
               OR (SELECT SUM(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id) > i.total + 0.01)
        ORDER BY b.id`, [now]);
    const backed = (id, note) => linked.has(id) || /by the Manager/i.test(note || '');
    for (const r of rows) {
      if (backed(r.a_id, r.a_note) && backed(r.b_id, r.b_note)) continue;
      problems.push({ key: keyOf(`twice:${r.a_id}:${r.b_id}`), text: `${r.number} ${r.name || ''}: ${money(r.amount)} by ${r.method} entered twice (${r.first} and ${r.second}). Check it is two real payments` });
    }
  } catch (e) { problems.push(unread('payments entered twice', e, today)); }
  try {
    const run = ctx.unbacked || (await import('./manager-payments')).unbackedEtransfers;
    const r = await run();
    if (!r.ok) problems.push(unread('e-transfers against the bank emails', new Error(r.reason), today));
    // Today's entries wait a day: the bank's email can arrive after the entry.
    else for (const e of r.entries.filter((x) => x.date && x.date < today)) {
      problems.push({ key: keyOf(`nobank:${e.invoice}:${e.amount}:${e.date}`), text: `${e.invoice} ${e.customer || ''}: ${money(e.amount)} e-transfer entered ${e.date} with no bank email behind it` });
    }
  } catch (e) { problems.push(unread('e-transfers against the bank emails', e, today)); }
  return digest('money_double_payment', problems, { subject: (k) => `Payments to check: ${k}`, link: '/admin/invoices' });
}

// ── 5. Quotes unanswered after two days: the rep gets a task. Nothing to the customer. ──
async function repFor(q) {
  try {
    const { rows } = await query(`SELECT owner_email FROM leads WHERE lower(email) = lower($1) AND owner_email IS NOT NULL ORDER BY created_at DESC LIMIT 1`, [q.email]);
    if (rows[0]?.owner_email) return rows[0].owner_email.toLowerCase();
    if (q.sales_rep) {
      const { matches } = await (await import('./staff-texts')).findStaff(q.sales_rep);
      if (matches.length === 1 && matches[0].email) return matches[0].email;
    }
    return (await (await import('./lead-chaser')).getChaser()).rep || null;
  } catch (e) { console.error('manager-money: quote rep unreadable', e?.message || e); return null; }
}

async function quoteFollowup(ctx) {
  const today = todayOf(ctx);
  let rows;
  try {
    ({ rows } = await query(
      `SELECT q.number, q.name, q.email, q.total::float AS total, to_jsonb(q)->>'sales_rep' AS sales_rep,
              ($1::date - (q.created_at ${TZ})::date)::int AS days
         FROM quotes q
        WHERE q.status = 'open' AND (q.expires_at IS NULL OR q.expires_at >= $1::date)
          AND (q.created_at ${TZ})::date BETWEEN $1::date - 10 AND $1::date - 2
          AND NOT EXISTS (SELECT 1 FROM orders o WHERE lower(o.email) = lower(q.email) AND o.created_at >= q.created_at AND ${SALE('o')})
          AND NOT EXISTS (SELECT 1 FROM customers c JOIN customer_activity a ON a.customer_id = c.id
                           WHERE lower(c.email) = lower(q.email) AND a.kind <> 'system' AND a.at > q.created_at)
          AND NOT EXISTS (SELECT 1 FROM customer_tasks t WHERE t.done_at IS NULL AND (t.title || ' ') LIKE '%' || q.number || ' %')
        ORDER BY q.total DESC NULLS LAST`, [today]));
  } catch (e) {
    return digest('money_quote_followup', [unread('quotes', e, today)], { subject: 'I could not check quotes', link: '/admin/quotes' });
  }
  const done = await reported('money_quote_followup');
  const byRep = new Map();
  for (const q of rows) {
    const key = keyOf(`quote:${q.number}`);
    if (done.has(key)) continue;
    const rep = await repFor(q);
    const mine = byRep.get(rep) || [];
    if (mine.length < DIGEST_MAX) mine.push({ ...q, key });
    byRep.set(rep, mine);
  }
  const out = [];
  for (const [rep, quotes] of byRep) {
    const [item] = await digest('money_quote_followup',
      quotes.map((q) => ({ key: q.key, text: `${q.number} ${q.name || q.email}: ${money(q.total)}, ${q.days} days, no answer` })),
      { done, to: rep || SALES_EMAIL, subject: (k) => `Follow up ${k} quote${k === 1 ? '' : 's'}`, intro: 'These have had no answer. A follow-up is on your list. Nothing has been sent to the customer.', link: '/admin/quotes' });
    if (item) out.push({ ...item, tasks: quotes.map((q) => ({ number: q.number, email: q.email, name: q.name, total: q.total, owner: rep })) });
  }
  return out;
}

async function addQuoteTasks(item) {
  if (!item.tasks?.length) return;
  const { upsertCustomer } = await import('./customers');
  const { addTask } = await import('./crm');
  for (const t of item.tasks) {
    try {
      const customerId = await upsertCustomer({ email: t.email, name: t.name });
      if (!customerId) continue;
      const title = `Follow up quote ${t.number}`;
      const { rows } = await query('SELECT 1 FROM customer_tasks WHERE done_at IS NULL AND title = $1', [title]);
      if (rows.length) continue;
      await addTask({ customerId, title, note: `${money(t.total)}, no answer after two days`, dueOn: torontoToday(), ownerEmail: t.owner || null, createdBy: BY });
    } catch (e) { console.error(`manager-money: task for ${t.number} failed`, e?.message || e); }
  }
}

// ── 6. Google review, the day after a completed delivery (CUSTOMER, off by default) ──
// Everyone whose delivery was completed is asked the same way: Google forbids
// asking only the happy ones. Same consent gate as lib/review-reminders, and the
// two share its table so nobody is asked by both.
const realEmail = (e) => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(String(e || '')) && !/@drivers\.|noemail|no-email|@example\./i.test(e);

function reviewMessage({ name, email, orderNumber, url }) {
  const first = String(name || '').trim().split(/\s+/)[0] || 'there';
  const unsub = `${SITE_URL}/unsubscribe?i=${encodeURIComponent(email)}&t=${unsubToken(email)}`;
  return {
    subject: 'How did your delivery go?',
    body: `Hi ${first}, your order ${orderNumber} was delivered. Would you leave us a Google review? ${url}`,
    html: `<p>Hi ${esc(first)},</p><p>Your order <b>${esc(orderNumber)}</b> was delivered. Would you tell other shoppers how it went? A Google review takes about a minute.</p><p><a href="${esc(url)}">Write a Google review</a></p><p>If something isn't right, email <a href="mailto:${esc(CUSTOMER_SERVICE_EMAIL)}">${esc(CUSTOMER_SERVICE_EMAIL)}</a> and we'll look into it.</p><hr/><p style="font-size:12px;color:#888">Bargain Bay, ${esc(BUSINESS_ADDRESS)}. You're getting this because you bought from us. <a href="${esc(unsub)}">Unsubscribe</a>.</p>`,
    headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
  };
}

async function reviewAsk(ctx) {
  const today = todayOf(ctx);
  const url = String((await getSettingStrict('google_review_url', '')) || '').trim();
  if (!/^https:\/\//i.test(url)) {
    return [{ ref: 'no-review-link', channel: 'email', to: SERVICE_EMAIL, label: 'No Google review link is saved',
      subject: 'Review requests cannot go: no Google review link', body: 'Review requests are switched on but no Google review link is saved, so none are being sent.',
      html: `<p>Review requests are switched on but no Google review link is saved, so none are being sent. Add it on Dispatch.</p><p><a href="${SITE_URL}/admin/dispatch">Open Dispatch</a></p>` }];
  }
  await query(`CREATE TABLE IF NOT EXISTS review_reminders (order_id int PRIMARY KEY, email text NOT NULL, status text NOT NULL DEFAULT 'claimed', claimed_at timestamptz NOT NULL DEFAULT now())`);
  const { rows } = await query(
    `SELECT DISTINCT ON (lower(o.email)) o.id, o.order_number, o.name, lower(o.email) AS email
       FROM jobs j JOIN orders o ON o.id = j.order_id
      WHERE j.type = 'delivery' AND j.status = 'done' AND o.status = 'delivered' AND j.review_asked_at IS NULL
        AND (j.completed_at ${TZ})::date BETWEEN $1::date - 3 AND $1::date - 1
        AND ($2::timestamptz IS NULL OR j.completed_at >= $2::timestamptz)
        AND NOT EXISTS (SELECT 1 FROM review_reminders r WHERE r.order_id = o.id
             OR (r.email = lower(o.email) AND r.claimed_at > now() - interval '90 days'))
      ORDER BY lower(o.email), j.completed_at DESC`, [today, ctx.since?.at || null]);
  const real = rows.filter((r) => realEmail(r.email));
  if (!real.length) return [];
  const gate = await filterAudience(real, 'email');
  if (gate.failed) throw new Error('the consent list could not be read');
  return gate.allowed.map((r) => ({ ref: r.email, channel: 'email', to: r.email, label: `${r.order_number} ${r.name || ''}`, orderId: r.id,
    ...reviewMessage({ name: r.name, email: r.email, orderNumber: r.order_number, url }) }));
}

async function recordReviewAsk(item) {
  if (!item.orderId) return;
  await query(`INSERT INTO review_reminders (order_id, email, status) VALUES ($1,$2,'sent') ON CONFLICT DO NOTHING`, [item.orderId, item.to]);
}

// ── 12. Supplier invoices or stock that never reached the system ────────────
// Tracker rows still waiting for an invoice, and typed sales, are NOT repeated
// here: the daily inventory-gaps email already carries them.
async function supplierMissing(ctx) {
  const today = todayOf(ctx);
  const now = (ctx.now || new Date()).toISOString();
  const problems = [];
  try {
    const { rows } = await query(
      `SELECT id, vendor, invoice, subject, (created_at ${TZ})::date::text AS day FROM intake_queue
        WHERE status = 'pending' AND created_at < $1::timestamptz - interval '2 days' ORDER BY id`, [now]);
    for (const r of rows) problems.push({ key: keyOf(`intake:${r.id}`), text: `${r.vendor || 'A supplier'} invoice ${r.invoice || ''} (${String(r.subject || 'uploaded').slice(0, 80)}) has waited since ${r.day} and is not in the system` });
  } catch (e) { problems.push(unread('the supplier invoice queue', e, today)); }
  try {
    const { rows } = await query(
      `SELECT p.id, p.vendor, p.order_number, SUM(r.qty)::int AS units, (MIN(r.received_at) ${TZ})::date::text AS day
         FROM purchase_orders p JOIN purchase_order_receipts r ON r.po_id = p.id
        WHERE p.cancelled_at IS NULL AND NOT EXISTS (SELECT 1 FROM purchase_invoices i WHERE i.po_id = p.id
                 OR (p.order_number <> '' AND lower(i.invoice_number) = lower(p.order_number)))
        GROUP BY p.id, p.vendor, p.order_number HAVING MIN(r.received_at) < $1::timestamptz - interval '7 days'
        ORDER BY p.id`, [now]);
    for (const r of rows) problems.push({ key: keyOf(`po:${r.id}`), text: `${r.vendor} order ${r.order_number || r.id}: ${r.units} unit${r.units === 1 ? '' : 's'} received ${r.day} and no supplier invoice recorded` });
  } catch (e) { problems.push(unread('received orders with no invoice', e, today)); }
  return digest('money_supplier_missing', problems, { subject: (k) => `Not in the system: ${k} supplier item${k === 1 ? '' : 's'}`, link: '/admin/inventory-gaps' });
}

// ── 14. Ad spend that brought no leads ──────────────────────────────────────
const leadPlatform = (source, utm) => {
  const s = `${source || ''} ${utm || ''}`.toLowerCase();
  if (/google/.test(s)) return 'google';
  if (/kijiji/.test(s)) return 'kijiji';
  if (/meta|facebook|instagram|marketplace|\bfb\b|\big\b|social/.test(s)) return 'meta';
  return null;
};

async function adWaste(ctx) {
  const today = todayOf(ctx);
  const from = addDays(today, -7), to = addDays(today, -1);
  const problems = [];
  try {
    const floor = n(await getSetting('manager_money_ad_floor', 100)) || 100;
    const bank = (await query(
      `SELECT category, COALESCE(vendor,'') AS vendor, SUM(amount)::float AS v FROM expenses
        WHERE incurred_on BETWEEN $1::date AND $2::date AND category ILIKE 'advertis%' GROUP BY 1, 2`, [from, to])).rows
      .map((r) => ({ platform: platformOf(`${r.category} ${r.vendor}`), amount: r.v }));
    const typed = (await query(`SELECT channel, SUM(amount)::float AS v FROM ad_spend WHERE spent_on BETWEEN $1::date AND $2::date GROUP BY 1`, [from, to])).rows
      .map((r) => ({ platform: platformOf(r.channel), amount: r.v }));
    const spent = adReturn({ bank, typed }).rows.filter((r) => r.key !== 'other' && r.spend >= floor);
    if (spent.length) {
      const { rows: [any] } = await query(`SELECT count(*)::int AS n FROM leads WHERE source IS DISTINCT FROM 'imported' AND (created_at ${TZ})::date BETWEEN $1::date - 60 AND $1::date`, [today]);
      if (!any.n) throw new Error('no leads at all have been recorded in 60 days, so I cannot judge the ads');
      const got = new Set();
      const { rows: leads } = await query(`SELECT source, utm_source FROM leads WHERE source IS DISTINCT FROM 'imported' AND (created_at ${TZ})::date BETWEEN $1::date AND $2::date`, [from, today]);
      for (const l of leads) got.add(leadPlatform(l.source, l.utm_source));
      const { rows: sales } = await query(`SELECT o.lead_source, o.source FROM orders o WHERE ${SALE('o')} AND (o.created_at ${TZ})::date BETWEEN $1::date AND $2::date`, [from, today]);
      for (const s of sales) { got.add(leadPlatform(s.lead_source, null)); got.add(leadPlatform(s.source, null)); }
      for (const r of spent.filter((x) => !got.has(x.key))) {
        problems.push({ key: keyOf(`ads:${r.key}:${today.slice(0, 7)}`), text: `${r.label}: ${money(r.spend)} spent ${from} to ${to}, and no lead or sale is recorded from it` });
      }
    }
  } catch (e) { problems.push(unread('ad spend against leads', e, today)); }
  return digest('money_ad_waste', problems, { subject: 'Ad spend with nothing to show', link: '/admin/marketing' });
}

// ── 15. Far behind the monthly target at noon ───────────────────────────────
// Far behind = under 60% of where the month's pace says they should be by
// yesterday. Not judged in the first week.
async function salesBehind(ctx) {
  const today = todayOf(ctx);
  const problems = [];
  try {
    const run = ctx.scorecard || (await import('./analytics')).repScorecard;
    const q = (await run('month'))?.quota;
    if (!q?.ready) throw new Error('the sales targets could not be read');
    if (q.day >= 8) {
      for (const r of q.rows) {
        const target = n(r.quota?.revenue);
        const due = (target * (q.day - 1)) / q.daysInMonth;
        if (!(target > 0) || !(r.actual.revenue < due * 0.6)) continue;
        problems.push({ key: keyOf(`quota:${r.key}:${q.monthStart}`), text: `${r.name}: ${money(r.actual.revenue)} of ${money(target)} this month, where about ${money(Math.round(due))} would be on pace` });
      }
    }
  } catch (e) { problems.push(unread('sales against target', e, today)); }
  return digest('money_sales_behind', problems, { subject: (k) => `Far behind target: ${k}`, link: '/admin/dashboard' });
}

// ── 16. HST due soon ────────────────────────────────────────────────────────
// The dashboard's own figure. It only covers the current year, so the October to
// December return (due in January) is added up here on the same definition.
export async function hstForQuarter(year, quarter) {
  const { from, to } = quarterBounds(year, quarter);
  const day = `(o.created_at ${TZ})::date BETWEEN $1::date AND $2::date`;
  const charged = n((await query(`SELECT COALESCE(SUM(COALESCE(o.hst,0) - COALESCE(o.vendor_hst,0)),0) AS v FROM orders o WHERE ${SALE('o')} AND ${day}`, [from, to])).rows[0].v);
  const fees = n((await query(`SELECT COALESCE(-SUM(amount_cents),0) / 100.0 AS v FROM vendor_ledger WHERE kind = 'hst_on_fees' AND (at ${TZ})::date BETWEEN $1::date AND $2::date`, [from, to])
    .catch(() => ({ rows: [{ v: 0 }] }))).rows[0].v);
  const credits = n((await query(
    `SELECT COALESCE(SUM(tax),0) AS v FROM (
       SELECT invoice_date AS d, tax FROM purchase_invoices
       UNION ALL SELECT incurred_on, tax FROM expenses WHERE tax IS NOT NULL AND ${notMoneyOnlySql('expenses')}
       UNION ALL SELECT spent_on, tax FROM ad_spend WHERE tax IS NOT NULL) c WHERE d BETWEEN $1::date AND $2::date`, [from, to])).rows[0].v);
  return Math.round((charged + fees - credits) * 100) / 100;
}

async function hstDue(ctx) {
  const today = todayOf(ctx);
  const problems = [];
  const y = Number(today.slice(0, 4)), current = Math.ceil(Number(today.slice(5, 7)) / 3);
  const [year, quarter] = current === 1 ? [y - 1, 4] : [y, current - 1];
  const due = hstDueDate(year, quarter);
  const days = daysFrom(today, due);
  if (days >= 0 && days <= 21) {
    try {
      const { from, to } = quarterBounds(year, quarter);
      // The dashboard treats an unreadable credit table as "no credits"; that would overstate it, so check first.
      await query('SELECT 1 FROM purchase_invoices, expenses, ad_spend LIMIT 0');
      const dash = await (ctx.hst || (await import('./analytics')).hstRemittance)('month');
      const row = dash?.year === year ? dash.quarters.find((x) => x.quarter === `Q${quarter}`) : null;
      const net = row ? row.net : await hstForQuarter(year, quarter);
      const paid = n((await query(
        `SELECT COALESCE(SUM(amount + COALESCE(tax,0)),0) AS v FROM expenses
          WHERE category ~* '^\\s*hst remittance' AND incurred_on > $1::date AND incurred_on <= $2::date`, [to, today])).rows[0].v);
      if (net > 0 && paid < net - 1) {
        const unseen = n((await query(
          `SELECT count(*)::int AS v FROM expenses WHERE tax IS NULL AND incurred_on BETWEEN $1::date AND $2::date AND ${notMoneyOnlySql('expenses')}`, [from, to])).rows[0].v);
        const start = String((await getSetting('ledger_start', LEDGER_START_DEFAULT)) || LEDGER_START_DEFAULT);
        const notes = [
          paid > 0 ? `${money(paid)} is recorded as already paid` : '',
          unseen ? `${unseen} expense${unseen === 1 ? ' has' : 's have'} no HST answered, so the real figure may be lower` : '',
          start > from ? `the books here only start ${start}, so this is not the whole quarter` : ''
        ].filter(Boolean);
        problems.push({ key: keyOf(`hst:${year}q${quarter}`), text: `HST for ${from} to ${to}: ${money(net)} due ${due} (${days === 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`})${notes.length ? `. Note: ${notes.join('; ')}` : ''}` });
      }
    } catch (e) { problems.push(unread('the HST owing', e, today)); }
  }
  return digest('money_hst_due', problems, { subject: `HST due ${due}`, link: '/admin/dashboard' });
}

export const PLANS_MONEY = {
  money_bill_due: billDue, money_cash_short: cashShort, money_below_cost: belowCost, money_double_payment: doublePayment,
  money_quote_followup: quoteFollowup, money_review_ask: reviewAsk, money_supplier_missing: supplierMissing,
  money_ad_waste: adWaste, money_sales_behind: salesBehind, money_hst_due: hstDue
};

export const AFTER_MONEY = { money_quote_followup: addQuoteTasks, money_review_ask: recordReviewAsk };
