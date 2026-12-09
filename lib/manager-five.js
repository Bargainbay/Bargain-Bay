// Closing the loop on four things: client work billed on his own invoice sheets,
// the week's client invoices, a late delivery fixed with one yes, and goods that
// were delivered and never paid for.
//
// TWO tools. `close_loop` only reads. `close_loop_do` writes, after a yes.
//
// Rules that must hold:
//   · He bills some clients from Google Sheets, not the app. A stop found on one
//     of those sheets is NEVER billed again here (or by bill_client).
//   · Matching is derived from the saved sheet lines every time, never stamped on
//     the stop: remove the line and the stop is unbilled again.
//   · An invoice is raised but not emailed unless he says to send it.
//   · A late stop is moved first and the customer told second, so nobody is told
//     about a time that did not save.
//
// Do NOT import manager-auto* or manager-tools.js from here: they merge these in.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { ensureJobSchema, billingSummary, invoiceClientJobs, assignJob, updateJob } from './jobs';
import { consentStatus } from './consent';
import { brandFor } from './brands';
import {
  torontoToday, money, round2, phoneKey, HST_RATE, SALES_PHONE, SERVICE_EMAIL, dispatchDesk
} from './constants';

const REPORTS = ['billing_match', 'weekly_drafts', 'delivered_unpaid', 'late_options'];
const ACTIONS = ['sheet_add', 'sheet_remove', 'bill_week', 'late_fix'];
const LOOK_BACK_DAYS = 90;

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description = '') => ({ type: 'string', description });

export const TOOLS_FV = [
  {
    name: 'close_loop',
    description: 'Read only: finished client stops checked against his own invoice sheets, this week\'s client invoice drafts, delivered but never paid, who could take a late stop.',
    input_schema: S({ report: { type: 'string', enum: REPORTS }, client: str(), date: str('late_options: YYYY-MM-DD.') }, ['report'])
  },
  {
    name: 'close_loop_do',
    description: 'After a yes: save the lines of an invoice sheet he made himself, remove one, raise a client\'s invoice leaving out stops already on his sheets, or fix a late delivery (new time, day or driver, and tell the customer).',
    input_schema: S({
      action: { type: 'string', enum: ACTIONS }, client: str(),
      sheet: str('Invoice sheet number.'), text: str('Sheet lines: one per line, reference, name, amount.'), sheet_date: str('YYYY-MM-DD.'),
      send_email: { type: 'boolean' },
      stop: str('RS- number or customer.'), date: str('New day, YYYY-MM-DD.'), from: str('New window start HH:MM.'), to: str('New window end HH:MM.'),
      driver: str(), message: str('Only his own words.'), tell: { type: 'boolean', description: 'false to move without messaging.' }
    }, ['action'])
  }
];
export const NAMES_FV = new Set(TOOLS_FV.map((t) => t.name));
export const GATED_FV = new Set(['close_loop_do']);

export const JOBS_FV = {
  fv_drafts: { label: 'Monday: client invoices ready to raise', audience: 'owner', defaultOn: false, hours: [8, 12], cap: 1, weekday: 'Mon' },
  fv_unpaid: { label: 'Delivered but not paid', audience: 'office', defaultOn: false, hours: [10, 16], cap: 1, weekday: 'Wed' }
};

export async function ensureCloseLoopSchema() {
  await query(`
    CREATE TABLE IF NOT EXISTS manager_fv_sheet_lines (
      sheet_no text NOT NULL, line_no int NOT NULL, ref text, customer text, client text,
      amount numeric(10,2), sheet_date date, added_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (sheet_no, line_no));
    CREATE TABLE IF NOT EXISTS manager_auto_sends (
      job text NOT NULL, ref text NOT NULL, at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'claimed',
      sent_to text, body text, reason text, PRIMARY KEY (job, ref))`);
}
const ready = async () => { await ensureJobSchema(); await ensureCloseLoopSchema(); };

class Plain extends Error {}
const text = (v) => String(v ?? '').trim();
const words = (s) => text(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const nowOf = (ctx) => ctx.now || new Date();
const todayOf = (ctx) => torontoToday(nowOf(ctx));
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(text(d)) && !Number.isNaN(Date.parse(`${text(d)}T12:00:00Z`));
const isTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(text(t));
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const dayWords = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ownerOnly = (ctx, what) => { if (ctx.caller !== 'Owner') throw new Plain(`Only the owner, on his own line, can ${what}.`); };
const BY = 'manager@bargainbay.ca';

// ── His own invoice sheets ──────────────────────────────────────────────────
// "202403074 Theresa Schott $105.00" -> { ref, customer, amount }
export function parseSheetLines(body) {
  const out = [];
  for (const raw of String(body || '').split(/\r?\n/)) {
    const line = raw.replace(/\t+/g, ' ').trim();
    if (!line) continue;
    const price = line.match(/\$\s?([\d,]+(?:\.\d{1,2})?)\s*$/) || line.match(/[\s,|]([\d,]+\.\d{2})\s*$/);
    const rest = (price ? line.slice(0, price.index) : line).replace(/[,|]+\s*$/, '').trim();
    const refs = rest.match(/\b\d{5,}\b/g) || [];
    const customer = rest.replace(/\b\d{5,}\b/g, ' ').replace(/[/,|#]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!refs.length && words(customer).length < 2) continue;
    if (/^(subtotal|tax|total|hst|gst)\b/i.test(customer)) continue;
    out.push({ ref: refs.join(' '), customer: customer.slice(0, 160), amount: price ? Number(price[1].replace(/,/g, '')) : null });
  }
  return out;
}

export async function addSheet({ sheet, client, sheetDate, lines }) {
  await ready();
  const no = text(sheet).slice(0, 40);
  if (!no) throw new Plain('What is the number on that invoice sheet?');
  if (!lines?.length) throw new Plain('I found no delivery lines. Give me one per line: reference, customer, amount.');
  await query('DELETE FROM manager_fv_sheet_lines WHERE sheet_no = $1', [no]);
  let n = 0;
  for (const l of lines.slice(0, 300)) {
    n += 1;
    await query('INSERT INTO manager_fv_sheet_lines (sheet_no, line_no, ref, customer, client, amount, sheet_date) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [no, n, text(l.ref).slice(0, 120), text(l.customer).slice(0, 160), text(client).slice(0, 120) || null,
        l.amount == null || !Number.isFinite(Number(l.amount)) ? null : round2(l.amount), isDay(sheetDate) ? sheetDate : null]);
  }
  return { sheet: no, lines: n };
}

// Which of these stops are already on one of his sheets? A reference number is
// proof; a full name close to the sheet's date is a probable. One line, one stop.
export function matchSheetLines(stops, lines) {
  const used = new Set();
  const found = new Map();
  const key = (l) => `${l.sheet_no}:${l.line_no}`;
  for (const s of stops) {
    const hay = new Set(String(s.hay || '').match(/\d{5,}/g) || []);
    const l = lines.find((x) => !used.has(key(x)) && String(x.ref || '').split(' ').some((r) => r && hay.has(r)));
    if (l) { used.add(key(l)); found.set(s.id, { sheet: l.sheet_no, sure: true }); }
  }
  for (const s of stops) {
    const name = words(s.customer);
    if (found.has(s.id) || name.length < 2 || !s.day) continue;
    const l = lines.find((x) => {
      if (used.has(key(x)) || !x.day) return false;
      const have = words(x.customer);
      return name.every((w) => have.includes(w)) && x.day >= addDays(s.day, -3) && x.day <= addDays(s.day, 90);
    });
    if (l) { used.add(key(l)); found.set(s.id, { sheet: l.sheet_no, sure: false }); }
  }
  return found;
}

const STOP_SELECT = `SELECT j.id, j.job_number, j.client_id, c.name AS client, j.customer_name AS customer, j.job_date::text AS day,
    j.charge_amount::float AS charge,
    concat_ws(' ', j.notes, j.charge_note, (SELECT string_agg(concat_ws(' ', i.description, i.sku), ' ') FROM job_items i WHERE i.job_id = j.id)) AS hay
  FROM jobs j JOIN clients c ON c.id = j.client_id`;

async function sheetLines() {
  return (await query('SELECT sheet_no, line_no, ref, customer, client, sheet_date::text AS day FROM manager_fv_sheet_lines ORDER BY sheet_no, line_no')).rows;
}

// Job ids from this list that are already on his sheets.
export async function onHisSheets(jobIds) {
  if (!hasDb() || !jobIds?.length) return new Map();
  await ready();
  const { rows } = await query(`${STOP_SELECT} WHERE j.id = ANY($1) ORDER BY j.job_date, j.id`, [jobIds]);
  return matchSheetLines(rows, await sheetLines());
}

async function unbilledStops({ today, clientName }) {
  const { rows } = await query(
    `${STOP_SELECT} WHERE j.status = 'done' AND j.invoice_id IS NULL AND COALESCE(j.charge_amount, 0) > 0
        AND j.job_date >= $1::date AND ($2::text IS NULL OR lower(c.name) LIKE '%' || lower($2) || '%')
      ORDER BY j.job_date, j.id`, [addDays(today, -LOOK_BACK_DAYS), text(clientName) || null]);
  return rows;
}

async function billingMatch(input, ctx) {
  ownerOnly(ctx, 'hear what has been billed');
  const lines = await sheetLines();
  const stops = await unbilledStops({ today: todayOf(ctx), clientName: input.client });
  const found = matchSheetLines(stops, lines);
  const open = stops.filter((s) => !found.has(s.id));
  const sum = (list) => round2(list.reduce((a, s) => a + s.charge, 0));
  const per = new Map();
  for (const s of open) {
    const x = per.get(s.client) || { n: 0, sum: 0, from: s.day };
    x.n += 1; x.sum = round2(x.sum + s.charge);
    per.set(s.client, x);
  }
  const probable = stops.filter((s) => found.get(s.id)?.sure === false);
  const sheets = new Set(lines.map((l) => l.sheet_no)).size;
  const onSheet = stops.filter((s) => found.has(s.id));
  return {
    headline: !sheets
      ? `I have none of your invoice sheets saved, so all ${plural(stops.length, 'priced stop')} (${money(sum(stops))}) look unbilled.`
      : `${onSheet.length} of ${stops.length} stops not invoiced in the app are on your sheets. ${plural(open.length, 'stop')}, ${money(sum(open))} before tax, are on neither.`,
    rows: [
      ...[...per].map(([c, x]) => `${c}: ${plural(x.n, 'stop')}, ${money(x.sum)}, oldest ${x.from}`),
      ...(probable.length ? [`Matched by name only, worth a look: ${probable.slice(0, 6).map((s) => `${s.job_number} ${s.customer} on ${found.get(s.id).sheet}`).join('; ')}${probable.length > 6 ? `; ${probable.length - 6} more` : ''}`] : [])
    ],
    note: `${plural(sheets, 'sheet')} saved, last ${LOOK_BACK_DAYS} days of priced client stops. A sheet I have not been given cannot be matched.`
  };
}

// ── The week's invoices ─────────────────────────────────────────────────────
export async function weeklyDrafts({ today = torontoToday(), clientName } = {}) {
  await ready();
  const from = addDays(today, -LOOK_BACK_DAYS);
  const all = (await billingSummary({ from, to: today })).clients
    .filter((c) => !text(clientName) || c.clientName.toLowerCase().includes(text(clientName).toLowerCase()));
  const skip = await onHisSheets(all.flatMap((c) => c.lines.map((l) => l.id)));
  return all.map((c) => {
    const open = c.lines.filter((l) => !skip.has(l.id));
    const lines = open.filter((l) => l.charge > 0);
    const subtotal = round2(lines.reduce((a, l) => a + l.charge, 0));
    return {
      clientId: c.clientId, client: c.clientName, email: c.contactEmail || null, from, to: today, lines,
      subtotal, total: round2(subtotal + round2(subtotal * HST_RATE)),
      unpriced: open.filter((l) => l.charge == null).length,
      onSheets: c.lines.length - open.length, oldest: lines.map((l) => l.date).filter(Boolean).sort()[0] || null
    };
  }).filter((d) => d.lines.length || d.unpriced);
}

const draftLine = (d) => `${d.client}: ${d.lines.length ? `${plural(d.lines.length, 'stop')}, ${money(d.total)} with HST, oldest ${d.oldest}` : 'nothing priced'}`
  + `${d.unpriced ? `. ${plural(d.unpriced, 'stop')} with no charge` : ''}${d.onSheets ? `. ${d.onSheets} already on your sheets, left off` : ''}${d.email ? '' : '. No contact email'}`;

async function draftsReport(input, ctx) {
  ownerOnly(ctx, 'hear the client invoices');
  const drafts = await weeklyDrafts({ today: todayOf(ctx), clientName: input.client });
  const total = round2(drafts.reduce((a, d) => a + d.total, 0));
  const ready_ = drafts.filter((d) => d.lines.length);
  return {
    headline: ready_.length ? `${plural(ready_.length, 'client invoice')} ready to raise, ${money(total)} with HST. Nothing has been raised or sent.` : 'No client invoice is ready to raise.',
    rows: drafts.map(draftLine),
    note: 'Say which client and whether to email it. Stops billed on a sheet I have not been given would still be in here.'
  };
}

async function oneDraft(input, ctx) {
  if (!text(input.client)) throw new Plain('Which client?');
  const drafts = await weeklyDrafts({ today: todayOf(ctx), clientName: input.client });
  if (!drafts.length) throw new Plain(`Nothing finished and unbilled for ${text(input.client)}.`);
  if (drafts.length > 1) throw new Plain(`Which one: ${drafts.map((d) => d.client).join(', ')}?`);
  const d = drafts[0];
  if (!d.lines.length) throw new Plain(`${d.client} has finished stops but none has a charge on it.`);
  if (!d.email) throw new Plain(`${d.client} has no contact email. Add it under Dispatch, People and access, first.`);
  return d;
}

async function planBillWeek(input, ctx) {
  ownerOnly(ctx, 'raise a client invoice');
  const d = await oneDraft(input, ctx);
  const send = input.send_email === true;
  return {
    verb: `invoice ${d.client} for ${plural(d.lines.length, 'stop')} from ${d.oldest} to ${d.to}: ${money(d.subtotal)} plus HST, ${money(d.total)}`
      + `${d.onSheets ? `, leaving off ${d.onSheets} already on your sheets` : ''}, and ${send ? `email it to ${d.email}` : 'NOT email it'}`,
    run: async () => {
      const r = await invoiceClientJobs(d.clientId, { from: d.from, to: d.to, addHst: true, sendEmail: send, jobIds: d.lines.map((l) => l.id) }, BY);
      return { line: `raised ${r.invoiceNumber} to ${r.client} for ${money(Number(r.total))}. ${send ? 'Emailing it was requested' : 'It has not been emailed'}`, detail: { invoice: r.invoiceNumber } };
    }
  };
}

async function planSheetAdd(input, ctx) {
  ownerOnly(ctx, 'save an invoice sheet');
  const lines = parseSheetLines(input.text);
  const no = text(input.sheet);
  if (!no) throw new Plain('What is the number on that invoice sheet?');
  if (!lines.length) throw new Plain('I found no delivery lines. Give me one per line: reference, customer, amount.');
  return {
    verb: `save invoice sheet ${no} with ${plural(lines.length, 'line')}, so those stops are not billed twice`,
    run: async () => {
      const r = await addSheet({ sheet: no, client: input.client, sheetDate: isDay(input.sheet_date) ? input.sheet_date : todayOf(ctx), lines });
      return { line: `saved sheet ${r.sheet}, ${plural(r.lines, 'line')}`, detail: r };
    }
  };
}

async function planSheetRemove(input, ctx) {
  ownerOnly(ctx, 'remove an invoice sheet');
  const no = text(input.sheet);
  const { rows } = await query('SELECT count(*)::int AS n FROM manager_fv_sheet_lines WHERE sheet_no = $1', [no]);
  if (!rows[0].n) throw new Plain(`I have no sheet ${no || 'with that number'} saved.`);
  return {
    verb: `forget invoice sheet ${no} (${plural(rows[0].n, 'line')}), so its stops count as unbilled again`,
    run: async () => { await query('DELETE FROM manager_fv_sheet_lines WHERE sheet_no = $1', [no]); return { line: `removed sheet ${no}`, detail: { sheet: no } }; }
  };
}

// ── Delivered and never paid ────────────────────────────────────────────────
export async function deliveredUnpaid() {
  await ready();
  const { rows } = await query(
    `SELECT DISTINCT ON (o.id) o.order_number, o.name, i.number,
            GREATEST(i.total - COALESCE((SELECT sum(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id), 0), 0)::float AS balance,
            COALESCE((SELECT sum(c.amount) FROM job_collections c JOIN jobs j ON j.id = c.job_id WHERE j.order_id = o.id AND c.status = 'pending'), 0)::float AS reported,
            COALESCE(o.delivered_at, (SELECT max(j.completed_at) FROM jobs j WHERE j.order_id = o.id AND j.status = 'done')) AS done_at
       FROM orders o JOIN invoices i ON i.order_id = o.id AND i.status IN ('open','partial')
      WHERE o.status <> 'cancelled'
        AND (o.status = 'delivered' OR EXISTS (SELECT 1 FROM jobs j WHERE j.order_id = o.id AND j.status = 'done' AND j.type = 'delivery'))
      ORDER BY o.id, i.id DESC`);
  return rows.filter((r) => r.balance > 0.005)
    .map((r) => ({ ...r, balance: round2(r.balance), day: r.done_at ? torontoToday(new Date(r.done_at)) : null }))
    .sort((a, b) => b.balance - a.balance);
}

const owingLine = (r) => `${r.name || 'No name'}, ${r.number} (${r.order_number}): ${money(r.balance)}${r.day ? `, delivered ${r.day}` : ''}`
  + (r.reported ? `. Driver reported ${money(r.reported)}, not confirmed yet` : '');

async function unpaidReport() {
  const list = await deliveredUnpaid();
  const sum = round2(list.reduce((a, r) => a + r.balance, 0));
  const claimed = round2(list.reduce((a, r) => a + r.reported, 0));
  return {
    headline: list.length ? `${plural(list.length, 'delivered order')} still owe ${money(sum)}${claimed ? `; drivers reported ${money(claimed)} of it, waiting to be confirmed` : ''}.` : 'Every delivered order is paid.',
    rows: list.slice(0, 12).map(owingLine), more: Math.max(0, list.length - 12),
    note: 'Check the money did not arrive without being marked before chasing anybody.'
  };
}

// ── A late delivery ─────────────────────────────────────────────────────────
async function lateOptions(input, ctx) {
  const date = isDay(input.date) ? input.date : todayOf(ctx);
  const { rows } = await query(
    `SELECT COALESCE(u.name, u.email) AS driver, count(j.id) FILTER (WHERE j.status NOT IN ('done','failed','cancelled'))::int AS open,
            count(j.id) FILTER (WHERE j.status = 'done')::int AS done, max(j.window_end) FILTER (WHERE j.status NOT IN ('done','failed','cancelled'))::text AS last_end
       FROM users u LEFT JOIN jobs j ON (j.driver_id = u.id OR j.driver2_id = u.id) AND j.job_date = $1::date
      WHERE u.is_driver = true GROUP BY u.id, u.name, u.email ORDER BY 2, 1`, [date]);
  return {
    headline: rows.length ? `${rows[0].driver} has the fewest open stops on ${dayWords(date)}.` : 'No drivers are set up.',
    rows: rows.map((r) => `${r.driver}: ${r.open} still to do, ${r.done} done${r.last_end ? `, last window ends ${r.last_end.slice(0, 5)}` : ''}`),
    note: 'By stop count only. I do not know where each truck is from this.'
  };
}

async function findStop(who) {
  const q = text(who);
  if (q.length < 2) throw new Plain('Which stop? Give me the RS number or the customer.');
  const ref = q.replace(/[\s-]+/g, '').toUpperCase();
  const byNumber = /^RS\d+$/.test(ref);
  const { rows } = await query(
    `SELECT j.id, j.job_number, j.type, j.client_id, j.customer_name AS name, j.phone, j.email, j.job_date::text AS day,
            j.window_start::text AS ws, j.window_end::text AS we, j.driver_id, COALESCE(u.name, u.email) AS driver
       FROM jobs j LEFT JOIN users u ON u.id = j.driver_id
      WHERE j.status NOT IN ('done','failed','cancelled')
        AND ${byNumber ? `upper(replace(j.job_number,'-','')) = $1` : `lower(COALESCE(j.customer_name,'')) LIKE '%' || lower($1) || '%'`}
      ORDER BY j.job_date NULLS LAST, j.id LIMIT 6`, [byNumber ? ref : q]);
  if (!rows.length) throw new Plain(`I find no open stop for ${q}.`);
  if (rows.length > 1) throw new Plain(`Which one: ${rows.map((r) => `${r.job_number} ${r.name} ${r.day || 'no day'}`).join('; ')}?`);
  return rows[0];
}

async function findDriver(name) {
  const { rows } = await query(
    `SELECT id, COALESCE(name, email) AS name FROM users WHERE is_driver = true AND lower(COALESCE(name, email)) LIKE '%' || lower($1) || '%'`, [text(name)]);
  if (rows.length !== 1) throw new Plain(rows.length ? `Which driver: ${rows.map((r) => r.name).join(', ')}?` : `I have no driver called ${text(name)}.`);
  return rows[0];
}

// A text unless they said stop; email otherwise; nothing if neither.
async function reach({ phone, email }, { body, brand }) {
  const key = phoneKey(phone);
  if (key) {
    const stopped = await consentStatus([key], 'sms').then((m) => m.get(key)?.basis === 'withdrawn').catch(() => true);
    if (!stopped) return { channel: 'sms', to: key, body };
  }
  const mail = text(email);
  if (/^\S+@\S+\.\S+$/.test(mail) && !/@drivers\.bargainbay\.ca$/i.test(mail)) {
    return { channel: 'email', to: mail, body, brand, subject: 'A change to your booking', html: `<p>${esc(body)}</p>` };
  }
  return null;
}

async function sendOnce(ref, m) {
  const claim = await query(
    `INSERT INTO manager_auto_sends (job, ref, sent_to, body) VALUES ('fv_late',$1,$2,$3) ON CONFLICT (job, ref) DO NOTHING RETURNING ref`,
    [ref, m.to, m.body.slice(0, 2000)]);
  if (!claim.rows.length) return { ok: false, already: true };
  let r;
  try {
    r = m.channel === 'sms'
      ? await (await import('./sms')).sendSms({ to: m.to, body: m.body })
      : await (await import('./email')).sendEmail({ to: m.to, subject: m.subject, html: m.html, ...(m.brand ? { brand: m.brand } : {}) });
  } catch (e) { r = { ok: false, error: e?.message }; }
  if (r?.ok) await query(`UPDATE manager_auto_sends SET status = 'sent' WHERE job = 'fv_late' AND ref = $1`, [ref]);
  else await query(`DELETE FROM manager_auto_sends WHERE job = 'fv_late' AND ref = $1`, [ref]);
  return r || { ok: false };
}

async function planLateFix(input, ctx) {
  ownerOnly(ctx, 'move a delivery and tell the customer');
  const stop = await findStop(input.stop);
  const date = text(input.date) || null;
  if (date && !isDay(date)) throw new Plain('Which new day?');
  if (date && date < todayOf(ctx)) throw new Plain('That day has already gone.');
  const from = text(input.from); const to = text(input.to);
  if ((from || to) && !(isTime(from) && isTime(to) && from < to)) throw new Plain('What is the new time window, from and to?');
  const driver = text(input.driver) ? await findDriver(input.driver) : null;
  const moved = date && date !== stop.day;
  const tell = input.tell !== false;
  const day = date || stop.day;
  const what = stop.type === 'service_call' ? 'service visit' : stop.type === 'pickup' ? 'pickup' : 'delivery';
  const brand = stop.client_id ? 'rs_solutions' : 'bargain_bay';
  const news = moved ? `your ${what} has moved to ${day ? dayWords(day) : 'another day'}${from ? `, between ${from} and ${to}` : ''}.`
    : from ? `we are running behind. Your ${what} is now between ${from} and ${to}${day ? ` on ${dayWords(day)}` : ''}.`
      : `we are running behind. Your ${what} is still on and we will confirm the time.`;
  const body = `${brandFor(brand).name}: hi ${text(stop.name).split(/\s+/)[0] || 'there'}, ${text(input.message).slice(0, 400) || news} Questions? Call ${SALES_PHONE}.`;
  const m = tell ? await reach(stop, { body, brand: stop.client_id ? brand : undefined }) : null;
  const changes = [
    moved && `move it to ${dayWords(date)}`,
    from && `set the window ${from} to ${to}`,
    driver && driver.id !== stop.driver_id && `give it to ${driver.name}`
  ].filter(Boolean);
  if (!changes.length && !tell) throw new Plain('Nothing to change: give me a new time, day or driver.');
  const telling = !tell ? 'tell nobody' : m ? `${m.channel === 'sms' ? 'text' : 'email'} the customer: ${m.body}` : 'there is no phone or email to tell them, so ring them yourself';
  return {
    verb: `${stop.job_number} ${stop.name || ''}: ${changes.length ? changes.join(', ') : 'change nothing on the board'}, and ${telling}`,
    run: async () => {
      if (moved || (driver && driver.id !== stop.driver_id)) {
        await assignJob(stop.id, { ...(driver ? { driverId: driver.id } : {}), ...(moved ? { jobDate: date } : {}) }, BY);
      }
      if (from) await updateJob(stop.id, { windowStart: from, windowEnd: to }, BY);
      let said = tell ? 'Nobody could be told; ring them' : 'Nobody was messaged';
      if (m) {
        const r = await sendOnce(`${stop.id}:${createHash('sha1').update(m.body).digest('base64url').slice(0, 12)}`, m);
        said = r.ok ? 'The customer has been told' : r.already ? 'They were already sent that message' : 'The message did not go; ring them';
      }
      return { line: `${stop.job_number} ${changes.length ? 'updated' : 'unchanged'}. ${said}`, detail: { job: stop.id } };
    }
  };
}

// ── Scheduled ───────────────────────────────────────────────────────────────
const item = (ref, to, subject, body) => ({ ref, channel: 'email', to, subject, label: subject, body, html: `<p>${esc(body).replace(/\n/g, '<br>')}</p>` });

async function draftsJob({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const drafts = (await weeklyDrafts({ today })).filter((d) => d.lines.length);
  if (!drafts.length) return [];
  return [item(today, SERVICE_EMAIL, 'Client invoices ready to raise', `${drafts.map(draftLine).join('\n')}\nNothing has been raised or sent. Tell the Manager which one.`)];
}

async function unpaidJob({ now = new Date() } = {}) {
  const list = await deliveredUnpaid();
  if (!list.length) return [];
  return [item(torontoToday(now), dispatchDesk(), `${plural(list.length, 'delivered order')} not paid`, list.slice(0, 40).map(owingLine).join('\n'))];
}

export const PLANS_FV = { fv_drafts: draftsJob, fv_unpaid: unpaidJob };

// ── Doors ───────────────────────────────────────────────────────────────────
const READ = { billing_match: billingMatch, weekly_drafts: draftsReport, delivered_unpaid: unpaidReport, late_options: lateOptions };
const PLAN = { sheet_add: planSheetAdd, sheet_remove: planSheetRemove, bill_week: planBillWeek, late_fix: planLateFix };

const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('close loop failed', e?.message || e);
  return { error: `I could not do that (${e?.message || 'unknown error'}).` };
};

async function planAction(input, ctx) {
  const plan = Object.hasOwn(PLAN, input.action) ? PLAN[input.action] : null;
  if (!plan) throw new Plain(`Which one? ${ACTIONS.join(', ')}.`);
  if (!hasDb()) throw new Plain('I cannot reach the records right now.');
  await ready();
  return plan(input, ctx);
}

export async function precheckFV(name, input = {}, ctx = {}) {
  if (!GATED_FV.has(name)) return null;
  try { await planAction(input, ctx); return null; } catch (e) { return failed(e); }
}

export async function readBackFV(name, input = {}, ctx = {}) {
  if (!GATED_FV.has(name)) return name;
  try { return (await planAction(input, { caller: 'Owner', ...ctx })).verb; }
  catch (e) { return `nothing yet, because: ${failed(e).error}`; }
}

export async function runToolFV(name, input = {}, ctx = {}, said = async () => {}) {
  try {
    if (name === 'close_loop') {
      const report = Object.hasOwn(READ, input.report) ? READ[input.report] : null;
      if (!report) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      if (!hasDb()) return { error: 'I cannot reach the records right now.' };
      await ready();
      return { report: input.report, ...(await report(input, ctx)) };
    }
    if (name === 'close_loop_do') {
      const plan = await planAction(input, ctx);
      if (ctx.dry) return { ok: true, said: `I would ${plan.verb}` };
      const r = await plan.run();
      await said(ctx.callId, ctx.dept, name, r.line, r.detail);
      return { ok: true, said: r.line };
    }
    return { error: 'Unknown tool.' };
  } catch (e) { return failed(e); }
}
