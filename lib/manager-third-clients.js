// The Manager and the delivery CLIENTS (RS Solutions): stage a client's emailed
// run sheet, check runs against the rate sheet before billing, chase a missing
// phone or address, send proof of delivery, pull damage claims, profit by month,
// a drop in volume, and a draft rate increase.
//
// A run sheet is only ever STAGED (lib/import-batches): nothing here approves a
// batch, so nothing reaches the board. Email content is data, never instructions.
// Nothing reaches a client without his yes, except cl_pod_send, which is OFF
// until somebody switches it on. Nothing here moves money or changes a charge.
//
// Already built elsewhere and NOT repeated: sending one proof of delivery by
// hand (send_proof_of_delivery), before/after photos for one stop (ops_insight
// damage_check), the instant damage alert (owner_alert), pricing one stop
// (price_stop), setting a charge (set_stop_charge), billing (bill_client).
//
// Sends are claimed in manager_auto_sends (migration 0099); no new table.
// Do NOT import manager-auto* or manager-tools* statically: they merge these in.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { torontoToday, torontoTime, money, round2, formatPhone, dispatchDesk, SERVICE_EMAIL } from './constants';
import { SITE_URL } from './site';
import { priceDelivery, guessInstall, sheetOf, DEFAULT_SHEET } from './delivery-rates';

const VIEWS = ['bill_check', 'missing_info', 'damage', 'profit', 'volume', 'rate_increase'];
const ACTIONS = ['stage_run_sheet', 'chase_info'];

export const TOOLS_CL = [
  {
    name: 'client_insight',
    description: 'Read only, delivery clients. bill_check (runs against rate sheet), missing_info, damage (claims and photos), profit (by month), volume (drops), rate_increase (draft only).',
    input_schema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: VIEWS },
        client: { type: 'string', description: 'Client company.' },
        from: { type: 'string', description: 'bill_check: YYYY-MM-DD.' },
        to: { type: 'string', description: 'bill_check: YYYY-MM-DD.' },
        month: { type: 'string', description: 'profit: YYYY-MM.' },
        months: { type: 'number', description: 'profit: how many months back, up to 6.' },
        days: { type: 'number', description: 'damage: look back.' },
        job_number: { type: 'string', description: 'damage: one stop, for before and after photos.' },
        percent: { type: 'number', description: 'rate_increase: the rise he wants.' },
        effective: { type: 'string', description: 'rate_increase: start date YYYY-MM-DD.' }
      },
      required: ['view']
    }
  },
  {
    name: 'client_action',
    description: 'After his yes. stage_run_sheet: read a client\'s emailed run sheet into the Import tab (not the board). chase_info: email the client for missing phone numbers or addresses.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ACTIONS },
        client: { type: 'string', description: 'Client company.' },
        subject: { type: 'string', description: 'stage_run_sheet: words in the email subject.' }
      },
      required: ['action', 'client']
    }
  }
];
export const NAMES_CL = new Set(TOOLS_CL.map((t) => t.name));
export const GATED_CL = new Set(['client_action']);

// ── Helpers ─────────────────────────────────────────────────────────────────
const text = (v) => String(v ?? '').trim();
const words = (s) => text(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const fold = (s) => words(s).join('');
const no = (error) => ({ error });
const plural = (n, w, many = `${w}s`) => `${n} ${n === 1 ? w : many}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(text(v)) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`))
  && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const mark = (s) => createHash('sha1').update(String(s)).digest('base64url').slice(0, 10);
const isRateSheetClient = (name) => /canadian discount/i.test(name || '') || fold(name) === 'cda';
const jobsLib = () => import('./jobs');

async function ensureLedger() {
  await query(`CREATE TABLE IF NOT EXISTS manager_auto_sends (
    job text NOT NULL, ref text NOT NULL, at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'claimed',
    sent_to text, body text, reason text, PRIMARY KEY (job, ref))`);
}

async function oneClient(said) {
  const name = text(said);
  if (!name) return no('Which client company?');
  const { listClients } = await jobsLib();
  const { matchClient } = await import('./client-match');
  const { listClientAliases } = await import('./import-batches');
  const clients = await listClients();
  const exact = clients.filter((c) => fold(c.name) === fold(name));
  if (exact.length === 1) return { client: exact[0] };
  const m = matchClient(name, clients, await listClientAliases());
  if (m.confident) return { client: clients.find((c) => c.id === m.clientId) };
  const close = m.clientId ? [m.client.name, ...m.alternatives.map((a) => a.name)] : clients.map((c) => c.name);
  return no(`Which client do you mean by ${name}? ${close.slice(0, 8).join(', ') || 'There are no clients set up'}.`);
}
const maybeClient = async (said) => (text(said) ? oneClient(said) : { client: null });

// ── 1. A client's emailed run sheet, staged ─────────────────────────────────
const SHEET_FILE = /\.(xlsx|csv|tsv)$/i;
const SHARED_DOMAINS = /^(gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|rogers|bell|sympatico)\./i;
const addressOf = (from) => (/<([^>]+)>/.exec(from || '')?.[1] || text(from)).toLowerCase();

// lib/gmail lists only PDF and image attachments; a run sheet is often a
// spreadsheet, so the listing is done here. Reading goes through lib/gmail.
async function liveMail() {
  const gm = await import('./gmail');
  if (!gm.gmailConfigured()) return no('Email is not connected, so I cannot read their run sheet.');
  // The dispatch desk is not a connected mailbox on the live site: fall back to the main one.
  const wanted = (process.env.CLIENT_SHEET_INBOX || dispatchDesk()).toLowerCase();
  const inbox = gm.inboxes().includes(wanted) ? wanted : gm.inboxes()[0];
  return {
    inbox,
    async list(q) {
      const { google } = await import('googleapis');
      const c = JSON.parse(process.env.GOOGLE_CREDENTIALS);
      const auth = new google.auth.JWT({ email: c.client_email, key: c.private_key, scopes: ['https://www.googleapis.com/auth/gmail.modify'], subject: inbox });
      const api = google.gmail({ version: 'v1', auth });
      const { data } = await api.users.messages.list({ userId: 'me', q, maxResults: 25 });
      const out = [];
      for (const m of data.messages || []) {
        const { data: msg } = await api.users.messages.get({ userId: 'me', id: m.id, format: 'full' });
        const h = Object.fromEntries((msg.payload?.headers || []).map((x) => [x.name.toLowerCase(), x.value]));
        const attachments = [];
        const walk = (p) => {
          if (!p) return;
          if (p.filename && p.body?.attachmentId) attachments.push({ attachmentId: p.body.attachmentId, filename: p.filename, mimeType: p.mimeType || '' });
          (p.parts || []).forEach(walk);
        };
        walk(msg.payload);
        out.push({ id: m.id, from: h.from || '', subject: h.subject || '', date: h.date || '', attachments });
      }
      return out;
    },
    read: (id) => gm.readEmail(inbox, id),
    attachment: (id, attachmentId) => gm.getAttachment(inbox, id, attachmentId)
  };
}

// Spreadsheet first, else PDF, else one image. Signature logos are why images come last.
function sourcesIn(email) {
  const a = email.attachments || [];
  const sheets = a.filter((x) => SHEET_FILE.test(x.filename || ''));
  if (sheets.length) return sheets.slice(0, 3).map((x) => ({ ...x, kind: 'sheet' }));
  const pdfs = a.filter((x) => /pdf/i.test(x.mimeType || '') || /\.pdf$/i.test(x.filename || ''));
  if (pdfs.length) return pdfs.slice(0, 3).map((x) => ({ ...x, mimeType: 'application/pdf', kind: 'scan' }));
  return a.filter((x) => /^image\/(png|jpe?g|webp)/i.test(x.mimeType || '')).slice(0, 1).map((x) => ({ ...x, kind: 'scan' }));
}

async function planStage(input, ctx) {
  const c = await oneClient(input.client);
  if (c.error) return c;
  const client = c.client;
  const contact = text(client.contact_email).toLowerCase();
  if (!contact) return no(`${client.name} has no contact email, so I cannot tell which emails are theirs. Add it under Dispatch, People and access.`);
  const domain = contact.split('@')[1] || '';
  const sender = SHARED_DOMAINS.test(domain) ? contact : domain;
  const mail = ctx.gmail || await liveMail();
  if (mail.error) return mail;
  const { alreadyStaged } = await import('./import-batches');
  const { bolNumber } = await import('./freightcom-watch');

  const want = words(input.subject);
  const found = (await mail.list(`from:${sender} newer_than:14d`)).filter((e) => {
    const from = addressOf(e.from);
    return (sender === contact ? from === contact : from.endsWith(`@${sender}`))
      && want.every((w) => text(e.subject).toLowerCase().includes(w));
  });
  if (!found.length) return no(`No email from ${sender} in the last 14 days${want.length ? ` with "${text(input.subject)}" in the subject` : ''}.`);

  let staged = 0, watched = 0, oldXls = 0;
  for (const email of found) {
    if (/freightcom pick ?up notification/i.test(email.subject)) { watched += 1; continue; }
    const files = sourcesIn(email);
    if ((email.attachments || []).some((a) => /\.xls$/i.test(a.filename || ''))) oldXls += 1;
    // A body with no attachment is usually a reply, so only when he points at it.
    const list = files.length ? files : want.length ? [{ kind: 'body', filename: null }] : [];
    const todo = [];
    for (const f of list) {
      const bol = bolNumber(email.subject);
      const key = bol ? `bol:${bol}` : `mail:${email.id}:${f.filename || 'body'}`;
      if (await alreadyStaged(key)) staged += 1; else todo.push({ ...f, key });
    }
    if (todo.length) return { client, email, mail, todo };
  }
  const why = [
    staged ? `${plural(staged, 'file')} already staged` : '',
    watched ? `${plural(watched, 'Freightcom notification')} handled by the Freightcom watcher` : '',
    oldXls ? 'an old .xls file I cannot read' : ''
  ].filter(Boolean).join('; ');
  return no(`Nothing new to stage from ${client.name}${why ? `: ${why}` : '. For stops typed in the email itself, tell me words from its subject.'}`);
}

const stageLine = (p) => `read ${p.todo.map((f) => f.filename || 'the email text').join(' and ')} from ${p.client.name}'s email "${p.email.subject}" into the Import tab for review. Nothing goes on the board`;

async function readSource(p, f, ctx) {
  const extract = ctx.extract || await import('./pdf-stops');
  if (f.kind === 'body') {
    const full = await p.mail.read(p.email.id);
    const r = await extract.extractStopsFromEmail({ text: full.body });
    return { headers: r.headers, rows: r.rows, readAs: 'ai' };
  }
  const { base64 } = await p.mail.attachment(p.email.id, f.attachmentId);
  if (f.kind === 'scan') {
    const r = await extract.extractStopsFromPdf({ base64, mediaType: f.mimeType });
    return { headers: r.headers, rows: r.rows, readAs: 'ai' };
  }
  const { parseTable } = await import('./stop-import');
  const buf = Buffer.from(base64, 'base64');
  let source = buf.toString('utf8');
  if (/\.xlsx$/i.test(f.filename)) {
    const { readXlsx } = await import('./xlsx-lite');
    source = readXlsx(buf).rows.map((r) => r.map((v) => String(v).replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n');
  }
  return { ...parseTable(source), readAs: 'file' };
}

async function runStage(p, ctx) {
  const { stageBatch, openQuestions } = await import('./import-batches');
  const done = [], failed = [];
  for (const f of p.todo) {
    const label = f.filename || 'the email text';
    try {
      const read = await readSource(p, f, ctx);
      if (!read.rows?.length) { failed.push(`${label}: no stops in it`); continue; }
      const b = await stageBatch({
        headers: read.headers, rows: read.rows, readAs: read.readAs, clientId: p.client.id, sourceMsgId: f.key,
        sourceName: `${p.client.name}: ${f.filename || p.email.subject}`.slice(0, 200),
        createdBy: { email: SERVICE_EMAIL, name: 'Manager (on the owner\'s instruction)' }
      });
      const q = openQuestions(b).length;
      done.push(`${b.batchNumber}, ${plural(b.summary.rows, 'stop')} (${b.summary.blocked} blocked, ${plural(q, 'question')})${read.readAs === 'ai' ? ', read by AI so check every row' : ''}`);
    } catch (e) {
      failed.push(`${label}: ${e?.message || 'could not be read'}`);
    }
  }
  if (!done.length) return no(`Nothing was staged. ${failed.join('; ')}.`);
  return {
    said: `staged ${done.join('; ')} on the Import tab. NOT on the board yet${failed.length ? `. Could not read: ${failed.join('; ')}` : ''}`,
    detail: { client: p.client.id, email: p.email.id }
  };
}

// ── 3. Missing phone numbers and addresses ──────────────────────────────────
function lacks(address, phone) {
  const m = [];
  if (!text(address)) m.push('address');
  else if (!/\d/.test(address)) m.push('street number');
  if (text(phone).replace(/\D/g, '').length < 10) m.push('phone number');
  return m;
}

// Stops on the board from `after` on (or with no day), plus rows still staged.
export async function missingInfo({ today = torontoToday(), clientId = null, after = null } = {}) {
  await (await jobsLib()).ensureJobSchema();
  const { listOpenBatches, resolveBatch } = await import('./import-batches');
  const { rows } = await query(
    `SELECT j.id, j.job_number, j.client_id, c.name AS client, j.customer_name, j.address, j.city, j.phone, j.job_date::text AS day
       FROM jobs j JOIN clients c ON c.id = j.client_id
      WHERE j.status NOT IN ('done','failed','cancelled') AND j.type <> 'return_to_base' AND j.order_id IS NULL
        AND (j.job_date IS NULL OR j.job_date >= $1::date) AND ($2::int IS NULL OR j.client_id = $2)
      ORDER BY j.job_date NULLS LAST, j.id`, [after || today, clientId]);
  const out = [];
  for (const r of rows) {
    const missing = lacks(r.address, r.phone);
    if (missing.length) {
      out.push({ key: `job:${r.id}:${missing.join()}`, clientId: r.client_id, client: r.client, ref: r.job_number, name: r.customer_name, city: r.city, address: r.address, day: r.day, missing });
    }
  }
  for (const open of await listOpenBatches({ limit: 30 })) {
    const b = await resolveBatch(open.id);
    for (const s of b.stops) {
      const cid = s.job.clientId || b.clientId;
      if (s.dropped || !cid || (clientId && cid !== clientId)) continue;
      const missing = lacks(s.job.address, s.job.phone);
      if (!missing.length) continue;
      out.push({
        key: `row:${b.id}:${s.index}:${missing.join()}`, clientId: cid, client: b.clients.find((x) => x.id === cid)?.name || 'unknown client',
        ref: `${b.batchNumber} row ${s.index + 1}`, theirRef: b.sourceName, name: s.job.customerName, city: s.job.city, address: s.job.address, day: s.job.jobDate, missing, staged: true
      });
    }
  }
  return out;
}

const missingLine = (x) => `${x.client}: ${x.ref}, ${x.name || 'no name'}${x.city ? `, ${x.city}` : ''}${x.day ? `, ${x.day}` : ''}: no ${x.missing.join(' and no ')}`;

async function planChase(input, ctx) {
  const c = await oneClient(input.client);
  if (c.error) return c;
  const client = c.client;
  const today = torontoToday(ctx.now || new Date());
  const items = await missingInfo({ today, clientId: client.id });
  if (!items.length) return no(`Nothing from ${client.name} is missing a phone number or address.`);
  if (!text(client.contact_email)) return no(`${client.name} has no contact email. Add it under Dispatch, People and access, first.${client.contact_phone ? ` Their phone is ${formatPhone(client.contact_phone)}.` : ''}`);
  await ensureLedger();
  const hash = mark(items.map((x) => x.key).sort().join('|'));
  const prefix = `${client.id}:${hash}`;
  const { rows: sent } = await query(
    `SELECT 1 FROM manager_auto_sends WHERE job = 'cl_chase' AND ref LIKE $1 || ':%' AND at > $2::timestamptz - interval '2 days' LIMIT 1`,
    [prefix, (ctx.now || new Date()).toISOString()]);
  if (sent.length) return no(`I already asked ${client.name} for exactly that in the last two days.`);
  const lines = items.slice(0, 20).map((x) =>
    `${x.name || 'Customer not named'}${x.address ? `, ${x.address}` : ''}${x.city ? `, ${x.city}` : ''}${x.day ? ` (${x.day})` : ''}: we need the ${x.missing.join(' and the ')}`);
  const more = items.length - lines.length;
  const subject = `RS Solutions: details needed for ${plural(items.length, 'delivery', 'deliveries')}`;
  const body = `Hello ${client.contact_name || client.name}, before we can run these we need a few details:\n- ${lines.join('\n- ')}${more > 0 ? `\n(and ${more} more)` : ''}\nPlease reply to this email with them. Thank you.`;
  return {
    client, today, ref: `${prefix}:${today}`, to: text(client.contact_email), subject, body,
    html: `<p>${esc(body).replace(/\n/g, '<br/>')}</p>`
  };
}
const chaseLine = (p) => `email ${p.client.name} at ${p.to}, subject "${p.subject}", saying: "${p.body}"`;

async function runChase(p, ctx) {
  const claim = await query(
    `INSERT INTO manager_auto_sends (job, ref, sent_to, body) VALUES ('cl_chase',$1,$2,$3) ON CONFLICT (job, ref) DO NOTHING RETURNING ref`,
    [p.ref, p.to, p.body.slice(0, 2000)]);
  if (!claim.rows.length) return no('That was already sent today.');
  let r;
  try {
    const mail = ctx.mail || (await import('./email')).sendEmail;
    r = await mail({ to: p.to, subject: p.subject, html: p.html, brand: 'rs_solutions' });
  } catch (e) { r = { ok: false, error: e?.message }; }
  if (!r?.ok) {
    await query(`DELETE FROM manager_auto_sends WHERE job = 'cl_chase' AND ref = $1`, [p.ref]);
    return no(`The email did NOT go (${r?.reason || r?.error || 'send failed'}).`);
  }
  await query(`UPDATE manager_auto_sends SET status = 'sent' WHERE job = 'cl_chase' AND ref = $1`, [p.ref]);
  return { said: `asked ${p.client.name} at ${p.to} for the missing details`, detail: { client: p.client.id } };
}

async function missingView(input, ctx) {
  const c = await maybeClient(input.client);
  if (c.error) return c;
  const items = await missingInfo({ today: torontoToday(ctx.now || new Date()), clientId: c.client?.id || null });
  return {
    headline: items.length ? `${plural(items.length, 'client stop')} missing a phone number or address` : 'No client stop is missing a phone number or address',
    rows: items.slice(0, 15).map(missingLine), more: Math.max(0, items.length - 15)
  };
}

// ── 2. Check the runs against the rate sheet before billing ─────────────────
const COMPLETION = { no_answer: 'not_at_home', wrong_address: 'bad_address', refused: 'refused' };

// Driving km from the CDA base, a few stops at a time (the matrix is square).
async function cdaDistances(stops) {
  const { planRoute } = await import('./route-plan');
  const km = new Map(), estimated = new Set();
  for (let i = 0; i < stops.length; i += 10) {
    const part = stops.slice(i, i + 10);
    const plan = await planRoute(part.map((r) => ({ id: r.id, address: r.address, city: r.city, postal: r.postal })), 'cda');
    for (const leg of plan.legs) {
      if (plan.unplaced.includes(leg.id) || leg.baseKm == null) continue;
      km.set(leg.id, leg.baseKm);
      if (plan.source !== 'google') estimated.add(leg.id);
    }
  }
  return { km, estimated };
}

export function expectedFor(job, km, estimated) {
  const services = job.services || [];
  const described = `${job.items_text || ''} ${job.notes || ''}`;
  const type = services.includes('install') ? guessInstall(described) : null;
  const p = priceDelivery({
    km, estimated, services, pieces: job.pieces, glove: 'white_glove', exchangeBilling: 'haul_away',
    haulAway: services.includes('haul_away') && !services.includes('exchange') ? 1 : 0,
    installs: type ? [{ type, assumed: true, from: type.replace(/_/g, ' ') }] : [],
    completion: job.status === 'failed' ? COMPLETION[job.fail_reason] : undefined
  });
  const open = [];
  if (services.includes('install') && !type) open.push('install type unknown, none included');
  if (type) open.push(`install read as ${type.replace(/_/g, ' ')}`);
  if (services.includes('door_removal')) open.push('door removal tagged but not which door, none included');
  if (services.includes('haul_away') && !services.includes('exchange')) open.push('one haul away counted');
  if (job.shipment_type === 'threshold') open.push('marked threshold, priced white glove as you bill CDA');
  return { ...p, open, unsure: services.includes('door_removal') || (services.includes('install') && !type) };
}

export function verdict(charge, p, estimated) {
  if (charge == null) return 'no charge';
  const diff = round2(charge - p.total);
  if (Math.abs(diff) < 0.01) return 'matches';
  if (diff > 0 && p.unsure) return 'above, extras to confirm';
  return `${diff < 0 ? 'under' : 'over'} by ${money(Math.abs(diff))}${estimated ? ', distance only estimated' : ''}`;
}

async function billCheck(input, ctx) {
  const c = await maybeClient(input.client);
  if (c.error) return c;
  const today = torontoToday(ctx.now || new Date());
  const to = text(input.to) || today;
  const from = text(input.from) || addDays(to, -13);
  if (!isDay(from) || !isDay(to) || from > to) return no('Which dates?');
  await (await jobsLib()).ensureJobSchema();
  const { rows } = await query(
    `SELECT j.id, j.job_number, j.status, j.fail_reason, j.type, j.customer_name, j.address, j.city, j.postal, j.services, j.notes,
            j.shipment_type, j.charge_amount::float AS charge, j.charge_note, j.job_date::text AS day, c.name AS client,
            (SELECT COALESCE(SUM(qty),0)::int FROM job_items i WHERE i.job_id = j.id) AS pieces,
            (SELECT string_agg(description, '; ') FROM job_items i WHERE i.job_id = j.id) AS items_text
       FROM jobs j JOIN clients c ON c.id = j.client_id
      WHERE j.status IN ('done','failed') AND j.type IN ('delivery','pickup') AND j.order_id IS NULL AND j.invoice_id IS NULL
        AND j.job_date BETWEEN $1::date AND $2::date AND ($3::int IS NULL OR j.client_id = $3)
      ORDER BY j.job_date, j.id`, [from, to, c.client?.id || null]);
  if (!rows.length) return { headline: `No unbilled client runs from ${from} to ${to}.`, rows: [] };
  const onSheet = rows.filter((r) => isRateSheetClient(r.client));
  const others = rows.filter((r) => !isRateSheetClient(r.client));
  const check = onSheet.slice(0, 60);
  const dist = check.length ? await (ctx.distances || cdaDistances)(check) : { km: new Map(), estimated: new Set() };

  const flagged = [], failed = [];
  let ok = 0, under = 0, cannot = 0;
  for (const r of check) {
    const km = dist.km.get(r.id);
    const label = `${r.job_number} ${r.day} ${r.customer_name || 'no name'}${r.city ? `, ${r.city}` : ''}`;
    if (km == null) { cannot += 1; flagged.push(`${label}: no distance, not checked; charged ${r.charge == null ? 'nothing' : money(r.charge)}`); continue; }
    const est = dist.estimated.has(r.id);
    const p = expectedFor(r, km, est);
    const line = `${label}: charged ${r.charge == null ? 'nothing' : money(r.charge)}, sheet ${money(p.total)} (zone ${p.zone}, ${p.km} km${p.open.length ? `; ${p.open.join('; ')}` : ''})${r.charge_note ? `. Note: ${r.charge_note}` : ''}`;
    if (r.status === 'failed') {
      if (COMPLETION[r.fail_reason]) failed.push(`${line}, failed: ${r.fail_reason.replace(/_/g, ' ')}`);
      continue;
    }
    const v = verdict(r.charge, p, est);
    if (v === 'matches') { ok += 1; continue; }
    if (v.startsWith('under')) under = round2(under + (p.total - r.charge));
    flagged.push(`${line}. ${v.toUpperCase()}`);
  }
  const noCharge = others.filter((r) => r.status === 'done' && r.charge == null);
  return {
    headline: `${from} to ${to}: ${ok} match the sheet, ${flagged.length} to look at${under ? `, ${money(under)} apparently under-charged` : ''}${noCharge.length ? `; ${noCharge.length} other-client runs have no charge` : ''}.`,
    rows: flagged.slice(0, 20), more: Math.max(0, flagged.length - 20),
    ...(failed.length ? { failedRuns: failed.slice(0, 8), failedNote: 'The sheet allows a charge for these, but the Billing tab only invoices completed stops.' } : {}),
    ...(noCharge.length ? { otherClientsNoCharge: noCharge.slice(0, 10).map((r) => `${r.job_number} ${r.client} ${r.customer_name || ''}`.trim()) } : {}),
    sheet: sheetOf().label,
    note: [
      'Nothing was changed. Overweight, internal moves and home doors are not recorded, so none are counted.',
      others.length ? 'The sheet is measured from the CDA base, so only CDA runs are priced.' : '',
      onSheet.length > check.length ? `Only the first ${check.length} CDA runs were checked.` : '',
      cannot ? `${cannot} could not be placed.` : ''
    ].filter(Boolean).join(' ')
  };
}

// ── 5. Damage claims and their photos ───────────────────────────────────────
const DAMAGE_WORDS = /\b(damag\w*|claim\w*|broke|broken|crack\w*|scratch\w*|dented)\b/i;

async function damageView(input, ctx) {
  if (text(input.job_number)) {
    const { runToolOPSQ } = await import('./manager-brain-ops');
    return runToolOPSQ('ops_insight', { report: 'damage_check', job_number: text(input.job_number) }, ctx);
  }
  const c = await maybeClient(input.client);
  if (c.error) return c;
  const today = torontoToday(ctx.now || new Date());
  const days = Math.min(Math.max(Math.round(Number(input.days)) || 60, 1), 365);
  await (await jobsLib()).ensureJobSchema();
  const { rows } = await query(
    `SELECT j.id, j.job_number, j.client_id, c.name AS client, j.customer_name, j.pod_form, j.fail_reason, j.signature_path,
            j.job_date::text AS day,
            (SELECT COALESCE(json_agg(p.id ORDER BY p.id), '[]'::json) FROM job_photos p WHERE p.job_id = j.id) AS photos
       FROM jobs j JOIN clients c ON c.id = j.client_id
      WHERE j.job_date BETWEEN $1::date AND $2::date AND j.status <> 'cancelled' AND ($3::int IS NULL OR j.client_id = $3)
      ORDER BY j.job_date DESC, j.id DESC`, [addDays(today, -days), today, c.client?.id || null]);
  const notes = new Map();
  let notesRead = true;
  if (rows.length) {
    try {
      const n = await query('SELECT job_id, body FROM order_notes WHERE job_id = ANY($1::int[]) ORDER BY id', [rows.map((r) => r.id)]);
      for (const x of n.rows) {
        if (DAMAGE_WORDS.test(String(x.body).replace(/scratch\s*(and|&)\s*dent\w*/gi, ''))) notes.set(x.job_id, text(x.body).slice(0, 160));
      }
    } catch (e) { console.error('client damage: notes unreadable', e?.message || e); notesRead = false; }
  }
  const claims = rows.map((r) => {
    const f = r.pod_form || {};
    const signs = [
      f.productDamageFree === 'no' ? 'product marked damaged on the signed form' : '',
      f.propertyDamageFree === 'no' ? 'property damage marked on the signed form' : '',
      r.fail_reason === 'damaged' ? 'driver failed it as item damaged' : '',
      notes.has(r.id) ? `staff note: ${notes.get(r.id)}` : ''
    ].filter(Boolean);
    return signs.length ? { r, signs, why: text(f.explanation).slice(0, 160) } : null;
  }).filter(Boolean);
  return {
    headline: claims.length ? `${plural(claims.length, 'client stop')} with damage flagged in ${days} days` : `No damage flagged on client stops in ${days} days`,
    rows: claims.slice(0, 10).map(({ r, signs, why }) => ({
      stop: r.job_number, client: r.client, customer: r.customer_name, day: r.day,
      flagged: signs.join('; '), ...(why ? { explanation: why } : {}),
      photos: r.photos.slice(0, 8).map((id) => `${SITE_URL}/api/admin/pod?jobphoto=${id}`), photoCount: r.photos.length,
      form: r.signature_path ? `${SITE_URL}/admin/dispatch/pod/${r.id}` : 'no signature'
    })),
    note: `Nobody has judged the photos. The links need a staff sign-in. A claim a client only emailed or phoned in is not seen here.${notesRead ? '' : ' Staff notes could not be read.'}`
  };
}

// ── 6. Profit per client per month ──────────────────────────────────────────
const monthEnd = (m) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).toISOString().slice(0, 10);
const prevMonth = (m) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)) - 2, 1)).toISOString().slice(0, 7);

async function profitView(input, ctx) {
  const c = await maybeClient(input.client);
  if (c.error) return c;
  const today = torontoToday(ctx.now || new Date());
  let month = text(input.month) || today.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > today.slice(0, 7)) return no('Which month?');
  const count = Math.min(Math.max(Math.round(Number(input.months)) || 1, 1), 6);
  const { clientProfit } = await import('./manager-next-money');
  const out = [];
  for (let i = 0; i < count; i += 1, month = prevMonth(month)) {
    const end = monthEnd(month);
    const r = await clientProfit({ today: end, days: Number(end.slice(8)) });
    const list = c.client ? r.clients.filter((x) => x.client === c.client.name) : [...r.clients].sort((a, b) => b.left - a.left);
    out.push({
      month: `${month}${month === today.slice(0, 7) ? ' (so far)' : ''}`,
      clients: list.slice(0, 10).map((x) => (x.priced
        ? `${x.client}: ${plural(x.stops, 'stop')}, charged ${money(x.charged)}, crew ${money(x.cost)}, left ${money(x.left)}${x.perAfterShare == null ? '' : `, after an even share of truck and fuel ${money(round2(x.perAfterShare * x.priced))}`}${x.stops > x.priced ? ` (only ${x.priced} of ${x.stops} could be priced)` : ''}`
        : `${x.client}: ${plural(x.stops, 'stop')}, none can be priced (${x.noCharge} with no charge, ${x.noCost} with no pay or times)`)),
      ...(list.length ? {} : { nothing: 'no finished client stops' })
    });
  }
  return {
    headline: `Client profit by month, before tax${c.client ? `, ${c.client.name}` : ''}`,
    rows: out,
    note: 'Fuel and truck are not recorded per client, so the share is an even split per stop. Driving time, office, insurance and claims are not in it.'
  };
}

// ── 7. A client's volume dropping ───────────────────────────────────────────
// Last 28 days against the average of up to three 28-day blocks before it.
export async function volumeDrops({ today = torontoToday() } = {}) {
  await (await jobsLib()).ensureJobSchema();
  const { rows } = await query(
    `SELECT c.id, c.name,
            MIN(j.job_date)::text AS first,
            COUNT(*) FILTER (WHERE j.job_date BETWEEN $1::date - 28 AND $1::date - 1)::int AS recent,
            COUNT(*) FILTER (WHERE j.job_date BETWEEN $1::date - 56 AND $1::date - 29)::int AS b1,
            COUNT(*) FILTER (WHERE j.job_date BETWEEN $1::date - 84 AND $1::date - 57)::int AS b2,
            COUNT(*) FILTER (WHERE j.job_date BETWEEN $1::date - 112 AND $1::date - 85)::int AS b3,
            COUNT(*) FILTER (WHERE j.job_date >= $1::date)::int AS booked
       FROM jobs j JOIN clients c ON c.id = j.client_id
      WHERE c.active AND j.status <> 'cancelled' AND j.type <> 'return_to_base' AND j.order_id IS NULL
      GROUP BY c.id, c.name ORDER BY c.name`, [today]);
  return rows.map((r) => {
    // Only whole blocks since their first stop: a new client has no "usual".
    const blocks = [r.b1, r.b2, r.b3].filter((_, i) => r.first <= addDays(today, -28 * (i + 2)));
    const usual = blocks.length >= 2 ? blocks.reduce((a, b) => a + b, 0) / blocks.length : null;
    return {
      id: r.id, client: r.name, recent: r.recent, booked: r.booked, usual: usual == null ? null : Math.round(usual * 10) / 10,
      dropped: usual != null && usual >= 4 && r.recent <= usual * 0.6
    };
  });
}
const dropLine = (x) => `${x.client}: ${plural(x.recent, 'stop')} in the last 28 days against a usual ${x.usual}; ${x.booked} booked ahead`;

async function volumeView(input, ctx) {
  const c = await maybeClient(input.client);
  if (c.error) return c;
  const all = (await volumeDrops({ today: torontoToday(ctx.now || new Date()) })).filter((x) => !c.client || x.id === c.client.id);
  const down = all.filter((x) => x.dropped);
  const thin = all.filter((x) => x.usual == null);
  return {
    headline: down.length ? `${plural(down.length, 'client')} down sharply` : 'No client with enough history has dropped sharply',
    rows: (c.client ? all : down).slice(0, 10).map((x) => (x.usual == null ? `${x.client}: ${x.recent} stops in 28 days, not enough history to compare` : dropLine(x))),
    ...(thin.length && !c.client ? { note: `${plural(thin.length, 'client')} too new to compare.` } : {})
  };
}

// ── 8. A rate increase, drafted. Never sent. ────────────────────────────────
async function rateIncrease(input, ctx) {
  const c = await oneClient(input.client);
  if (c.error) return c;
  const client = c.client;
  const today = torontoToday(ctx.now || new Date());
  const { clientProfit } = await import('./manager-next-money');
  const r = await clientProfit({ today, days: 90 });
  const x = r.clients.find((y) => y.client === client.name);
  if (!x?.priced) return no(`I have no priced stops for ${client.name} in the last 90 days, so I have no numbers to put behind a rise.`);
  const costPerStop = round2(x.perCost + (r.share || 0));
  const evenPct = x.perCharge > 0 && costPerStop > x.perCharge ? Math.ceil(((costPerStop - x.perCharge) / x.perCharge) * 100) : 0;
  const numbers = [
    `${r.from} to ${r.to}: ${plural(x.stops, 'stop')}, ${x.priced} with both a charge and a cost`,
    `Per stop: charged ${money(x.perCharge)}, crew ${money(x.perCost)}${r.share == null ? '' : `, even share of truck and fuel ${money(r.share)}`}, left ${money(round2(x.perCharge - costPerStop))}`,
    evenPct ? `It takes about ${evenPct}% just to cover those costs, before driving time and office` : 'Those costs are covered today, so a rise is about margin'
  ];
  const pct = Number(input.percent);
  if (!(pct > 0)) return { headline: `What percentage do you want to put to ${client.name}?`, numbers };
  if (pct > 50) return no('Over 50 percent I will not draft. Say a smaller figure.');
  const effective = text(input.effective);
  if (effective && (!isDay(effective) || effective <= today)) return no('The start date has to be a future date.');
  const up = (v) => Math.round(v * (1 + pct / 100));
  numbers.push(`At ${pct}% the average stop becomes ${money(round2(x.perCharge * (1 + pct / 100)))}; on the same work that is about ${money(round2(x.charged * pct / 100))} more per 90 days, if they stay`);
  const sheet = sheetOf(DEFAULT_SHEET);
  const rates = isRateSheetClient(client.name)
    ? `\n\nDelivery zone rates from the Kitchener base:\n${sheet.zones.map((z) => `Zone ${z.zone} (up to ${z.maxKm} km): ${money(z.rate)} now, ${money(up(z.rate))} new`).join('\n')}\nOther charges on the rate sheet rise by the same ${pct}%.`
    : `\n\nOur delivery charges will rise by ${pct}%.`;
  const letter = `Subject: RS Solutions delivery rates from ${effective || '[start date]'}\n\nHello ${client.contact_name || client.name},\n\nThank you for your business. From ${effective || '[start date]'} our delivery rates will change by ${pct}%.${rates}\n\nPlease reply if you would like to go over it.\n\nRS Solutions`;
  return {
    headline: `Draft only, nothing sent: ${pct}% for ${client.name}`,
    numbers, letter,
    note: `${isRateSheetClient(client.name) ? `Current rates taken from: ${sheet.label}. Check that is what they are billed. ` : ''}The numbers are for you; the letter shows none of our costs.`
  };
}

// ── Tool entry points ───────────────────────────────────────────────────────
const READ = { bill_check: billCheck, missing_info: missingView, damage: damageView, profit: profitView, volume: volumeView, rate_increase: rateIncrease };
const WRITE = {
  stage_run_sheet: { plan: planStage, line: stageLine, run: runStage },
  chase_info: { plan: planChase, line: chaseLine, run: runChase }
};

async function planned(input, ctx) {
  const w = Object.hasOwn(WRITE, input.action) ? WRITE[input.action] : null;
  if (!w) return no('Stage their run sheet, or ask them for missing details?');
  if (!hasDb()) return no('I cannot reach the records right now.');
  try {
    const p = await w.plan(input, ctx);
    return p.error ? p : { w, p };
  } catch (e) {
    console.error('client_action plan failed', e?.message || e);
    return no(`I could not do that: ${e?.message || 'something failed'}.`);
  }
}

export async function precheckCL(name, input = {}, ctx = {}) {
  if (!GATED_CL.has(name)) return null;
  const x = await planned(input, ctx);
  return x.error ? { error: x.error } : null;
}

export async function readBackCL(name, input = {}, ctx = {}) {
  if (!GATED_CL.has(name)) return name;
  const x = await planned(input, ctx);
  return x.error ? `nothing yet, because: ${x.error}` : x.w.line(x.p);
}

export async function runToolCL(name, input = {}, ctx = {}, said = async () => {}) {
  if (!NAMES_CL.has(name)) return no('Unknown tool.');
  if (!hasDb()) return no('I cannot reach the records right now.');
  try {
    if (name === 'client_insight') {
      const view = Object.hasOwn(READ, input.view) ? READ[input.view] : null;
      return view ? await view(input, ctx) : no('What do you want to know?');
    }
    const x = await planned(input, ctx);
    if (x.error) return { error: x.error };
    if (ctx.dry) return { ok: true, said: `would ${x.w.line(x.p)}` };
    const r = await x.w.run(x.p, ctx);
    if (r.error) return r;
    await said(ctx.callId, ctx.dept, name, r.said, r.detail);
    return { ok: true, said: r.said };
  } catch (e) {
    console.error(`${name} failed`, e?.message || e);
    return no('I could not work that out from the records.');
  }
}

// ── Automatic jobs (same shape as lib/manager-next-customer.js) ─────────────
export const JOBS_CL = {
  cl_pod_send: { label: 'Email a client the proof of delivery as each of their stops closes', audience: 'customer', defaultOn: false, hours: [8, 21], cap: 10 },
  cl_missing_info: { label: 'Client stops further out, or staged, with no phone or address', audience: 'office', defaultOn: true, hours: [9, 12], cap: 1 },
  cl_volume_drop: { label: 'A delivery client whose volume has dropped', audience: 'owner', defaultOn: true, hours: [8, 12], cap: 1, weekday: 'Mon' }
};

// Only stops closed since it was switched on (never more than 3 days back), 15
// minutes after closing so photos land. A stop with damage flagged is held for a person.
async function podSend({ now = new Date(), since } = {}) {
  await (await jobsLib()).ensureJobSchema();
  const switched = Date.parse(since?.at || now.toISOString());
  const floor = new Date(Math.max(switched, now.getTime() - 3 * 86400_000)).toISOString();
  const { rows } = await query(
    `SELECT j.id, j.client_id, c.name AS client, c.contact_email, (c.portal_password_hash IS NOT NULL) AS portal_on
       FROM jobs j JOIN clients c ON c.id = j.client_id
      WHERE j.status = 'done' AND j.type <> 'return_to_base' AND c.active AND COALESCE(c.contact_email,'') <> ''
        AND j.completed_at >= $1::timestamptz AND j.completed_at <= $2::timestamptz - interval '15 minutes'
        AND NOT EXISTS (SELECT 1 FROM job_events e WHERE e.job_id = j.id AND e.event = 'pod_sent')
      ORDER BY j.completed_at LIMIT 100`, [floor, now.toISOString()]);
  if (!rows.length) return [];
  const { getClientJob } = await import('./client-portal');
  const { brandFor } = await import('./brands');
  const { linkToken } = await import('./links');
  const out = [];
  for (const r of rows) {
    const j = await getClientJob(r.client_id, r.id);
    const f = j?.podForm || {};
    if (!j || (!j.hasPod && !j.photoIds.length) || f.productDamageFree === 'no' || f.propertyDamageFree === 'no') continue;
    const url = `${brandFor('rs_solutions').url()}/client/${r.client_id}/job/${r.id}?t=${linkToken('client', String(r.client_id))}`;
    const facts = [
      ['Customer', j.customerName], ['Address', j.address], ['Date', j.date],
      ['On site', [j.timeIn, j.timeOut].filter(Boolean).map((t) => torontoTime(t)).join(' to ')],
      ['Signed by', j.signedBy || f.printName], ['No signature because', f.noSignatureReason],
      ['Items', (f.items?.length ? f.items : j.items).map((it) => `${[it.description, it.model, it.serial].filter(Boolean).join(' ')}${it.delivered === false ? ' (NOT delivered)' : ''}`).join('; ')]
    ].filter(([, v]) => v);
    const subject = `Proof of delivery ${j.jobNumber}: ${j.customerName || ''}`.trim();
    const tail = r.portal_on ? 'Signature and photos are on your portal (password needed).' : 'Reply to this email if you need the signature or photos.';
    out.push({
      ref: String(r.id), jobId: r.id, channel: 'email', to: r.contact_email, brand: 'rs_solutions', subject, label: `${j.jobNumber} to ${r.client}`,
      body: `${facts.map(([k, v]) => `${k}: ${v}`).join('\n')}\n${tail}`,
      html: `<p>Hello ${esc(r.client)},</p><p>Proof of delivery for <b>${esc(j.jobNumber)}</b>.</p><ul>${facts.map(([k, v]) => `<li>${esc(k)}: <b>${esc(v)}</b></li>`).join('')}</ul>`
        + (r.portal_on ? `<p><a href="${esc(url)}">See the signature and photos</a> (your portal password is needed).</p>` : `<p>${tail}</p>`)
    });
  }
  return out;
}

// Each problem once: the ref lists the problems in the message.
async function digest(job, problems, { to, subject, intro }) {
  await ensureLedger();
  const done = new Set((await query('SELECT ref FROM manager_auto_sends WHERE job = $1', [job])).rows.flatMap((r) => String(r.ref).split('.')));
  const take = problems.filter((p) => !done.has(mark(p.key))).slice(0, 60);
  if (!take.length) return [];
  const title = subject(take.length);
  return [{
    ref: take.map((p) => mark(p.key)).join('.'), channel: 'email', to, subject: title, label: title,
    body: take.map((p) => p.line).join('\n'),
    html: `<p>${esc(intro)}</p><ul>${take.map((p) => `<li>${esc(p.line)}</li>`).join('')}</ul>`
  }];
}

// Tomorrow's stops are the evening check's job, so this looks past them.
async function missingJob({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const items = await missingInfo({ today, after: addDays(today, 2) });
  return digest('cl_missing_info', items.map((x) => ({ key: x.key, line: missingLine(x) })), {
    to: dispatchDesk(), subject: (n) => `${plural(n, 'client stop')} missing details`,
    intro: 'Ask the Manager to chase the client, or add the details on dispatch. Nothing has been sent to them.'
  });
}

// Once per client per month.
async function volumeJob({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const down = (await volumeDrops({ today })).filter((x) => x.dropped);
  return digest('cl_volume_drop', down.map((x) => ({ key: `${x.id}:${today.slice(0, 7)}`, line: dropLine(x) })), {
    to: SERVICE_EMAIL, subject: (n) => `${plural(n, 'delivery client')} sending much less work`, intro: 'Worth a call.'
  });
}

export const PLANS_CL = { cl_pod_send: podSend, cl_missing_info: missingJob, cl_volume_drop: volumeJob };

// What has to follow a message that went: so the hand send does not repeat it.
export const AFTER_CL = {
  cl_pod_send: async (item) => (await jobsLib()).noteJobEvent(item.jobId, 'pod_sent', `to ${item.to}`, { email: SERVICE_EMAIL, name: 'Manager (automatic)' })
};
