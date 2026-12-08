// The Manager keeping the delivery CLIENTS (RS Solutions): a monthly scorecard,
// a client going quiet, finished stops that never got billed, a damage claim file
// for one stop, their rate against what their stops cost, and details missing
// before the day.
//
// TWO tools. `client_growth` only reads. `client_growth_do` sends, after a yes.
// A client is only ever emailed on the OWNER's yes; no automatic job here has a
// client or a customer as its recipient. Nothing writes to a stop, a charge or an
// invoice. What a scorecard says holds no money, no pay, no driver and no note.
//
// Extends lib/manager-third-clients (volume drops, missing phone/address, rate
// sheet check) and lib/manager-next-money (clientProfit) rather than repeating
// them. Sends are claimed in manager_auto_sends (migration 0099); no new table.
//
// Do NOT import manager-auto* or manager-tools* from here: they merge these in.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { torontoToday, torontoTime, money, round2, dispatchDesk, SERVICE_EMAIL } from './constants';
import { SITE_URL } from './site';
import { volumeDrops } from './manager-third-clients';

const REPORTS = ['scorecard', 'quiet', 'unbilled', 'claim_file', 'rate_vs_cost', 'missing_details'];
const ACTIONS = ['send_scorecard', 'chase_details', 'tell_office', 'email_claim_file'];

const str = (description) => ({ type: 'string', description });
export const TOOLS_GC = [
  {
    name: 'client_growth',
    description: 'Read only, delivery clients: monthly scorecard, gone quiet, finished but unbilled, damage claim file for a stop, rate against cost, details missing before the day.',
    input_schema: {
      type: 'object',
      properties: {
        report: { type: 'string', enum: REPORTS },
        client: str('Client company.'),
        month: str('scorecard: YYYY-MM. Default last month.'),
        job_number: str('claim_file: the stop.'),
        days: { type: 'number', description: 'unbilled, rate_vs_cost: look back. missing_details: look ahead.' }
      },
      required: ['report']
    }
  },
  {
    name: 'client_growth_do',
    description: 'After a yes. send_scorecard or chase_details email the client (owner only). tell_office (missing details) and email_claim_file stay in-house.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ACTIONS },
        client: str('Client company.'),
        month: str('send_scorecard: YYYY-MM.'),
        job_number: str('email_claim_file: the stop.')
      },
      required: ['action']
    }
  }
];
export const NAMES_GC = new Set(TOOLS_GC.map((t) => t.name));
export const GATED_GC = new Set(['client_growth_do']);

// ── Helpers ─────────────────────────────────────────────────────────────────
class Plain extends Error {}
const text = (v) => String(v ?? '').trim();
const fold = (v) => text(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const html = (body) => `<p>${esc(body).replace(/\n/g, '<br/>')}</p>`;
const mark = (s) => createHash('sha1').update(String(s)).digest('base64url').slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const between = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400_000);
const nowOf = (ctx) => ctx.now || new Date();
const todayOf = (ctx) => torontoToday(nowOf(ctx));
const isOwner = (ctx) => ctx.caller === 'Owner';
const ownerOnly = (ctx, what) => { if (!isOwner(ctx)) throw new Plain(`Only the owner, on his own line, can ${what}.`); };
const clamp = (v, def, lo, hi) => Math.min(Math.max(Math.round(Number(v)) || def, lo), hi);
// Our own two names are sometimes in the client list; they are not clients to bill or score.
const OUTSIDE = `lower(btrim(c.name)) NOT IN ('bargain bay','rs solutions')`;
// A client's own work: not a storefront order, not parking the van, not cancelled.
const WORK = `j.order_id IS NULL AND j.type <> 'return_to_base' AND j.status <> 'cancelled'`;
const jobsLib = () => import('./jobs');
const ready = async () => (await jobsLib()).ensureJobSchema();

async function oneClient(said) {
  const name = text(said);
  if (!name) throw new Plain('Which client company?');
  const { listClients } = await jobsLib();
  const { matchClient } = await import('./client-match');
  const { listClientAliases } = await import('./import-batches');
  const clients = await listClients({ includeInactive: true });
  const exact = clients.filter((c) => fold(c.name) === fold(name));
  if (exact.length === 1) return exact[0];
  const m = matchClient(name, clients, await listClientAliases());
  if (m.confident) return clients.find((c) => c.id === m.clientId);
  throw new Plain(`Which client do you mean by ${name}? ${clients.slice(0, 8).map((c) => c.name).join(', ') || 'There are no clients set up'}.`);
}
const maybeClient = async (said) => (text(said) ? oneClient(said) : null);

// ── Sending, once ───────────────────────────────────────────────────────────
// A read only: a missing ledger means nothing has been sent.
async function sentLately(job, like, sinceIso) {
  const r = await query(
    `SELECT 1 FROM manager_auto_sends WHERE job = ANY($1::text[]) AND ref LIKE $2 AND ($3::timestamptz IS NULL OR at > $3::timestamptz) LIMIT 1`,
    [[].concat(job), like, sinceIso || null]).catch(() => ({ rows: [] }));
  return r.rows.length > 0;
}

async function sendOnce(ctx, job, ref, { to, subject, body, brand }) {
  await query(`CREATE TABLE IF NOT EXISTS manager_auto_sends (
    job text NOT NULL, ref text NOT NULL, at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'claimed',
    sent_to text, body text, reason text, PRIMARY KEY (job, ref))`);
  const claim = await query(
    'INSERT INTO manager_auto_sends (job, ref, sent_to, body) VALUES ($1,$2,$3,$4) ON CONFLICT (job, ref) DO NOTHING RETURNING ref',
    [job, ref, to, body.slice(0, 2000)]);
  if (!claim.rows.length) throw new Plain('That was already sent.');
  let r;
  try {
    const mail = ctx.mail || (await import('./email')).sendEmail;
    r = await mail({ to, subject, html: html(body), ...(brand ? { brand } : {}) });
  } catch (e) { r = { ok: false, error: e?.message }; }
  if (!r?.ok) {
    await query('DELETE FROM manager_auto_sends WHERE job = $1 AND ref = $2', [job, ref]);
    throw new Plain(`The email did NOT go (${r?.reason || r?.error || 'send failed'}).`);
  }
  await query(`UPDATE manager_auto_sends SET status = 'sent' WHERE job = $1 AND ref = $2`, [job, ref]);
}

// ── 17. Monthly scorecard ───────────────────────────────────────────────────
const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const lastMonth = (today) => addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
const monthName = (m) => new Intl.DateTimeFormat('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m}-15T12:00:00Z`));
function monthOf(input, ctx) {
  const today = todayOf(ctx);
  const m = text(input.month) || lastMonth(today);
  if (!isMonth(m) || m > today.slice(0, 7)) throw new Plain('Which month?');
  return m;
}

// Arrival is time_in, unless the close-out wrote in and out at the same instant
// (that is when it was typed, not when the crew got there).
export async function scorecards({ month, clientId = null }) {
  await ready();
  const { FAIL_REASONS } = await jobsLib();
  const { rows } = await query(
    `WITH s AS (
       SELECT j.*, CASE WHEN j.time_in IS NOT NULL AND j.time_out IS DISTINCT FROM j.time_in THEN j.time_in ELSE j.arrived_at END AS got_there
         FROM jobs j
        WHERE ${WORK} AND j.job_date >= ($1 || '-01')::date AND j.job_date < (($1 || '-01')::date + interval '1 month')
     )
     SELECT c.id AS client_id, c.name AS client, s.job_number, s.customer_name, s.status, s.fail_reason, s.job_date::text AS day,
            CASE WHEN s.status = 'done' AND s.window_end IS NOT NULL AND s.got_there IS NOT NULL
                 THEN (s.got_there AT TIME ZONE 'America/Toronto') < (s.job_date + s.window_end + interval '1 minute') END AS on_time,
            (s.pod_form->>'productDamageFree' = 'no' OR s.pod_form->>'propertyDamageFree' = 'no' OR s.fail_reason = 'damaged') AS damage,
            EXISTS (SELECT 1 FROM job_items i WHERE i.job_id = s.id AND i.delivered = false) AS partial
       FROM s JOIN clients c ON c.id = s.client_id
      WHERE ${OUTSIDE} AND ($2::int IS NULL OR c.id = $2)
      ORDER BY c.name, s.job_date, s.id`, [month, clientId]);
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.client_id)) {
      by.set(r.client_id, { clientId: r.client_id, client: r.client, stops: 0, done: 0, failed: 0, open: 0, judged: 0, onTime: 0, partial: 0, reasons: {}, failures: [], late: [], damaged: [] });
    }
    const x = by.get(r.client_id);
    const label = `${r.job_number} ${r.day} ${r.customer_name || ''}`.trim();
    x.stops += 1;
    if (r.status === 'done') x.done += 1;
    else if (r.status === 'failed') {
      x.failed += 1;
      const why = FAIL_REASONS[r.fail_reason] || 'No reason recorded';
      x.reasons[why] = (x.reasons[why] || 0) + 1;
      x.failures.push(`${label}: ${why}`);
    } else x.open += 1;
    if (r.on_time !== null) { x.judged += 1; if (r.on_time) x.onTime += 1; else x.late.push(label); }
    if (r.damage) x.damaged.push(label);
    if (r.partial) x.partial += 1;
  }
  return [...by.values()];
}

const onTimeWords = (x) => (x.judged
  ? `${x.onTime} of ${x.judged} on time (${Math.round((x.onTime / x.judged) * 100)}%)`
  : 'on-time not measurable');
const scoreLine = (x) => `${x.client}: ${plural(x.stops, 'stop')}, ${x.done} completed, ${x.failed} failed${x.failed ? ` (${Object.entries(x.reasons).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(', ')})` : ''}${x.open ? `, ${x.open} not closed` : ''}; ${onTimeWords(x)}; ${x.damaged.length} with damage recorded`;

// What the client reads. Built from the counts only: no money, pay, driver or note.
export function scorecardLetter(x, month, contact) {
  const unjudged = x.done - x.judged;
  return [
    `Hello ${contact || x.client},`,
    '',
    `Here is your delivery scorecard for ${monthName(month)}.`,
    '',
    `Stops: ${x.stops}`,
    `Completed: ${x.done}`,
    `Not completed: ${x.failed}`,
    ...(x.open ? [`Not yet closed on our records: ${x.open}`] : []),
    x.judged
      ? `Arrived by the end of the delivery window: ${x.onTime} of ${x.judged} completed stops that had a window and an arrival time${unjudged ? ` (${unjudged} could not be measured)` : ''}`
      : 'Delivery windows: not enough recorded to measure this month',
    `Stops with damage recorded: ${x.damaged.length}`,
    ...(x.partial ? [`Stops delivered only in part: ${x.partial}`] : []),
    ...(x.failures.length ? ['', 'Not completed:', ...x.failures.map((f) => `- ${f}`)] : []),
    ...(x.damaged.length ? ['', 'Damage recorded:', ...x.damaged.map((f) => `- ${f}`)] : []),
    '',
    'Reply to this email if anything looks wrong.',
    '',
    'RS Solutions'
  ].join('\n');
}

async function scorecardReport(input, ctx) {
  const month = monthOf(input, ctx);
  const client = await maybeClient(input.client);
  const list = await scorecards({ month, clientId: client?.id || null });
  if (!list.length) return { headline: `No client stops in ${monthName(month)}${client ? ` for ${client.name}` : ''}.`, rows: [] };
  const x = client ? list[0] : null;
  return {
    headline: x ? `${monthName(month)}, ${scoreLine(x)}. Nothing sent.` : `${monthName(month)}: scorecards ready for ${plural(list.length, 'client')}. Nothing sent.`,
    rows: x ? [...x.late.slice(0, 5).map((l) => `Late: ${l}`), ...x.failures.slice(0, 5), ...x.damaged.slice(0, 5).map((l) => `Damage: ${l}`)] : list.slice(0, 10).map(scoreLine),
    ...(x ? { draft: scorecardLetter(x, month, client.contact_name) } : {}),
    note: 'On time means the crew arrived by the end of the window. Damage is only what the signed form or the failed stop says.'
  };
}

async function planScorecard(input, ctx) {
  ownerOnly(ctx, 'send a client their scorecard');
  const client = await oneClient(input.client);
  const month = monthOf(input, ctx);
  if (month >= todayOf(ctx).slice(0, 7)) throw new Plain(`${monthName(month)} is not over yet. I send a scorecard for a finished month.`);
  const [x] = await scorecards({ month, clientId: client.id });
  if (!x) throw new Plain(`${client.name} had no stops in ${monthName(month)}.`);
  const to = text(client.contact_email);
  if (!to) throw new Plain(`${client.name} has no contact email. Add it under Dispatch, People and access, first.`);
  const ref = `${client.id}:${month}`;
  if (await sentLately('gc_scorecard', ref)) throw new Plain(`${client.name} already has the ${monthName(month)} scorecard.`);
  const body = scorecardLetter(x, month, client.contact_name);
  const subject = `RS Solutions: your delivery scorecard for ${monthName(month)}`;
  return {
    verb: `email ${client.name} at ${to}, subject "${subject}", saying: "${body}"${x.open ? ` Note: ${plural(x.open, 'stop')} that month ${x.open === 1 ? 'is' : 'are'} still not closed` : ''}`,
    run: async () => {
      await sendOnce(ctx, 'gc_scorecard', ref, { to, subject, body, brand: 'rs_solutions' });
      return { line: `sent ${client.name} the ${monthName(month)} scorecard`, detail: { client: client.id, month } };
    }
  };
}

// ── 18. A client going quiet ────────────────────────────────────────────────
// volumeDrops compares 28-day blocks and needs a busy client. This adds the one
// it misses: a client who sends work every so often and has simply stopped.
export async function quietClients({ today = torontoToday() } = {}) {
  await ready();
  const { rows } = await query(
    `SELECT c.id, c.name, j.job_date::text AS day
       FROM jobs j JOIN clients c ON c.id = j.client_id
      WHERE c.active AND ${OUTSIDE} AND ${WORK} AND (j.job_date IS NULL OR j.job_date >= $1::date - 180)
      GROUP BY c.id, c.name, j.job_date ORDER BY c.id, j.job_date`, [today]);
  const open = new Set((await query(
    `SELECT DISTINCT j.client_id FROM jobs j
      WHERE ${WORK} AND j.client_id IS NOT NULL AND j.status NOT IN ('done','failed') AND (j.job_date IS NULL OR j.job_date >= $1::date)`, [today])).rows.map((r) => r.client_id));
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.id)) by.set(r.id, { id: r.id, client: r.name, days: [] });
    if (r.day && r.day <= today) by.get(r.id).days.push(r.day);
  }
  const out = [];
  for (const x of by.values()) {
    if (x.days.length < 5 || open.has(x.id)) continue;
    const gaps = x.days.slice(1).map((d, i) => between(x.days[i], d)).sort((a, b) => a - b);
    const usualGap = gaps[Math.floor(gaps.length / 2)];
    const last = x.days[x.days.length - 1];
    const silent = between(last, today);
    if (silent >= Math.max(14, usualGap * 3)) out.push({ id: x.id, client: x.client, last, silent, usualGap });
  }
  return out;
}
const quietLine = (q) => `${q.client}: nothing for ${q.silent} days (last ${q.last}); they usually send work every ${plural(q.usualGap, 'day')}, nothing booked`;

async function quietReport(input, ctx) {
  const today = todayOf(ctx);
  const client = await maybeClient(input.client);
  const mine = (x) => !client || x.id === client.id;
  const quiet = (await quietClients({ today })).filter(mine);
  const down = (await volumeDrops({ today })).filter((x) => x.dropped && mine(x) && !quiet.some((q) => q.id === x.id));
  const n = quiet.length + down.length;
  return {
    headline: n ? `${plural(n, 'client')} sending less work: ${quiet.length} gone quiet, ${down.length} down sharply.` : `No ${client ? `drop for ${client.name}` : 'client has dropped off'} that I can show from the board.`,
    rows: [...quiet.map(quietLine), ...down.map((x) => `${x.client}: ${plural(x.recent, 'stop')} in 28 days against a usual ${x.usual}; ${x.booked} booked ahead`)].slice(0, 10),
    note: 'Clients with too little history are not judged.'
  };
}

// ── 19. Did every finished client stop get billed ───────────────────────────
export async function billingGaps({ today = torontoToday(), days = 180, clientId = null } = {}) {
  await ready();
  const { rows } = await query(
    `SELECT j.job_number, j.type, j.status, j.customer_name, j.city, j.job_date::text AS day, c.name AS client,
            j.charge_amount::float AS charge, j.invoice_id, i.number AS invoice, i.status AS invoice_status
       FROM jobs j JOIN clients c ON c.id = j.client_id LEFT JOIN invoices i ON i.id = j.invoice_id
      WHERE ${OUTSIDE} AND ${WORK} AND j.status IN ('done','failed') AND ($3::int IS NULL OR c.id = $3)
        AND (j.job_date IS NULL OR j.job_date >= $1::date - $2::int)
      ORDER BY j.job_date, j.id`, [today, days, clientId]);
  const out = { finished: 0, billed: 0, waiting: [], unpriced: [], dead: [], noCharge: 0, zero: 0, failedCharged: [] };
  for (const r of rows) {
    // A voided or deleted invoice leaves the stop stamped, so Billing never lists it again.
    const dead = r.invoice_id && (!r.invoice || r.invoice_status === 'void');
    if (r.status === 'failed') {
      if (r.charge > 0 && (!r.invoice_id || dead)) out.failedCharged.push(r);
      continue;
    }
    out.finished += 1;
    if (dead) out.dead.push(r);
    else if (r.invoice_id) out.billed += 1;
    else if (r.charge > 0) out.waiting.push(r);
    else if (r.charge === 0) out.zero += 1;
    // A service call or pickup counts only when a charge is typed on it.
    else if (r.type === 'service_call' || r.type === 'pickup') out.noCharge += 1;
    else out.unpriced.push(r);
  }
  return out;
}
const stopName = (r) => `${r.job_number} ${r.client}, ${r.customer_name || 'no name'}${r.city ? `, ${r.city}` : ''}, ${r.day || 'no day'}`;

function gapRows(g) {
  const per = new Map();
  for (const r of g.waiting) {
    const x = per.get(r.client) || { n: 0, sum: 0, from: r.day };
    x.n += 1; x.sum = round2(x.sum + r.charge);
    per.set(r.client, x);
  }
  return [
    ...[...per].map(([client, x]) => `${client}: ${plural(x.n, 'priced stop')} not invoiced, ${money(x.sum)} before tax, oldest ${x.from || 'no day'}`),
    ...g.unpriced.map((r) => `No charge set: ${stopName(r)}`),
    ...g.dead.map((r) => `Invoice ${r.invoice || '(deleted)'} is void or gone, so not billed: ${stopName(r)}`),
    ...g.failedCharged.map((r) => `Failed stop with ${money(r.charge)} typed, which the Billing tab will not invoice: ${stopName(r)}`)
  ];
}
const gapHead = (g) => {
  const sum = round2(g.waiting.reduce((a, r) => a + r.charge, 0));
  const bad = g.waiting.length + g.unpriced.length + g.dead.length;
  return bad
    ? `${g.billed} of ${g.finished} finished client stops billed. Not billed: ${g.waiting.length} priced (${money(sum)}), ${g.unpriced.length} with no charge, ${g.dead.length} on a void invoice.`
    : `Every finished client stop that should be billed is: ${g.billed} of ${g.finished}.`;
};

async function unbilledReport(input, ctx) {
  ownerOnly(ctx, 'hear what has and has not been billed');
  const client = await maybeClient(input.client);
  const days = clamp(input.days, 180, 1, 730);
  const g = await billingGaps({ today: todayOf(ctx), days, clientId: client?.id || null });
  const rows = gapRows(g);
  return {
    headline: gapHead(g),
    rows: rows.slice(0, 15), more: Math.max(0, rows.length - 15),
    note: `Last ${days} days. ${plural(g.noCharge, 'service call or pickup', 'service calls and pickups')} with no charge typed and ${plural(g.zero, 'stop')} set to zero are taken as no charge. Storefront deliveries are not client billing.`
  };
}

// ── 20. A damage claim file for one stop ────────────────────────────────────
const MONEY_EVENT = /pay|charge|invoic|collect|price|refund/i;

export async function claimFile(jobNumber, { owner = false } = {}) {
  const wanted = text(jobNumber).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const digits = wanted.replace(/^RS/, '');
  if (!/^\d+$/.test(digits)) throw new Plain('Which stop? Give me its RS number.');
  await ready();
  const { FAIL_REASONS, JOB_STATUSES } = await jobsLib();
  const { rows: [j] } = await query(
    `SELECT j.*, j.job_date::text AS day, c.name AS client, COALESCE(u.name, u.email) AS driver, COALESCE(u2.name, u2.email) AS driver2
       FROM jobs j LEFT JOIN clients c ON c.id = j.client_id
       LEFT JOIN users u ON u.id = j.driver_id LEFT JOIN users u2 ON u2.id = j.driver2_id
      WHERE upper(replace(j.job_number,'-','')) = $1`, [`RS${digits}`]);
  if (!j) throw new Plain(`I cannot find stop RS-${digits}.`);
  const [items, photos, events] = await Promise.all([
    query('SELECT description, sku, qty, delivered, loaded_at FROM job_items WHERE job_id = $1 ORDER BY id', [j.id]),
    query('SELECT id, created_at FROM job_photos WHERE job_id = $1 ORDER BY id', [j.id]),
    query('SELECT event, detail, by_name, at FROM job_events WHERE job_id = $1 ORDER BY at, id', [j.id])
  ]);
  let notes = [];
  let notesRead = true;
  try {
    notes = (await query('SELECT kind, body, author_name, author_role, created_at FROM order_notes WHERE job_id = $1 ORDER BY id', [j.id])).rows;
  } catch (e) { console.error('claim file: notes unreadable', e?.message || e); notesRead = false; }

  // Amounts are the owner's. Everybody else gets the words without the figures.
  const clean = (s) => (owner ? text(s) : text(s).replace(/\$\s?\d[\d,]*(\.\d+)?/g, '[amount]'));
  const when = (d) => (d ? `${torontoToday(new Date(d))} ${torontoTime(d)}` : null);
  const f = j.pod_form || {};
  const answer = (v) => (v === 'yes' ? 'signed as damage free' : v === 'no' ? 'MARKED DAMAGED' : 'not answered');
  const closed = j.completed_at ? Date.parse(j.completed_at) : null;
  const shots = photos.rows.map((p) => ({
    taken: when(p.created_at), link: `${SITE_URL}/api/admin/pod?jobphoto=${p.id}`,
    ...(closed && Date.parse(p.created_at) - closed > 30 * 60_000 ? { addedAfterCloseOut: true } : {})
  }));
  const later = shots.filter((p) => p.addedAfterCloseOut).length;
  const missing = [
    j.signature_path ? '' : `no signature${f.noSignatureReason ? ` (${text(f.noSignatureReason)})` : ''}`,
    shots.length ? '' : 'no photos',
    f.productDamageFree || f.propertyDamageFree ? '' : 'damage questions not answered',
    j.time_in || j.arrived_at ? '' : 'no arrival time',
    j.time_out ? '' : 'no leaving time',
    notesRead ? '' : 'staff notes could not be read'
  ].filter(Boolean);
  return {
    stop: j.job_number, client: j.client || 'our own job', customer: j.customer_name,
    address: [j.address, j.city, j.postal].filter(Boolean).join(', '),
    day: j.day, window: [j.window_start, j.window_end].filter(Boolean).map((t) => String(t).slice(0, 5)).join(' to ') || 'none recorded',
    status: JOB_STATUSES[j.status] || j.status, failedBecause: j.fail_reason ? FAIL_REASONS[j.fail_reason] || j.fail_reason : null,
    crew: [j.driver, j.driver2].filter(Boolean).join(' and ') || 'not recorded',
    times: { onTheWay: when(j.started_at), arrived: when(j.arrived_at), timeIn: when(j.time_in), timeOut: when(j.time_out), closed: when(j.completed_at) },
    signedForm: {
      product: answer(f.productDamageFree), property: answer(f.propertyDamageFree),
      explanation: clean(f.explanation) || null, signedBy: j.signed_by || f.printName || null,
      form: j.signature_path || j.pod_form ? `${SITE_URL}/admin/dispatch/pod/${j.id}` : null,
      signature: j.signature_path ? `${SITE_URL}/api/admin/pod?jobsig=${j.id}` : null
    },
    items: items.rows.map((i) => `${i.qty > 1 ? `${i.qty} x ` : ''}${i.description}${i.sku ? ` (${i.sku})` : ''}${i.delivered === false ? ', NOT delivered' : ''}${i.loaded_at ? `, loaded ${when(i.loaded_at)}` : ''}`),
    photos: shots,
    notes: [
      ...(text(j.notes) ? [`Job notes: ${clean(j.notes)}`] : []),
      ...notes.map((n) => `${when(n.created_at)} ${n.author_name || n.author_role}: ${clean(n.body)}`)
    ],
    history: events.rows.filter((e) => !MONEY_EVENT.test(e.event))
      .map((e) => `${when(e.at)} ${e.event.replace(/_/g, ' ')}${e.detail ? `: ${clean(e.detail)}` : ''}${e.by_name ? ` (${e.by_name})` : ''}`),
    missing,
    headline: `${j.job_number}, ${j.client || 'our own job'}, ${j.customer_name || 'no name'}: product ${answer(f.productDamageFree)}, property ${answer(f.propertyDamageFree)}, ${plural(shots.length, 'photo')}${later ? ` (${later} added after close-out)` : ''}, ${j.signature_path ? 'signed' : 'NOT signed'}.${missing.length ? ` Weak spots: ${missing.join(', ')}.` : ''}`
  };
}

function claimText(c) {
  const section = (title, rows) => (rows.length ? ['', title, ...rows.map((r) => `- ${r}`)] : []);
  return [
    c.headline, '',
    `Client: ${c.client}`, `Customer: ${c.customer || ''}`, `Address: ${c.address}`, `Day: ${c.day || ''}, window ${c.window}`,
    `Status: ${c.status}${c.failedBecause ? ` (${c.failedBecause})` : ''}`, `Crew: ${c.crew}`,
    ...section('Times', Object.entries(c.times).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`)),
    ...section('Signed form', [
      `Product: ${c.signedForm.product}`, `Property: ${c.signedForm.property}`,
      ...(c.signedForm.explanation ? [`Explanation: ${c.signedForm.explanation}`] : []),
      ...(c.signedForm.signedBy ? [`Signed by: ${c.signedForm.signedBy}`] : []),
      ...(c.signedForm.form ? [`Form: ${c.signedForm.form}`] : []),
      ...(c.signedForm.signature ? [`Signature: ${c.signedForm.signature}`] : [])
    ]),
    ...section('Items', c.items),
    ...section('Photos', c.photos.map((p) => `${p.taken}${p.addedAfterCloseOut ? ' (after close-out)' : ''}: ${p.link}`)),
    ...section('Notes', c.notes),
    ...section('History', c.history),
    '', 'In-house file: check it before any of it goes to the client. Nobody has judged the photos. Links need a staff sign-in.'
  ].join('\n');
}

async function claimReport(input, ctx) {
  const c = await claimFile(input.job_number, { owner: isOwner(ctx) });
  return { ...c, note: 'Say "email me the claim file" for the whole thing with links. Nobody has judged the photos.' };
}

async function planClaimEmail(input, ctx) {
  const c = await claimFile(input.job_number, { owner: isOwner(ctx) });
  return {
    verb: `email the claim file for ${c.stop} to the office inbox. Nothing goes to the client`,
    run: async () => {
      const body = claimText(c);
      await sendOnce(ctx, 'gc_claim', `${c.stop}:${mark(body)}`, { to: SERVICE_EMAIL, subject: `Claim file ${c.stop}: ${c.customer || c.client}`, body });
      return { line: `emailed the ${c.stop} claim file to the office inbox`, detail: { stop: c.stop } };
    }
  };
}

// ── 21. Their rate against what their stops cost ────────────────────────────
async function rateReport(input, ctx) {
  ownerOnly(ctx, 'hear rates against costs');
  const client = await maybeClient(input.client);
  const today = todayOf(ctx);
  await ready();
  const { clientProfit } = await import('./manager-next-money');
  const r = await clientProfit({ today, days: clamp(input.days, 90, 7, 365) });
  const { rows } = await query(
    `SELECT c.name AS client,
            MIN(j.charge_amount) FILTER (WHERE j.charge_amount > 0)::float AS low,
            MAX(j.charge_amount) FILTER (WHERE j.charge_amount > 0)::float AS high,
            COUNT(*) FILTER (WHERE j.pay_amount IS NULL AND (j.time_in IS NULL OR j.time_out IS NULL OR j.time_out <= j.time_in))::int AS no_times,
            COUNT(*) FILTER (WHERE j.pay_amount IS NULL AND j.driver_id IS NULL)::int AS no_driver,
            COUNT(*) FILTER (WHERE j.pay_amount IS NULL AND (COALESCE(u.paid_as_owner,false) OR COALESCE(u2.paid_as_owner,false)))::int AS owner_drove,
            array_remove(array_agg(DISTINCT CASE WHEN j.pay_amount IS NULL AND u.id IS NOT NULL AND NOT COALESCE(u.paid_as_owner,false) AND COALESCE(u.hourly_rate,0) <= 0 THEN COALESCE(u.name,u.email) END), NULL) AS no_rate
       FROM jobs j JOIN clients c ON c.id = j.client_id
       LEFT JOIN users u ON u.id = j.driver_id LEFT JOIN users u2 ON u2.id = j.driver2_id
      WHERE j.order_id IS NULL AND j.status IN ('done','failed') AND j.job_date BETWEEN $1::date AND $2::date
      GROUP BY c.name`, [r.from, r.to]);
  const extra = new Map(rows.map((x) => [x.client, x]));
  const list = r.clients.filter((c) => !['bargain bay', 'rs solutions'].includes(c.client.trim().toLowerCase()) && (!client || c.client === client.name));
  if (!list.length) return { headline: `No finished client stops from ${r.from} to ${r.to}${client ? ` for ${client.name}` : ''}.`, rows: [] };
  const losing = list.filter((c) => c.perAfterShare !== null && c.perAfterShare < 0);
  const noRate = [...new Set(list.flatMap((c) => extra.get(c.client)?.no_rate || []))];
  return {
    headline: `${r.from} to ${r.to}: ${losing.length ? `${losing.map((c) => c.client).join(', ')} below cost` : list.some((c) => c.priced) ? 'no client below cost on what can be priced' : 'no stop has both a charge and a cost, so nothing can be compared'}.`,
    rows: list.slice(0, 8).map((c) => {
      const x = extra.get(c.client) || {};
      const rate = x.low == null ? 'no charge typed' : x.low === x.high ? `rate ${money(x.low)}` : `rates ${money(x.low)} to ${money(x.high)}`;
      const gaps = [c.noCharge ? `${c.noCharge} no charge` : '', c.noCost ? `${c.noCost} no cost` : ''].filter(Boolean).join(', ');
      return c.priced
        ? `${c.client}: ${rate}; per stop average ${money(c.perCharge)} against crew ${money(c.perCost)}${r.share === null ? '' : ` plus ${money(r.share)} truck and fuel, leaving ${money(c.perAfterShare)}`}. Compared ${c.priced} of ${c.stops}${gaps ? ` (${gaps})` : ''}`
        : `${c.client}: ${rate}; ${plural(c.stops, 'stop')}, none comparable (${gaps || 'nothing recorded'})`;
    }),
    missing: [
      noRate.length ? `No hourly rate for ${noRate.join(', ')}.` : '',
      ...list.slice(0, 8).map((c) => {
        const x = extra.get(c.client) || {};
        const why = [x.no_times ? `${x.no_times} without in and out times` : '', x.no_driver ? `${x.no_driver} without a driver` : '', x.owner_drove ? `${x.owner_drove} with an owner on the truck, whose time counts as nothing` : ''].filter(Boolean);
        return why.length ? `${c.client}: ${why.join(', ')}` : '';
      })
    ].filter(Boolean),
    note: 'Crew cost is time at the door or typed pay, not driving. Truck and fuel are an even split per stop. Office and insurance are not in it, so the true margin is thinner.'
  };
}

// ── 22. Details missing before the day ──────────────────────────────────────
function lacks(address, phone, window) {
  const m = [];
  if (!text(address)) m.push('address');
  else if (!/\d/.test(address)) m.push('street number');
  if (text(phone).replace(/\D/g, '').length < 10) m.push('phone number');
  if (!window) m.push('time window');
  return m;
}

// Open client stops up to `days` ahead (and undated ones), plus rows still staged.
export async function gapsAhead({ today = torontoToday(), days = 7, clientId = null } = {}) {
  await ready();
  const until = addDays(today, days);
  const { rows } = await query(
    `SELECT j.id, j.job_number, c.id AS client_id, c.name AS client, j.customer_name, j.address, j.city, j.phone,
            j.window_start, j.window_end, j.job_date::text AS day
       FROM jobs j JOIN clients c ON c.id = j.client_id
      WHERE ${OUTSIDE} AND ${WORK} AND j.status NOT IN ('done','failed')
        AND (j.job_date IS NULL OR j.job_date BETWEEN $1::date AND $2::date) AND ($3::int IS NULL OR c.id = $3)
      ORDER BY j.job_date NULLS LAST, j.id`, [today, until, clientId]);
  const out = rows.map((r) => ({
    key: `job:${r.id}`, ref: r.job_number, clientId: r.client_id, client: r.client, name: r.customer_name, address: r.address, city: r.city, day: r.day,
    missing: lacks(r.address, r.phone, r.window_start || r.window_end)
  }));
  const { listOpenBatches, resolveBatch } = await import('./import-batches');
  for (const open of await listOpenBatches({ limit: 30 })) {
    const b = await resolveBatch(open.id);
    for (const s of b.stops) {
      const cid = s.job.clientId || b.clientId;
      if (s.dropped || !cid || (clientId && cid !== clientId) || (s.job.jobDate && (s.job.jobDate < today || s.job.jobDate > until))) continue;
      out.push({
        key: `row:${b.id}:${s.index}`, ref: `${b.batchNumber} row ${s.index + 1}, not on the board yet`, clientId: cid,
        client: b.clients.find((x) => x.id === cid)?.name || 'unknown client', name: s.job.customerName, address: s.job.address, city: s.job.city, day: s.job.jobDate,
        missing: lacks(s.job.address, s.job.phone, s.job.windowStart || s.job.windowEnd)
      });
    }
  }
  return out.filter((x) => x.missing.length);
}
const noList = (m) => m.map((w) => `no ${w}`).join(', ');
const gapLine = (x) => `${x.day || 'no day yet'} ${x.client}: ${x.ref}, ${x.name || 'no name'}${x.city ? `, ${x.city}` : ''}: ${noList(x.missing)}`;
const gapsKey = (items) => mark(items.map((x) => `${x.key}:${x.missing.join()}`).sort().join('|'));

function chaseMessage(client, items) {
  const lines = items.slice(0, 20).map((x) =>
    `${x.name || 'Customer not named'}${x.address ? `, ${x.address}` : ''}${x.city ? `, ${x.city}` : ''}${x.day ? ` (${x.day})` : ''}: we need the ${x.missing.map((m) => (m === 'time window' ? 'preferred time window, or tell us any time is fine' : m)).join(' and the ')}`);
  const more = items.length - lines.length;
  return {
    subject: `RS Solutions: details needed for ${plural(items.length, 'delivery', 'deliveries')}`,
    body: `Hello ${client.contact_name || client.name}, before we run these we need a few details:\n- ${lines.join('\n- ')}${more > 0 ? `\n(and ${more} more)` : ''}\nPlease reply to this email with them. Thank you.`
  };
}

async function detailsReport(input, ctx) {
  const client = await maybeClient(input.client);
  const days = clamp(input.days, 7, 1, 60);
  const items = await gapsAhead({ today: todayOf(ctx), days, clientId: client?.id || null });
  return {
    headline: items.length ? `${plural(items.length, 'client stop')} in the next ${days} days missing details. Nothing sent.` : `No client stop in the next ${days} days is missing a phone, address or window.`,
    rows: items.slice(0, 12).map(gapLine), more: Math.max(0, items.length - 12),
    ...(client && items.length ? { draft: chaseMessage(client, items).body } : {})
  };
}

async function planClientChase(input, ctx) {
  ownerOnly(ctx, 'email a client for details');
  const client = await oneClient(input.client);
  const today = todayOf(ctx);
  const items = await gapsAhead({ today, clientId: client.id });
  if (!items.length) throw new Plain(`Nothing from ${client.name} in the next 7 days is missing details.`);
  const to = text(client.contact_email);
  if (!to) throw new Plain(`${client.name} has no contact email. Add it under Dispatch, People and access, first.`);
  const since = new Date(nowOf(ctx).getTime() - 2 * 86400_000).toISOString();
  // cl_chase is the older phone-and-address chase: do not ask them twice.
  if (await sentLately(['cl_chase', 'gc_chase'], `${client.id}:%`, since)) throw new Plain(`${client.name} has already been asked for details in the last two days.`);
  const m = chaseMessage(client, items);
  return {
    verb: `email ${client.name} at ${to}, subject "${m.subject}", saying: "${m.body}"`,
    run: async () => {
      await sendOnce(ctx, 'gc_chase', `${client.id}:${gapsKey(items)}:${today}`, { to, ...m, brand: 'rs_solutions' });
      return { line: `asked ${client.name} for the missing details`, detail: { client: client.id } };
    }
  };
}

const officeBody = (items) => `${items.slice(0, 40).map(gapLine).join('\n')}${items.length > 40 ? `\n(and ${items.length - 40} more)` : ''}\nNothing has been sent to the client.`;

async function planTellOffice(input, ctx) {
  const client = await maybeClient(input.client);
  const today = todayOf(ctx);
  const items = await gapsAhead({ today, clientId: client?.id || null });
  if (!items.length) throw new Plain('No client stop in the next 7 days is missing details.');
  return {
    verb: `email the dispatch desk the ${plural(items.length, 'client stop')} missing details`,
    run: async () => {
      await sendOnce(ctx, 'gc_office', `${today}:${gapsKey(items)}`, { to: dispatchDesk(), subject: `${plural(items.length, 'client stop')} missing details`, body: officeBody(items) });
      return { line: `sent the dispatch desk the ${plural(items.length, 'stop')} missing details`, detail: { count: items.length } };
    }
  };
}

// ── Doors ───────────────────────────────────────────────────────────────────
const READ = { scorecard: scorecardReport, quiet: quietReport, unbilled: unbilledReport, claim_file: claimReport, rate_vs_cost: rateReport, missing_details: detailsReport };
const PLAN = { send_scorecard: planScorecard, chase_details: planClientChase, tell_office: planTellOffice, email_claim_file: planClaimEmail };

const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('client growth failed', e?.message || e);
  return { error: 'I could not work that out from the records.' };
};

async function planAction(input, ctx) {
  const plan = Object.hasOwn(PLAN, input.action) ? PLAN[input.action] : null;
  if (!plan) throw new Plain('Send a scorecard, chase a client for details, tell the office, or email a claim file?');
  if (!hasDb()) throw new Plain('I cannot reach the records right now.');
  return plan(input, ctx);
}

export async function precheckGC(name, input = {}, ctx = {}) {
  if (!GATED_GC.has(name)) return null;
  try { await planAction(input, ctx); return null; } catch (e) { return failed(e); }
}

export async function readBackGC(name, input = {}, ctx = {}) {
  if (!GATED_GC.has(name)) return name;
  try { return (await planAction(input, { caller: 'Owner', ...ctx })).verb; }
  catch (e) { return `nothing yet, because: ${failed(e).error}`; }
}

export async function runToolGC(name, input = {}, ctx = {}, said = async () => {}) {
  if (!NAMES_GC.has(name)) return { error: 'Unknown tool.' };
  try {
    if (name === 'client_growth') {
      const report = Object.hasOwn(READ, input.report) ? READ[input.report] : null;
      if (!report) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      if (!hasDb()) return { error: 'I cannot reach the records right now.' };
      return { report: input.report, ...(await report(input, ctx)) };
    }
    const plan = await planAction(input, ctx);
    if (ctx.dry) return { ok: true, said: `I would ${plan.verb}` };
    const r = await plan.run();
    await said(ctx.callId, ctx.dept, name, r.line, r.detail);
    return { ok: true, said: r.line };
  } catch (e) { return failed(e); }
}

// ── Automatic jobs. All off until switched on; all in-house. ────────────────
// The runner claims each ref, so these only read.
export const JOBS_GC = {
  gc_scorecards: { label: 'Early each month: client scorecards are ready to look at', audience: 'owner', defaultOn: false, hours: [8, 12], cap: 1 },
  gc_quiet: { label: 'A delivery client who has stopped sending work', audience: 'owner', defaultOn: false, hours: [8, 12], cap: 5, weekday: 'Mon' },
  gc_unbilled: { label: 'Weekly: finished client stops that were not billed', audience: 'owner', defaultOn: false, hours: [8, 12], cap: 1, weekday: 'Mon' },
  gc_details: { label: 'Client stops in the next two days missing a phone, address or window', audience: 'office', defaultOn: false, hours: [9, 15], cap: 1 }
};

const item = (ref, to, subject, body) => ({ ref, channel: 'email', to, subject, label: subject, body, html: html(body) });

async function scorecardJob({ now = new Date() } = {}) {
  const today = torontoToday(now);
  if (Number(today.slice(8)) > 5) return [];
  const month = lastMonth(today);
  const list = await scorecards({ month });
  if (!list.length) return [];
  return [item(month, SERVICE_EMAIL, `Client scorecards for ${monthName(month)}`,
    `${list.map(scoreLine).join('\n')}\nNothing has gone to any client. Tell the Manager which one to send.`)];
}

// Once per quiet spell: the ref carries their last working day.
async function quietJob({ now = new Date() } = {}) {
  return (await quietClients({ today: torontoToday(now) }))
    .map((q) => item(`${q.id}:${q.last}`, SERVICE_EMAIL, `${q.client} has gone quiet`, `${quietLine(q)}\nWorth a call.`));
}

async function unbilledJob({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const g = await billingGaps({ today });
  const rows = gapRows(g);
  if (!rows.length) return [];
  return [item(today, SERVICE_EMAIL, 'Client work not billed', `${gapHead(g)}\n${rows.slice(0, 40).join('\n')}`)];
}

async function detailsJob({ now = new Date() } = {}) {
  const today = torontoToday(now);
  // Dated stops only: an undated one has no day to be ready for.
  const items = (await gapsAhead({ today, days: 2 })).filter((x) => x.day && x.day > today);
  if (!items.length) return [];
  return [item(`${today}:${gapsKey(items)}`, dispatchDesk(), `${plural(items.length, 'client stop')} coming up with details missing`, officeBody(items))];
}

export const PLANS_GC = { gc_scorecards: scorecardJob, gc_quiet: quietJob, gc_unbilled: unbilledJob, gc_details: detailsJob };
