// The automatic half of intake: read what the rest of the system already recorded (and the phone system) and
// put each person in the CRM. It only READS those places; nothing about how they work changes.
//
// Each source is on its own: one failing is reported and the others still run. Keys make every pass safe to
// repeat, so there is no cursor to get out of step.
import { hasDb, query } from './db';
import { phoneKey } from './constants';
import { isSales } from './auth';
import { refreshStaff } from './staff';
import { getSetting, setSetting } from './settings';
import { ringCentralKeys, callLog, inboundTexts } from './ringcentral';
import { captureLead, ensureCrmHubSchema, findLead } from './lead-capture';
import { phonesIn, emailsIn, isTollFree } from './crm-rules';

export const PULL_STATUS_KEY = 'crm_pull_status';
const SINCE_KEY = 'crm_capture_since';
const FIRST_DAYS = 14;
const RS_LINE = () => phoneKey(process.env.RS_PHONE_LINE || '6472597119');

// Numbers that are us or people we pay, never a new lead.
async function ownNumbers() {
  const out = new Set();
  const add = (v) => { const k = phoneKey(v || ''); if (k) out.add(k); };
  for (const sql of [
    'SELECT u.phone FROM users u WHERE EXISTS (SELECT 1 FROM jobs j WHERE j.driver_id = u.id OR j.driver2_id = u.id)',
    'SELECT phone FROM suppliers', 'SELECT phone FROM clients',
    'SELECT contact_phone AS phone FROM clients'
  ]) {
    const { rows } = await query(sql).catch(() => ({ rows: [] }));
    rows.forEach((r) => add(r.phone));
  }
  // Staff and crew, whose accounts carry their numbers.
  const { rows: users } = await query('SELECT email, phone, is_driver FROM users WHERE phone IS NOT NULL').catch(() => ({ rows: [] }));
  users.filter((u) => u.is_driver || isSales({ email: u.email })).forEach((u) => add(u.phone));
  for (const v of [process.env.TWILIO_FROM, process.env.TWILIO_MARKETING_FROM, '6479437714', '2892128458', '6472597119', '6472566989', '3653630922']) add(v);
  return out;
}

// The team, by email and phone: anyone on the payroll or given staff access, now or in the past. Their test
// carts, quotes and calls are not customers.
async function team() {
  // The staff grants live in the database and isSales reads a cache: a cron instance starts with it empty.
  await refreshStaff();
  const emails = new Set(), phones = new Set();
  for (const sql of ['SELECT email FROM staff_access', 'SELECT email FROM employees']) {
    const { rows } = await query(sql).catch(() => ({ rows: [] }));
    rows.forEach((r) => r.email && emails.add(String(r.email).trim().toLowerCase()));
  }
  const { rows: people } = await query(
    `SELECT email, phone FROM users WHERE phone IS NOT NULL UNION ALL SELECT email, phone FROM customers WHERE phone IS NOT NULL AND email IS NOT NULL`
  ).catch(() => ({ rows: [] }));
  const is = (email) => !!email && (emails.has(String(email).trim().toLowerCase()) || isSales({ email }));
  for (const p of people) if (is(p.email)) { emails.add(String(p.email).trim().toLowerCase()); const k = phoneKey(p.phone); if (k) phones.add(k); }
  return { is, emails, phones };
}

// People we already deal with: a call from them is service, not a new lead.
async function knownNumbers() {
  const out = new Set();
  for (const sql of ['SELECT phone FROM customers', 'SELECT phone FROM orders', 'SELECT phone FROM jobs', 'SELECT pickup_phone AS phone FROM jobs']) {
    const { rows } = await query(sql).catch(() => ({ rows: [] }));
    for (const r of rows) { const k = phoneKey(r.phone || ''); if (k) out.add(k); }
  }
  return out;
}

async function fromTasks(since, take) {
  const { rows } = await query(
    `SELECT t.id, t.title, t.note, t.created_at, t.created_by, c.name, c.phone, c.email
       FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE t.created_at >= $1
        AND (t.created_by = 'web:visit'
          OR (t.created_by = 'phone receptionist' AND (t.title ~ 'Call back \\(phone' OR t.title ~ '^(Hold request|Showroom visit)'))
          OR t.title LIKE 'Abandoned cart%')
      ORDER BY t.id LIMIT 500`, [since]);
  for (const t of rows) {
    const channel = t.created_by === 'web:visit' ? 'visit' : t.title.startsWith('Abandoned cart') ? 'cart' : 'receptionist';
    await take({ channel, externalKey: `task:${t.id}`, at: t.created_at, name: t.name, phone: t.phone, email: t.email, message: [t.title, t.note].filter(Boolean).join('. ') });
  }
}

async function fromQuotes(since, take) {
  const { rows } = await query(
    `SELECT q.id, q.number, q.email, q.name, q.total, q.source, q.memo, q.created_at, c.phone,
            (SELECT string_agg(i.description, '; ') FROM quote_items i WHERE i.quote_id = q.id) AS items
       FROM quotes q LEFT JOIN customers c ON lower(c.email) = lower(q.email)
      WHERE q.status = 'open' AND q.created_at >= $1 ORDER BY q.id LIMIT 500`, [since]);
  for (const r of rows) {
    await take({
      channel: r.source === 'customer' ? 'quote' : 'staff_quote', externalKey: `quote:${r.id}`, at: r.created_at,
      name: r.name, email: r.email, phone: r.phone, stage: 'proposal', estValue: r.total,
      wanted: r.items ? String(r.items).slice(0, 200) : null, message: `Quote ${r.number || r.id}${r.items ? `: ${r.items}` : ''}`
    });
  }
}

async function fromBookings(since, take) {
  const { rows } = await query(
    `SELECT id, kind, name, email, phone, note, created_at FROM booking_requests
      WHERE status IN ('new','contacted') AND created_at >= $1 ORDER BY id LIMIT 500`, [since]);
  for (const r of rows) {
    await take({ channel: 'booking', side: 'rs', externalKey: `booking:${r.id}`, at: r.created_at, name: r.name, email: r.email, phone: r.phone,
      message: `${r.kind === 'move' ? 'Moving' : 'Service'} request${r.note ? `: ${r.note}` : ''}` });
  }
}

async function fromInstagram(since, take) {
  const { rows } = await query(
    `SELECT t.igsid, t.name, t.username,
            max(m.at) FILTER (WHERE m.source = 'customer') AS last_in,
            max(m.at) FILTER (WHERE m.source = 'person') AS last_out,
            string_agg(m.body, E'\n' ORDER BY m.at) FILTER (WHERE m.source = 'customer') AS said
       FROM ig_threads t JOIN ig_messages m ON m.igsid = t.igsid
      GROUP BY t.igsid, t.name, t.username
     HAVING max(m.at) FILTER (WHERE m.source = 'customer') >= $1 LIMIT 500`, [since]);
  for (const r of rows) {
    const said = String(r.said || '');
    await take({
      channel: 'instagram', externalKey: `ig:${r.igsid}:${new Date(r.last_in).toISOString().slice(0, 10)}`, at: r.last_in,
      name: r.name || r.username, handle: `ig:${r.igsid}`, phone: phonesIn(said)[0], email: emailsIn(said)[0], message: said.slice(-600)
    });
    // A reply the team sent counts as us having acted.
    if (r.last_out && r.last_out > r.last_in) {
      await query(
        `UPDATE leads SET last_activity_at = GREATEST(COALESCE(last_activity_at, $2), $2), first_touch_at = COALESCE(first_touch_at, $2)
          WHERE handle = $1`, [`ig:${r.igsid}`, r.last_out]);
    }
  }
}

const isRsLine = (p) => !!p && phoneKey(p) === RS_LINE();

async function logOutbound(c, lead, pk) {
  const claim = await query(
    `INSERT INTO lead_inbox (external_key, channel, outcome, lead_id, phone_key, received_at)
     VALUES ($1,'call','touch',$2,$3,$4) ON CONFLICT (external_key) DO NOTHING RETURNING id`, [`rc:${c.id}`, lead.id, pk, c.startTime]);
  if (!claim.rows.length) return false;
  const secs = Number(c.duration) || 0;
  await query(
    `INSERT INTO lead_activities (lead_id, kind, notes, by_name, occurred_at) VALUES ($1,'call',$2,$3,$4)`,
    [lead.id, secs >= 60 ? `Called them, ${Math.ceil(secs / 60)} min (phone system).` : `Tried calling them (${c.result || 'no answer'}).`, c.from?.name || 'The team', c.startTime]);
  await query(
    `UPDATE leads SET first_touch_at = COALESCE(first_touch_at, $2), last_activity_at = GREATEST(COALESCE(last_activity_at, $2), $2),
            stage = CASE WHEN stage = 'new' THEN 'contacted' ELSE stage END, updated_at = now() WHERE id = $1`, [lead.id, c.startTime]);
  return true;
}

const CALLS_AT_KEY = 'crm_calls_at';
/**
 * The live half: just today's outgoing calls, for an open CRM screen. Asked at most every 45 seconds however many
 * screens are open (the phone system limits how often the call log can be read).
 */
export async function pullCalls({ log = callLog, phoneReady = ringCentralKeys, now = new Date() } = {}) {
  if (!hasDb() || !phoneReady()) return { ok: false, logged: 0 };
  await ensureCrmHubSchema();
  const last = await getSetting(CALLS_AT_KEY, null);
  if (last && now.getTime() - Date.parse(last) < 45000) return { ok: true, logged: 0, waited: true };
  await setSetting(CALLS_AT_KEY, now.toISOString());
  let logged = 0;
  try {
    for (const c of await log(new Date(now.getTime() - 86400000))) {
      const pk = c.direction === 'Outbound' && c.startTime ? phoneKey(c.to?.phoneNumber || '') : null;
      if (!pk || isTollFree(c.to.phoneNumber)) continue;
      const lead = await findLead({ pk, email: null, handle: null });
      if (lead && await logOutbound(c, lead, pk)) logged++;
    }
  } catch (e) { return { ok: false, logged, error: e.message }; }
  return { ok: true, logged };
}

async function fromCalls(since, take, { log, own, known }) {
  const calls = (await log(since)).filter((c) => c.startTime).sort((a, b) => new Date(a.startTime) - new Date(b.startTime));
  for (const c of calls) {
    const out = c.direction === 'Outbound';
    const party = out ? c.to : c.from;
    const pk = phoneKey(party?.phoneNumber || '');
    if (!pk || own.has(pk) || isTollFree(party.phoneNumber)) continue;
    const lead = await findLead({ pk, email: null, handle: null });
    if (out) {
      // Somebody on the team rang a lead: log it, so nobody has to.
      if (lead) await logOutbound(c, lead, pk);
      continue;
    }
    if (!lead && known.has(pk)) continue;
    const name = party.name && !/wireless caller|unknown|anonymous|^[A-Z .]+,? (ON|QC)$/i.test(party.name) ? party.name : null;
    const missed = !/accepted|connected/i.test(c.result || '');
    await take({
      channel: 'call', externalKey: `rc:${c.id}`, at: c.startTime, name, phone: party.phoneNumber,
      side: isRsLine(c.to?.phoneNumber) ? 'rs' : 'bb',
      message: missed ? `Missed call (${c.result || 'not answered'})` : `Answered call, ${Math.ceil((Number(c.duration) || 0) / 60)} min`
    });
  }
}

async function fromTexts(since, take, { texts, own, known }) {
  for (const m of await texts(since)) {
    const pk = phoneKey(m.from?.phoneNumber || '');
    if (!pk || own.has(pk) || isTollFree(m.from.phoneNumber)) continue;
    if (known.has(pk) && !(await findLead({ pk, email: null, handle: null }))) continue;
    const body = String(m.subject || '').trim();
    if (/^(stop|unsubscribe|cancel|end|quit)\b/i.test(body)) continue;
    await take({ channel: 'text', externalKey: `rcsms:${m.id}`, at: m.creationTime, phone: m.from.phoneNumber, message: body });
  }
}

export async function pullLeads({ log = callLog, texts = inboundTexts, phoneReady = ringCentralKeys, now = new Date() } = {}) {
  if (!hasDb()) return { ok: false, error: 'no database' };
  await ensureCrmHubSchema();
  let since = await getSetting(SINCE_KEY, null);
  if (!since) { since = new Date(now.getTime() - FIRST_DAYS * 86400000).toISOString(); await setSetting(SINCE_KEY, since); }
  // Look back a few days each pass, never before the start date. Keys make the overlap free.
  const recent = new Date(Math.max(Date.parse(since), now.getTime() - 3 * 86400000));
  const status = await getSetting(PULL_STATUS_KEY, null);
  const from = status?.at ? recent : new Date(since);

  const counts = { created: 0, repeat: 0 };
  const errors = [];
  const staff = await team();
  const take = async (c) => {
    // Somebody on the team trying the site is not a customer.
    if (staff.is(c.email) || staff.phones.has(phoneKey(c.phone || ''))) return { outcome: 'ignored' };
    const r = await captureLead(c);
    if (counts[r.outcome] != null) counts[r.outcome]++;
    return r;
  };
  const run = async (name, fn) => {
    try { await fn(); }
    catch (e) {
      // A table that does not exist yet means that feature was never used, which is not a failure.
      if (!/does not exist/i.test(e.message || '')) errors.push(`${name}: ${e.message}`);
    }
  };
  await run('follow-ups', () => fromTasks(from, take));
  await run('quotes', () => fromQuotes(from, take));
  await run('bookings', () => fromBookings(from, take));
  await run('instagram', () => fromInstagram(from, take));
  const phone = phoneReady();
  if (phone) {
    const own = await ownNumbers();
    staff.phones.forEach((p) => own.add(p));
    const known = await knownNumbers();
    await run('phone calls', () => fromCalls(from, take, { log, own, known }));
    await run('texts', () => fromTexts(from, take, { texts, own, known }));
    // Our own numbers that got in before we knew they were ours (only ones this pull created and nobody took).
    await run('own numbers', () => query(
      `DELETE FROM leads WHERE created_by LIKE 'crm:%' AND owner_email IS NULL AND customer_id IS NULL AND phone_key = ANY($1::text[])`, [[...own]]));
  }
  // Team members already filed as leads (nobody took them).
  await run('team', () => query(
    `DELETE FROM leads WHERE created_by LIKE 'crm:%' AND owner_email IS NULL
        AND (lower(email) = ANY($1::text[]) OR phone_key = ANY($2::text[]))`, [[...staff.emails], [...staff.phones]]));
  // A call we answered was dealt with: it is not somebody waiting on us.
  await run('answered calls', () => query(
    `UPDATE leads l SET last_activity_at = l.inbound_at, first_touch_at = COALESCE(l.first_touch_at, l.inbound_at),
            stage = CASE WHEN l.stage = 'new' THEN 'contacted' ELSE l.stage END
      WHERE l.inbound_channel = 'call' AND l.inbound_at IS NOT NULL AND (l.last_activity_at IS NULL OR l.last_activity_at < l.inbound_at)
        AND (SELECT a.notes FROM lead_activities a WHERE a.lead_id = l.id AND a.kind = 'inbound' ORDER BY a.occurred_at DESC, a.id DESC LIMIT 1) LIKE '%Answered call%'`));
  await run('hair dryers', () => query(
    `UPDATE leads SET wanted_category = NULL, wanted = NULL WHERE wanted_category = 'dryer' AND COALESCE(wanted,'') ~* '(hair|blow)[ -]*dryer|heated comb'`));
  await run('hair dryers noted', () => query(
    `UPDATE leads l SET wanted_category = NULL WHERE l.wanted_category = 'dryer'
        AND EXISTS (SELECT 1 FROM lead_activities a WHERE a.lead_id = l.id AND a.notes ~* '(hair|blow)[ -]*dryer|heated comb')`));
  // An email that was filed as a phone number.
  await run('emails as phones', () => query(
    `UPDATE leads SET email = COALESCE(email, lower(btrim(phone))), phone = NULL, phone_key = NULL WHERE phone LIKE '%@%'`));
  if (counts.created || counts.repeat) await import('./flow-leads').then((m) => m.onNewLead()).catch(() => {});
  const out = { at: now.toISOString(), ...counts, phone, errors };
  await setSetting(PULL_STATUS_KEY, out);
  return { ok: !errors.length, ...out };
}
