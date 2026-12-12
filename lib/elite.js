// The Manager's ten habits (owner, 2026-12-05: "think about the billion dollar companies and
// what their managers would do"): weekly scorecard, 13-week cash, unit flow, aging stock,
// five-minute leads, why it failed, customer pulse, one-on-ones, decision log, one test a week.
//
// It reads, records and proposes. It changes no price and moves no money. The only people it
// can text: staff about a waiting lead (behind the "text each person" switch), the owner, and
// a customer after their delivery (its own switch, OFF until he turns it on).
// A source that cannot be read is named, never shown as zero.
import { query, hasDb } from './db';
import { getSetting, setSetting } from './settings';
import { torontoToday, phoneKey } from './constants';
import { SALE, preTaxProfitByRep } from './exec-sql';
import { addDays } from './exec-rules';
import { SCORE_METRICS, metricOf, scoreLine, cashProjection, dropOwnTransfers, ladderPrice, ratingFrom, BAD_SCORE, LEAD_MINUTES, LEAD_ESCALATE_MINUTES } from './elite-rules';

const n = (v) => Number(v) || 0;
const TZ = `AT TIME ZONE 'America/Toronto'`;
const clean = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const hourOf = (d) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(d));
const attempt = async (blind, label, fn, fallback = null) => {
  try { return await fn(); } catch (e) { console.error(`elite read failed: ${label}`, e?.message || e); blind?.push(label); return fallback; }
};

// Not memoised, for the reason lib/manager-actions gives. Mirrors migration 0095.
export async function ensureEliteSchema() {
  if (!hasDb()) return;
  await query(`
    CREATE TABLE IF NOT EXISTS manager_decisions (
      id serial PRIMARY KEY, decision text NOT NULL, expect text, check_on date NOT NULL,
      status text NOT NULL DEFAULT 'open', outcome text, created_by text,
      created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz);
    CREATE TABLE IF NOT EXISTS manager_experiments (
      id serial PRIMARY KEY, title text NOT NULL, metric text NOT NULL, baseline numeric(12,2),
      starts_on date NOT NULL, ends_on date NOT NULL, status text NOT NULL DEFAULT 'running',
      result numeric(12,2), note text, created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz);
    CREATE UNIQUE INDEX IF NOT EXISTS uq_manager_experiment_running ON manager_experiments (status) WHERE status = 'running';
    CREATE TABLE IF NOT EXISTS manager_postmortems (
      kind text NOT NULL, ref int NOT NULL, cause text NOT NULL, fix text, created_by text,
      created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (kind, ref));
    CREATE TABLE IF NOT EXISTS customer_pulse (
      id serial PRIMARY KEY, job_id int NOT NULL UNIQUE, phone text NOT NULL, name text,
      sent_at timestamptz NOT NULL DEFAULT now(), score int, comment text, replied_at timestamptz);
    CREATE INDEX IF NOT EXISTS idx_customer_pulse_phone ON customer_pulse (phone, sent_at DESC);
    CREATE TABLE IF NOT EXISTS manager_lead_pings (
      lead_id int NOT NULL, level int NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (lead_id, level));
  `);
}

export async function eliteConfig() {
  const c = (await getSetting('manager_elite', null)) || {};
  return { leadSpeed: c.leadSpeed !== false, pulse: c.pulse === true, cashFloor: Number.isFinite(Number(c.cashFloor)) ? Number(c.cashFloor) : 0, scorecard: c.scorecard || {} };
}
export async function saveEliteConfig(patch = {}) {
  const cur = await eliteConfig();
  if (patch.leadSpeed !== undefined) cur.leadSpeed = patch.leadSpeed === true;
  if (patch.pulse !== undefined) cur.pulse = patch.pulse === true;
  if (patch.cashFloor !== undefined && Number.isFinite(Number(patch.cashFloor))) cur.cashFloor = Number(patch.cashFloor);
  await setSetting('manager_elite', cur);
  return cur;
}

// ── 1. Scorecard ─────────────────────────────────────────────────────────────
export async function setScore({ metric, target, owner } = {}) {
  const m = metricOf(metric);
  if (!m) return { error: `I do not score "${metric}". The measures are: ${SCORE_METRICS.map((x) => x.key).join(', ')}.` };
  const cfg = await eliteConfig();
  const row = { ...(cfg.scorecard[m.key] || {}) };
  if (target !== undefined) row.target = target === null || target === '' ? null : Number(target);
  if (row.target != null && !Number.isFinite(row.target)) return { error: 'The target has to be a number.' };
  if (owner !== undefined) row.owner = clean(owner, 60) || null;
  cfg.scorecard[m.key] = row;
  await setSetting('manager_elite', cfg);
  return { ok: true, metric: m.label, target: row.target ?? null, owner: row.owner || null };
}

async function measureRange(from, to, blind) {
  const between = (col) => `(${col} ${TZ})::date BETWEEN $1::date AND $2::date`;
  const one = async (sql) => (await query(sql, [from, to])).rows[0];
  const sales = await attempt(blind, 'sales', () => one(
    `SELECT COALESCE(sum(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)),0)::float AS v, count(*)::int AS n FROM orders o WHERE ${SALE('o')} AND ${between('o.created_at')}`));
  const stops = await attempt(blind, 'delivery stops', () => one(
    `SELECT count(*) FILTER (WHERE status = 'done')::int AS done, count(*) FILTER (WHERE status = 'failed')::int AS failed
       FROM jobs WHERE type <> 'return_to_base' AND job_date BETWEEN $1::date AND $2::date`));
  const leads = await attempt(blind, 'leads', () => one(`SELECT count(*)::int AS v FROM leads WHERE source IS DISTINCT FROM 'imported' AND ${between('created_at')}`));
  const quotes = await attempt(blind, 'quotes', () => one(`SELECT count(*)::int AS v FROM quotes WHERE ${between('created_at')}`));
  const profit = await attempt(blind, 'profit', async () => (await preTaxProfitByRep(from, to)).reduce((a, r) => a + n(r.profit), 0));
  return { sales: sales?.v ?? null, orders: sales?.n ?? null, profit, stops: stops?.done ?? null, failed: stops?.failed ?? null, leads: leads?.v ?? null, quotes: quotes?.v ?? null };
}

// The last seven full days against the weekly average of the 28 before.
export async function scorecard({ today = torontoToday() } = {}) {
  const blind = [];
  const cfg = await eliteConfig();
  const to = addDays(today, -1); const from = addDays(today, -7);
  const week = await measureRange(from, to, blind);
  const base = await measureRange(addDays(today, -35), addDays(today, -8), blind);
  week.overdue = await attempt(blind, 'overdue money', async () => (await query(
    `SELECT COALESCE(sum(i.total - COALESCE((SELECT sum(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0)),0)::float AS v
       FROM invoices i WHERE i.status IN ('open','partial') AND i.due_date < $1::date`, [today])).rows[0].v);
  week.listed = await attempt(blind, 'stock', async () => (await query('SELECT count(*)::int AS v FROM products WHERE active')).rows[0].v);
  const lines = SCORE_METRICS.map((m) => scoreLine(m, {
    value: week[m.key] == null ? null : Math.round(week[m.key]),
    usual: m.now || base[m.key] == null ? null : Math.round((base[m.key] / 4) * 10) / 10,
    target: cfg.scorecard[m.key]?.target ?? null, owner: cfg.scorecard[m.key]?.owner || null
  }));
  return { from, to, lines, red: lines.filter((l) => l.colour === 'red').map((l) => l.label), notRead: [...new Set(blind)],
    unowned: lines.filter((l) => !l.owner).length, noTarget: lines.filter((l) => l.target == null).length };
}

// ── 2. Cash, 13 weeks ────────────────────────────────────────────────────────
export async function cashForecast({ today = torontoToday(), lookback = 56 } = {}) {
  const blind = [];
  const cfg = await eliteConfig();
  const roll = await attempt(blind, 'the bank balance', async () => (await import('./bankroll')).bankrollSummary(today));
  if (!roll || !roll.bankKnown) return { error: 'I do not have a bank balance, so I will not forecast cash. Open the Financial page and pull the bank, or type the balance there.' };
  const rows = await attempt(blind, 'bank lines', async () => (await query(
    `SELECT activity_date::text AS date, amount::float AS amount, category, account_label AS account FROM bank_activity
      WHERE pending = false AND activity_date BETWEEN $1::date AND $2::date`, [addDays(today, -lookback), addDays(today, -1)])).rows);
  // Money out that IS a cost lives in the expenses ledger, not in bank_activity. Leaving it out
  // forecasts a business that spends almost nothing.
  const costs = await attempt(blind, 'bank costs', async () => (await query(
    `SELECT incurred_on::text AS date, -(amount + COALESCE(tax,0))::float AS amount, category, account_label AS account FROM expenses
      WHERE source = 'plaid' AND incurred_on BETWEEN $1::date AND $2::date`, [addDays(today, -lookback), addDays(today, -1)])).rows);
  if (!rows || !costs) return { error: 'I could not read the bank lines, so I will not forecast cash.' };
  const own = dropOwnTransfers([...rows, ...costs].filter((r) => !/visa|mastercard|credit card/i.test(r.account || '')));
  if (own.length < 20) return { error: 'There is not enough bank history to forecast from.' };
  const first = own.reduce((m, r) => (r.date < m ? r.date : m), today);
  const weeks = Math.max(1, (Date.parse(today) - Date.parse(first)) / 86400_000 / 7);
  const weeklyIn = own.filter((r) => r.amount > 0).reduce((a, r) => a + r.amount, 0) / weeks;
  const weeklyOut = -own.filter((r) => r.amount < 0).reduce((a, r) => a + r.amount, 0) / weeks;
  const bills = await attempt(blind, 'supplier bills', async () => (await query('SELECT count(*)::int AS n, COALESCE(sum(total),0)::float AS total FROM purchase_invoices WHERE paid_at IS NULL')).rows[0]);
  const owed = await attempt(blind, 'money owed to us', async () => (await query(
    `SELECT COALESCE(sum(i.total - COALESCE((SELECT sum(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0)),0)::float AS v FROM invoices i WHERE i.status IN ('open','partial')`)).rows[0].v);
  return { ...cashProjection({ start: roll.total, weeklyIn, weeklyOut, floor: cfg.cashFloor }), balanceAsOf: roll.bankInfo?.at || null, balanceOld: !!roll.bankInfo?.stale,
    basedOnWeeks: Math.round(weeks), unpaidSupplierBills: bills, owedToUs: owed, notRead: blind,
    how: 'The recent weekly average of money in and out of the bank, carried forward. The slow case takes 20% off money in. Unpaid bills and money owed to us are shown, not added.' };
}

// ── 3. Unit flow ─────────────────────────────────────────────────────────────
export async function unitFlow({ today = torontoToday() } = {}) {
  const blind = [];
  const snap = await attempt(blind, 'the last business review', async () => (await import('./exec')).latestReview());
  const floor = snap?.flow || null;
  if (!floor) blind.push('the refurb floor');
  const sale = await attempt(blind, 'stock on sale', async () => (await query('SELECT count(*)::int AS n FROM products WHERE active')).rows[0].n);
  const sold = await attempt(blind, 'sales', async () => (await query(
    `SELECT count(*)::int AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE ${SALE('o')} AND oi.sku IS NOT NULL AND (o.created_at ${TZ})::date > $1::date - 7`, [today])).rows[0].n);
  const waiting = await attempt(blind, 'orders waiting', async () => (await query(
    `SELECT count(*)::int AS n, COALESCE(max($1::date - (created_at ${TZ})::date),0)::int AS oldest FROM orders
      WHERE status IN ('confirmed','ready','out_for_delivery') AND delivery_method = 'delivery' AND created_at > now() - interval '90 days'`, [today])).rows[0]);
  return {
    asOfReview: snap?.at || null, floorStages: floor ? floor.stages.map(({ sample, ...s }) => s) : null,
    bottleneck: floor?.constraint ? { stage: floor.constraint.label, units: floor.constraint.count, daysToClear: floor.constraint.daysToClear, oldestDays: floor.constraint.oldestDays } : null,
    finishedNotOnWebsite: floor?.readyNotOnSite?.length ?? null,
    onSale: sale, soldLast7Days: sold, weeksOfStock: sale != null && sold ? Math.round((sale / sold) * 10) / 10 : null,
    waitingForDelivery: waiting, notRead: blind
  };
}

// ── 4. Aging stock ───────────────────────────────────────────────────────────
export async function agingPlan({ limit = 12, now = Date.now(), trackerRows = null } = {}) {
  let tracker = trackerRows;
  if (!tracker) {
    const { sheetsConfigured, readTrackerRows } = await import('./sheets');
    if (!sheetsConfigured()) return { error: 'I cannot read the tracker, so I do not know how long anything has been here.' };
    tracker = await readTrackerRows();
  }
  const { ageDays } = await import('./manager-policy');
  const age = new Map(tracker.map((t) => [String(t.sku).toUpperCase(), ageDays(t.dateReceived, now)]));
  const { rows } = await query(
    `SELECT p.sku, p.title, p.price::float AS price, p.cost::float AS cost, c.price::float AS marked
       FROM products p LEFT JOIN clearance c ON upper(c.sku) = upper(p.sku) AND c.active WHERE p.active`);
  const list = [];
  for (const p of rows) {
    const a = age.get(String(p.sku).toUpperCase());
    if (a == null) continue;
    const step = ladderPrice({ price: p.marked ?? p.price, trackerPrice: p.price, cost: p.cost, age: a });
    if (step) list.push({ sku: p.sku, title: p.title, ageDays: a, now: p.marked ?? p.price, suggest: step.to, cost: p.cost });
  }
  list.sort((a, b) => b.cost - a.cost);
  return { units: list.length, moneyTied: Math.round(list.reduce((t, u) => t + u.cost, 0)), ladder: '45 days 5%, 60 days 10%, 90 days 20%, 120 days 30% off the tracker price, never under cost plus 10%',
    worst: list.slice(0, limit), note: 'Proposals only. A price changes only through set_list_price, after his yes.' };
}

// ── 5. Five-minute leads ─────────────────────────────────────────────────────
export async function waitingLeads({ now = new Date(), hours = 24 } = {}) {
  const { rows } = await query(
    `SELECT id, side, contact_name, company, owner_email, created_at, floor(extract(epoch FROM ($1::timestamptz - created_at)) / 60)::int AS minutes
       FROM leads WHERE first_touch_at IS NULL AND stage = 'new'
        AND created_at <= $1::timestamptz - make_interval(mins => $2::int) AND created_at > $1::timestamptz - make_interval(hours => $3::int)
      ORDER BY created_at`, [now.toISOString(), LEAD_MINUTES, hours]);
  return rows;
}

export async function leadSpeedPass({ now = new Date(), sendStaff = null, sendOwner = null, force = false } = {}) {
  if (!hasDb()) return { skipped: 'no database' };
  const cfg = await eliteConfig();
  if (!cfg.leadSpeed) return { skipped: 'switched off' };
  // The call queue (lib/flow-leads) chases leads once it has reps, so nobody is texted twice.
  const queue = await import('./flow-leads');
  const { isOn } = await import('./flow-switches');
  if ((await isOn(queue.SWITCHES[0])) && (await queue.getConfig()).reps.length) return { skipped: 'the call queue runs it' };
  const { getExecConfig } = await import('./exec');
  if (!(await getExecConfig()).textStaff) return { skipped: 'texting staff is switched off' };
  const { isProduction } = await import('./environment');
  if (!force && !isProduction()) return { skipped: 'not production' };
  const hour = hourOf(now);
  if (hour < 9 || hour >= 20) return { skipped: 'outside texting hours' };
  await ensureEliteSchema();
  // Only leads from the last few hours: an old backlog is the daily chaser's job.
  const leads = await waitingLeads({ now, hours: 4 });
  const out = { waiting: leads.length, rep: 0, owner: 0 };
  if (!leads.length) return out;
  const { staffByEmail, sendStaffText } = await import('./staff-texts');
  const { getChaser } = await import('./lead-chaser');
  const fallback = (await getChaser()).rep;
  const claim = async (id, level) => (await query('INSERT INTO manager_lead_pings (lead_id, level) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING lead_id', [id, level])).rows.length > 0;
  const fresh = {}; const late = [];
  for (const l of leads) {
    const email = l.owner_email || fallback;
    if (email && (await claim(l.id, 1))) (fresh[email] = fresh[email] || []).push(l);
    else if (l.minutes >= LEAD_ESCALATE_MINUTES && (await claim(l.id, 2))) late.push(l);
  }
  const who = (l) => l.contact_name || l.company || `lead ${l.id}`;
  const { SITE_URL } = await import('./site');
  for (const [email, list] of Object.entries(fresh)) {
    const to = await staffByEmail(email);
    if (!to?.phoneKey) { late.push(...list); continue; }
    const body = `${String(to.name).split(' ')[0]}, new lead waiting: ${list.slice(0, 3).map(who).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}. Call within 5 minutes and log it: ${SITE_URL}/sales/leads`;
    const r = await (sendStaff || sendStaffText)({ to, body, kind: 'plan', nudge: 'lead', subject: `lead:${list[0].id}`, sentBy: 'Manager (AI)' });
    if (r.ok) out.rep += list.length;
  }
  if (late.length) {
    const body = `Manager: ${late.length} lead${late.length === 1 ? '' : 's'} still not called after ${LEAD_ESCALATE_MINUTES} minutes: ${late.slice(0, 3).map(who).join(', ')}.`;
    const send = sendOwner || (async (text) => { const { managerTarget } = await import('./manager-call'); const { sendSms } = await import('./sms'); return sendSms({ to: await managerTarget(), body: text }); });
    const r = await send(body);
    if (r?.ok) out.owner = late.length;
  }
  return out;
}

// ── 6. Why it failed ─────────────────────────────────────────────────────────
export async function unexplainedFailures({ today = torontoToday(), days = 21 } = {}) {
  await ensureEliteSchema();
  const blind = [];
  const stops = await attempt(blind, 'failed stops', async () => (await query(
    `SELECT 'stop' AS kind, j.id AS ref, j.job_number AS number, j.customer_name AS who, j.job_date::text AS day, j.fail_reason AS reason
       FROM jobs j WHERE j.status = 'failed' AND j.job_date BETWEEN $1::date - $2::int AND $1::date
        AND NOT EXISTS (SELECT 1 FROM manager_postmortems p WHERE p.kind = 'stop' AND p.ref = j.id) ORDER BY j.job_date DESC`, [today, days])).rows, []);
  const refunds = await attempt(blind, 'refunds', async () => (await query(
    `SELECT 'refund' AS kind, r.id AS ref, i.number, i.name AS who, (r.created_at ${TZ})::date::text AS day, r.reason, r.amount::float AS amount
       FROM invoice_refunds r JOIN invoices i ON i.id = r.invoice_id
      WHERE (r.created_at ${TZ})::date BETWEEN $1::date - $2::int AND $1::date
        AND NOT EXISTS (SELECT 1 FROM manager_postmortems p WHERE p.kind = 'refund' AND p.ref = r.id) ORDER BY r.created_at DESC`, [today, days])).rows, []);
  const causes = await attempt(blind, 'causes', async () => (await query(
    `SELECT cause, count(*)::int AS n FROM manager_postmortems WHERE created_at > now() - interval '90 days' GROUP BY 1 HAVING count(*) > 1 ORDER BY 2 DESC LIMIT 5`)).rows, []);
  return { waiting: [...stops, ...refunds], repeatCauses: causes, notRead: blind };
}
export async function recordCause({ kind, ref, cause, fix, who, by = 'Owner' } = {}) {
  await ensureEliteSchema();
  if (!['stop', 'refund'].includes(kind) || !Number.isInteger(Number(ref))) return { error: 'Which failure? Use the kind and ref from the list.' };
  const exists = await query(kind === 'stop' ? `SELECT 1 FROM jobs WHERE id = $1 AND status = 'failed'` : 'SELECT 1 FROM invoice_refunds WHERE id = $1', [Number(ref)]);
  if (!exists.rows.length) return { error: 'I cannot find that failure.' };
  if (!clean(cause)) return { error: 'What was the cause?' };
  await query(`INSERT INTO manager_postmortems (kind, ref, cause, fix, created_by) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (kind, ref) DO UPDATE SET cause = $3, fix = $4`, [kind, Number(ref), clean(cause, 200), clean(fix) || null, by]);
  let task = null;
  if (clean(fix) && clean(who)) task = await (await import('./manager-chase')).assignTask({ who, title: clean(fix), dueOn: addDays(torontoToday(), 2) });
  return { ok: true, task };
}

// ── 7. Customer pulse ────────────────────────────────────────────────────────
export const pulseText = (name) => `Bargain Bay: hi ${String(name || '').trim().split(/\s+/)[0] || 'there'}, how was your delivery? Reply with a number from 1 (bad) to 5 (great). Reply STOP to opt out.`;
export async function pulsePass({ now = new Date(), send = null, force = false } = {}) {
  if (!hasDb()) return { skipped: 'no database' };
  if (!(await eliteConfig()).pulse) return { skipped: 'switched off' };
  const { isProduction } = await import('./environment');
  if (!force && !isProduction()) return { skipped: 'not production' };
  const hour = hourOf(now);
  if (hour < 11 || hour >= 19) return { skipped: 'outside texting hours' };
  await ensureEliteSchema();
  const today = torontoToday(now);
  // Our own customers only (a job with a Bargain Bay order), delivered yesterday, asked once ever per stop
  // and at most once a month per number. Anybody who texted STOP is left alone.
  const { rows } = await query(
    `SELECT j.id, j.customer_name AS name, j.phone FROM jobs j
      WHERE j.status = 'done' AND j.type = 'delivery' AND j.order_id IS NOT NULL AND j.job_date = $1::date - 1
        AND NOT EXISTS (SELECT 1 FROM customer_pulse p WHERE p.job_id = j.id) ORDER BY j.id LIMIT 40`, [today]);
  const sms = send || (await import('./sms')).sendSms;
  let sent = 0;
  for (const j of rows) {
    const phone = phoneKey(j.phone);
    if (!phone) continue;
    // Unreadable consent means no text.
    const stopped = await query(`SELECT event FROM consent_events WHERE channel = 'sms' AND identity = $1 ORDER BY at DESC, id DESC LIMIT 1`, [phone])
      .then((r) => r.rows[0]?.event === 'withdrawn').catch(() => true);
    if (stopped) continue;
    const recent = await query(`SELECT 1 FROM customer_pulse WHERE phone = $1 AND sent_at > now() - interval '30 days'`, [phone]);
    if (recent.rows.length) continue;
    const claim = await query('INSERT INTO customer_pulse (job_id, phone, name) VALUES ($1,$2,$3) ON CONFLICT (job_id) DO NOTHING RETURNING id', [j.id, phone, j.name || null]);
    if (!claim.rows.length) continue;
    const r = await sms({ to: phone, body: pulseText(j.name) });
    if (r.ok) sent += 1; else await query('DELETE FROM customer_pulse WHERE id = $1', [claim.rows[0].id]);
  }
  return { sent };
}
// A customer's reply. Null when this is not an answer to a question we asked.
export async function pulseReply(from, body, { mail = null, sms = null } = {}) {
  const r = ratingFrom(body);
  if (!r || !hasDb()) return null;
  await ensureEliteSchema();
  const { rows } = await query(
    `UPDATE customer_pulse SET score = $2, comment = $3, replied_at = now()
      WHERE id = (SELECT id FROM customer_pulse WHERE phone = $1 AND score IS NULL AND sent_at > now() - interval '5 days' ORDER BY sent_at DESC LIMIT 1)
      RETURNING job_id, name, phone`, [phoneKey(from), r.score, r.comment || null]);
  if (!rows[0]) return null;
  if (r.score > BAD_SCORE) return 'Thank you for the rating, we appreciate it. Bargain Bay';
  const line = `${rows[0].name || 'A customer'} (${rows[0].phone}) rated their delivery ${r.score} of 5${r.comment ? `: ${r.comment}` : ''}.`;
  try {
    const { SERVICE_EMAIL } = await import('./constants');
    await (mail || (await import('./email')).sendEmail)({ to: SERVICE_EMAIL, subject: `Bad delivery rating: ${r.score}/5`, html: `<p>${line.replace(/[<>&]/g, '')}</p>` });
    const { managerTarget } = await import('./manager-call');
    await (sms || (await import('./sms')).sendSms)({ to: await managerTarget(), body: `Manager: ${line} Ring them today.` });
  } catch (e) { console.error('pulse alert failed', e?.message || e); }
  return 'Sorry it was not right. Somebody will be in touch. Bargain Bay';
}
export async function pulseSummary({ days = 30 } = {}) {
  await ensureEliteSchema();
  const { rows: [t] } = await query(`SELECT count(*)::int AS asked, count(score)::int AS answered, round(avg(score),1)::float AS average FROM customer_pulse WHERE sent_at > now() - make_interval(days => $1::int)`, [days]);
  const { rows: bad } = await query(`SELECT name, phone, score, comment FROM customer_pulse WHERE score <= $2 AND replied_at > now() - make_interval(days => $1::int) ORDER BY replied_at DESC LIMIT 8`, [days, BAD_SCORE]);
  return { on: (await eliteConfig()).pulse, days, ...t, unhappy: bad };
}

// ── 8. One-on-ones ───────────────────────────────────────────────────────────
export async function oneOnOne({ who } = {}) {
  const snap = await (await import('./exec')).latestReview();
  if (!snap) return { error: 'I have not done a business review yet.' };
  const q = clean(who, 60).toLowerCase();
  const people = snap.people || [];
  if (!q) return { people: people.map((p) => p.name), note: 'Ask for one person.' };
  const found = people.filter((p) => String(p.name).toLowerCase().includes(q));
  if (found.length !== 1) return { error: found.length ? `More than one: ${found.map((p) => p.name).join(', ')}.` : `I have nothing on ${who} in the last review.` };
  const p = found[0];
  const { openTasks } = await import('./manager-chase');
  const tasks = (await openTasks()).filter((t) => t.owner_name.toLowerCase() === String(p.name).toLowerCase());
  const history = await attempt(null, 'targets', async () => (await query(
    `SELECT day::text AS day, metric, target, actual, status FROM manager_assignments WHERE lower(person_name) = lower($1) AND day > (now() ${TZ})::date - 14 ORDER BY day DESC LIMIT 20`, [p.name])).rows, []);
  const scored = history.filter((h) => h.status && h.status !== 'off');
  return { name: p.name, paidHours: p.hours, wages: p.cost, output: p.line, concerns: (p.flags || []).map((f) => f.text),
    targetsMet: `${scored.filter((h) => h.status === 'met').length} of ${scored.length}`, recentTargets: history.slice(0, 7),
    promisesOpen: tasks.map((t) => ({ id: t.id, task: t.title, due: t.due_on, daysLate: Math.max(0, n(t.days_late)) })), asOfReview: snap.at,
    how: 'Give him one thing to praise and ONE thing to coach, both from these figures. A new promise becomes a task with assign_task.' };
}

// ── 9. Decision log ──────────────────────────────────────────────────────────
export async function logDecision({ decision, expect, checkInDays = 30, by = 'Owner', today = torontoToday() } = {}) {
  await ensureEliteSchema();
  if (!clean(decision)) return { error: 'What was decided?' };
  const days = Math.min(365, Math.max(1, Math.round(Number(checkInDays) || 30)));
  const { rows: [r] } = await query('INSERT INTO manager_decisions (decision, expect, check_on, created_by) VALUES ($1,$2,$3::date,$4) RETURNING id, check_on::text AS check_on',
    [clean(decision), clean(expect) || null, addDays(today, days), by]);
  return { ok: true, ...r };
}
export async function decisions({ dueOnly = false, today = torontoToday() } = {}) {
  await ensureEliteSchema();
  const { rows } = await query(
    `SELECT id, decision, expect, check_on::text AS check_on, (created_at ${TZ})::date::text AS made, check_on <= $1::date AS due
       FROM manager_decisions WHERE status = 'open' AND ($2::boolean = false OR check_on <= $1::date) ORDER BY check_on LIMIT 40`, [today, dueOnly]);
  return rows;
}
export async function closeDecision(id, { worked, note } = {}) {
  await ensureEliteSchema();
  const status = worked === true || worked === 'yes' ? 'worked' : worked === false || worked === 'no' ? 'did_not' : 'dropped';
  const { rows } = await query(`UPDATE manager_decisions SET status = $2, outcome = $3, closed_at = now() WHERE id = $1 AND status = 'open' RETURNING id, decision`, [Number(id), status, clean(note) || null]);
  return rows[0] ? { ok: true, ...rows[0], status } : { error: 'There is no open decision with that number.' };
}

// ── 10. One test a week ──────────────────────────────────────────────────────
const testable = (k) => { const m = metricOf(k); return m && !m.now ? m : null; };
export async function startTest({ title, metric, days = 7, today = torontoToday() } = {}) {
  await ensureEliteSchema();
  const m = testable(metric);
  if (!clean(title)) return { error: 'What are we testing?' };
  if (!m) return { error: `Pick the number it should move: ${SCORE_METRICS.filter((x) => !x.now).map((x) => x.key).join(', ')}.` };
  const len = Math.min(28, Math.max(3, Math.round(Number(days) || 7)));
  const base = (await measureRange(addDays(today, -len), addDays(today, -1), []))[m.key];
  try {
    const { rows: [r] } = await query(`INSERT INTO manager_experiments (title, metric, baseline, starts_on, ends_on) VALUES ($1,$2,$3,$4::date,$5::date) RETURNING id, ends_on::text AS ends_on`,
      [clean(title), m.key, base, today, addDays(today, len - 1)]);
    return { ok: true, ...r, metric: m.label, baseline: base };
  } catch (e) {
    if (/uq_manager_experiment_running|duplicate/i.test(e?.message || '')) return { error: 'One test at a time. Finish the running one first.' };
    throw e;
  }
}
export async function currentTest({ today = torontoToday() } = {}) {
  await ensureEliteSchema();
  const { rows: [t] } = await query(`SELECT id, title, metric, baseline::float AS baseline, starts_on::text AS starts_on, ends_on::text AS ends_on FROM manager_experiments WHERE status = 'running'`);
  if (!t) {
    const { rows } = await query(`SELECT title, status, baseline::float AS baseline, result::float AS result FROM manager_experiments WHERE status <> 'running' ORDER BY closed_at DESC LIMIT 3`);
    return { running: null, recent: rows };
  }
  const so = (await measureRange(t.starts_on, today < t.ends_on ? today : t.ends_on, []))[t.metric];
  return { running: { ...t, soFar: so, over: today > t.ends_on, label: metricOf(t.metric)?.label } };
}
export async function finishTest({ verdict, note, today = torontoToday() } = {}) {
  const { running } = await currentTest({ today });
  if (!running) return { error: 'No test is running.' };
  if (!['keep', 'kill'].includes(verdict)) return { error: 'Keep it or kill it?' };
  await query('UPDATE manager_experiments SET status = $2, result = $3, note = $4, closed_at = now() WHERE id = $1', [running.id, verdict === 'keep' ? 'kept' : 'killed', running.soFar, clean(note) || null]);
  return { ok: true, title: running.title, verdict, baseline: running.baseline, result: running.soFar };
}

// ── The brief's section: Monday carries the whole week, other days only what is due. ──
const esc = (s) => String(s ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
const money = (v) => `$${Math.round(n(v)).toLocaleString('en-CA')}`;
export async function eliteSection({ now = new Date(), full = null } = {}) {
  if (!hasDb()) return '';
  const today = torontoToday(now);
  const monday = full ?? new Date(`${today}T12:00:00Z`).getUTCDay() === 1;
  const blind = [];
  const parts = [];
  const add = (title, items) => { if (items.length) parts.push(`<h3 style="margin:18px 0 4px">${esc(title)}</h3><ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>`); };
  if (monday) {
    const s = await attempt(blind, 'the scorecard', () => scorecard({ today }));
    if (s) add(`Scorecard, ${s.from} to ${s.to}`, s.lines.map((l) => {
      const dot = { green: '🟢', amber: '🟠', red: '🔴', grey: '⚪' }[l.colour];
      const f = (v) => (v == null ? 'not read' : l.money ? money(v) : String(v));
      return `${dot} <b>${esc(l.label)}</b>: ${f(l.value)}${l.target != null ? ` against a target of ${f(l.target)}` : l.usual != null ? ` (usual ${f(l.usual)})` : ''} <span style="color:#666">${esc(l.owner || 'no owner')}</span>`;
    }));
    const c = await attempt(blind, 'the cash forecast', () => cashForecast({ today }));
    if (c) add('Cash, next 13 weeks', c.error ? [esc(c.error)] : [
      `Today ${money(c.start)}. A usual week: ${money(c.weeklyIn)} in, ${money(c.weeklyOut)} out.`,
      `Week 13: ${money(c.rows[12].expected)} expected, ${money(c.rows[12].slow)} if money in drops 20%.`,
      c.firstWeekShortIfSlow ? `<b style="color:#b00020">Under ${money(c.floor)} in week ${c.firstWeekShort || c.firstWeekShortIfSlow}${c.firstWeekShort ? '' : ' if sales slow'}.</b>` : `Stays above ${money(c.floor)} either way.`]);
    const u = await attempt(blind, 'unit flow', () => unitFlow({ today }));
    if (u) add('Unit flow', [u.bottleneck ? `Bottleneck: <b>${esc(u.bottleneck.stage)}</b>, ${u.bottleneck.units} units${u.bottleneck.daysToClear ? `, ${u.bottleneck.daysToClear} working days to clear` : ''}.` : 'The floor could not be read.',
      `${u.onSale ?? '?'} on sale, ${u.soldLast7Days ?? '?'} sold in 7 days${u.weeksOfStock ? ` (${u.weeksOfStock} weeks of stock)` : ''}.`]);
    const a = await attempt(blind, 'aging stock', () => agingPlan({ limit: 5 }));
    if (a && !a.error && a.units) add(`Aging stock: ${a.units} units due a markdown (${money(a.moneyTied)} at cost)`, a.worst.map((x) => `${esc(x.sku)} ${x.ageDays} days: ${money(x.now)} → ${money(x.suggest)}`));
    const snap = await attempt(blind, 'one-on-ones', async () => (await import('./exec')).latestReview());
    if (snap?.people?.length) add('One-on-ones this week', snap.people.slice(0, 10).map((p) => `<b>${esc(p.name)}</b>: ${esc(p.line)}${p.flags?.length ? ` — ${esc(p.flags[0].text)}` : ''}`));
    const t = await attempt(blind, 'the weekly test', () => currentTest({ today }));
    if (t) add('This week’s test', [t.running ? `${esc(t.running.title)}: ${t.running.soFar ?? '?'} so far against ${t.running.baseline ?? '?'}${t.running.over ? ' — <b>finished, keep it or kill it?</b>' : ''}` : 'No test running. Pick one on your next call.']);
  }
  const d = await attempt(blind, 'the decision log', () => decisions({ dueOnly: true, today }), []);
  add('Decisions to check', d.map((x) => `${esc(x.made)}: ${esc(x.decision)}${x.expect ? ` (you expected: ${esc(x.expect)})` : ''} — did it work?`));
  const f = await attempt(blind, 'failures', () => unexplainedFailures({ today }));
  if (f?.waiting.length) add('Failed with no cause recorded', f.waiting.slice(0, 6).map((x) => `${x.kind === 'stop' ? 'Stop' : 'Refund'} ${esc(x.number)} ${esc(x.who || '')} ${esc(x.day)}${x.reason ? `: ${esc(x.reason)}` : ''}`));
  if (blind.length) parts.push(`<p style="color:#b00020">Could not read: ${esc([...new Set(blind)].join(', '))}.</p>`);
  return parts.join('');
}
