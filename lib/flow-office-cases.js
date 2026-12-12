// One case per problem: an owner, a next date, and the client kept told (ideas 341-360).
import { query } from './db';
import { phoneKey, torontoToday, money, SALES_PHONE, SERVICE_EMAIL, formatPhone } from './constants';
import { ensureJobSchema, createJob, bookRevisit, assignJob, balancesForOrders } from './jobs';
import { soundsAngry, firstName } from './manager-auto-rules';
import { askPhotos } from './receptionist-extra';
import { isOn } from './flow-switches';
import { SW, rows, config, clip, hour, weekday, niceDay, addDays, textCustomer, textStaff, textOwner, emailOffice } from './flow-office-common';

export const KINDS = {
  service: 'Repair / service', warranty: 'Warranty', damage: 'Damage or food loss', missing_parts: 'Missing parts',
  not_as_described: 'Not as described', refund: 'Refund or discount', return_request: 'Return', delivery: 'Delivery problem',
  complaint: 'Complaint', other: 'Other'
};
// Questions to answer before a technician is booked, or a damage claim is decided.
export const CHECKLISTS = {
  service: ['Plugged in, breaker on, controls set correctly', 'Water / gas / drain connected and open', 'Model sticker photo received', 'Photo or video of the fault received', 'Client confirmed someone will be home'],
  damage: ['Photos of the damage received', 'Model sticker photo received', 'What was lost or damaged, with values', 'Date and time it happened', 'Receipts or proof of value', 'Driver or delivery notes checked']
};
const listFor = (kind) => CHECKLISTS[kind === 'warranty' ? 'service' : kind] || [];
const addressKey = (a) => String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '') || null;
const ACTIVE = "status <> 'closed'";

async function event(caseId, note, by) {
  await query('INSERT INTO flow_case_events (case_id, by_name, note) VALUES ($1,$2,$3)', [caseId, by?.name || by?.email || 'System', clip(note, 600)]);
}

export async function getCase(id) {
  const [c] = await rows('SELECT *, next_date::text AS next_day, part_eta::text AS eta_day FROM flow_cases WHERE id = $1', [Number(id)]);
  if (!c) throw new Error('That case no longer exists.');
  return c;
}

/** Open a case, or add to the one already open for the same person and problem. */
export async function openFlowCase(input, { now = new Date(), by = null } = {}) {
  const kind = KINDS[input.kind] ? input.kind : 'other';
  const detail = clip(input.detail, 800);
  let { name = null, phone = null, email = null, address = null, orderId = null } = input;
  let orderNumber = clip(input.orderNumber, 20).toUpperCase() || null;
  if (orderNumber || orderId) {
    const [o] = await rows('SELECT id, order_number, name, phone, email, address FROM orders WHERE id = $1 OR upper(order_number) = $2 ORDER BY id DESC LIMIT 1', [orderId || 0, orderNumber]);
    if (o) { orderId = o.id; orderNumber = o.order_number; name ||= o.name; phone ||= o.phone; email ||= o.email; address ||= o.address; }
  }
  if (!detail) throw new Error('Say what the problem is.');
  if (!phone && !email) throw new Error('A phone number or email is needed to reach them.');
  if (input.sourceRef) {
    const [seen] = await rows('SELECT id FROM flow_cases WHERE source_ref = $1', [input.sourceRef]);
    if (seen) return { id: seen.id, fresh: false };
  }
  const pk = phoneKey(phone);
  const angry = !!input.angry || soundsAngry(detail);
  const [same] = pk ? await rows(
    `SELECT id FROM flow_cases WHERE ${ACTIVE} AND phone_key = $1 AND (kind = $2 OR ($3::int IS NOT NULL AND order_id = $3)) ORDER BY id DESC LIMIT 1`,
    [pk, kind, orderId]) : [];
  if (same) {
    await query('UPDATE flow_cases SET angry = angry OR $2 WHERE id = $1', [same.id, angry]);
    await event(same.id, `Heard again: ${detail}`, by);
    return { id: same.id, fresh: false };
  }
  const cfg = await config();
  const today = torontoToday(now);
  const owner = clip(input.ownerEmail, 120).toLowerCase() || cfg.duty[weekday(today)] || null;
  const [r] = await rows(
    `INSERT INTO flow_cases (kind, detail, name, phone, phone_key, email, address, address_key, order_id, order_number, sku, ticket_id,
        is_client, angry, owner_email, next_date, decision_ask, source, source_ref, created_at, assigned_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$20)
     ON CONFLICT (source_ref) DO NOTHING RETURNING id`,
    [kind, detail, name, phone, pk, email, address, addressKey(address), orderId, orderNumber, input.sku || null, input.ticketId || null,
      !!input.isClient, angry, owner, input.nextDate || addDays(today, angry ? 0 : 2), input.decisionAsk || null,
      input.source || 'manual', input.sourceRef || null, now.toISOString()]);
  if (!r) return { id: null, fresh: false };
  await event(r.id, `Opened: ${detail}`, by);
  return { id: r.id, fresh: true };
}

// ---------------------------------------------------------------- cases that open themselves
export async function importCases({ now = new Date() } = {}) {
  if (!(await isOn(SW.importCases))) return 0;
  await ensureJobSchema();
  const floor = new Date(now.getTime() - 86400000).toISOString();   // never a backlog of old cases
  const found = [];
  const source = async (fn) => { try { await fn(); } catch (e) { console.error('flow-office import', e.message); } };
  await source(async () => {
    for (const t of await rows(
      `SELECT t.id, t.title, c.name, c.phone, c.email FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
        WHERE t.done_at IS NULL AND t.title ~ '^(NEEDS APPROVAL - )?Case \\(' AND t.created_at > $1
          AND NOT EXISTS (SELECT 1 FROM flow_cases f WHERE f.source_ref = 'task:' || t.id) LIMIT 40`, [floor])) {
      const kind = (t.title.match(/Case \(([^)]+)\)/)?.[1] || '').replace(/ /g, '_');
      const needs = t.title.startsWith('NEEDS APPROVAL');
      found.push({ kind: kind === 'doa' ? 'warranty' : kind === 'cancel_order' || kind === 'discount' ? 'refund' : kind,
        detail: t.title.split(': ').slice(1).join(': ') || t.title, name: t.name, phone: t.phone, email: t.email,
        orderNumber: t.title.match(/BB-\d+/)?.[0], decisionAsk: needs ? t.title.split(': ').slice(1).join(': ') : null,
        source: 'phone', sourceRef: `task:${t.id}` });
    }
  });
  await source(async () => {
    for (const r of await rows(
      `SELECT r.id, r.rating, r.comment, r.order_id, r.order_number FROM order_ratings r
        WHERE r.rating <= 2 AND r.created_at > $1 AND NOT EXISTS (SELECT 1 FROM flow_cases f WHERE f.source_ref = 'rating:' || r.id) LIMIT 40`, [floor])) {
      found.push({ kind: 'complaint', detail: `Rated ${r.rating} out of 5${r.comment ? `: ${r.comment}` : ''}`, orderId: r.order_id, orderNumber: r.order_number, source: 'rating', sourceRef: `rating:${r.id}` });
    }
  });
  await source(async () => {
    for (const t of await rows(
      `SELECT t.* FROM service_tickets t WHERE t.status NOT IN ('resolved','closed','cancelled') AND t.opened_at > $1
          AND NOT EXISTS (SELECT 1 FROM flow_cases f WHERE f.source_ref = 'ticket:' || t.id OR f.ticket_id = t.id) LIMIT 40`, [floor])) {
      found.push({ kind: 'service', detail: [t.appliance, t.issue].filter(Boolean).join(': ') || `Service call ${t.ticket_number}`,
        name: t.customer_name, phone: t.phone, email: t.email, address: t.address, orderId: t.order_id, ticketId: t.id,
        isClient: !!t.client_id, source: 'service', sourceRef: `ticket:${t.id}` });
    }
  });
  await source(async () => {
    for (const t of await rows(
      `SELECT t.id, t.customer_phone, t.body, j.customer_name, j.order_id, j.client_id FROM client_texts t LEFT JOIN jobs j ON j.id = t.job_id
        WHERE t.received_at > $1 AND NOT EXISTS (SELECT 1 FROM flow_cases f WHERE f.source_ref = 'text:' || t.id)`,
      [new Date(now.getTime() - 3 * 3600000).toISOString()])) {
      if (soundsAngry(t.body)) found.push({ kind: 'complaint', detail: `Texted: ${t.body}`, name: t.customer_name, phone: t.customer_phone,
        orderId: t.order_id, isClient: !!t.client_id, angry: true, source: 'text', sourceRef: `text:${t.id}` });
    }
  });
  let opened = 0;
  for (const c of found) {
    try {
      const r = await openFlowCase(c, { now });
      if (r.fresh) opened++;
      // Merged into an open case: remember this source so it is not read again.
      else if (r.id) await query('UPDATE flow_cases SET source_ref = COALESCE(source_ref, $2) WHERE id = $1', [r.id, c.sourceRef]);
    } catch (e) { console.error('flow-office case', c.sourceRef, e.message); }
  }
  return opened;
}

// ---------------------------------------------------------------- the list
export async function warrantyLine(orderId, now = new Date()) {
  if (!orderId) return '';
  const list = await rows(
    `SELECT it.warranty_months AS m, o.delivered_at,
            ((o.delivered_at + make_interval(months => it.warranty_months)) AT TIME ZONE 'America/Toronto')::date::text AS ends
       FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id JOIN orders o ON o.id = i.order_id
      WHERE i.order_id = $1 AND i.status <> 'void' AND it.warranty_months > 0`, [orderId]).catch(() => []);
  if (!list.length) return 'No warranty length on record';
  if (!list[0].delivered_at) return 'Warranty starts at delivery (not marked delivered)';
  const last = list.map((r) => r.ends).sort().pop();
  return last >= torontoToday(now) ? `Under warranty until ${last}` : `Warranty ended ${last}`;
}

export async function listCases({ now = new Date(), closed = false } = {}) {
  await ensureJobSchema();
  const today = torontoToday(now);
  const list = await rows(
    `SELECT f.*, f.next_date::text AS next_day, f.part_eta::text AS eta_day,
            (SELECT count(*)::int FROM flow_cases o WHERE o.id <> f.id AND ((o.phone_key = f.phone_key AND f.phone_key IS NOT NULL)
               OR (o.address_key = f.address_key AND f.address_key IS NOT NULL))) AS earlier
       FROM flow_cases f WHERE ${closed ? "f.status = 'closed'" : "f.status <> 'closed'"}
      ORDER BY f.angry DESC, f.next_date NULLS FIRST, f.id DESC LIMIT 200`);
  const ids = list.map((c) => c.id);
  const events = ids.length ? await rows('SELECT case_id, by_name, note, at FROM flow_case_events WHERE case_id = ANY($1) ORDER BY id DESC', [ids]) : [];
  return Promise.all(list.map(async (c) => ({
    ...c, kindLabel: KINDS[c.kind] || c.kind, overdue: !closed && (!c.next_day || c.next_day < today),
    repeat: c.earlier > 0, warranty: await warrantyLine(c.order_id, now), checklist: listFor(c.kind),
    events: events.filter((e) => e.case_id === c.id).slice(0, 8)
  })));
}

// ---------------------------------------------------------------- working a case
const brandLine = `Bargain Bay, ${SALES_PHONE}`;
const hello = (c) => `Hi ${firstName(c.name)},`;
async function ownerName(email) {
  const [u] = await rows('SELECT name FROM employees WHERE lower(email) = $1 UNION ALL SELECT name FROM users WHERE lower(email) = $1', [String(email || '').toLowerCase()]);
  return u?.name ? firstName(u.name) : 'someone on our team';
}
async function tell(c, s, key, body, eventAt, now) {
  if (c.is_client) return 'client_company';   // their customer is theirs to talk to
  const r = await textCustomer({ sw: s, key, phone: c.phone, body, eventAt, caseId: c.id, now });
  if (r === 'sent') { await query('UPDATE flow_cases SET last_client_at = $2 WHERE id = $1', [c.id, now.toISOString()]); await event(c.id, `Texted client: ${body}`); }
  return r;
}

export async function updateCase(body, actor, { now = new Date() } = {}) {
  const c = await getCase(body.id);
  const owner = body.ownerEmail === undefined ? c.owner_email : clip(body.ownerEmail, 120).toLowerCase() || null;
  const next = body.nextDate || c.next_day;
  if (!owner || !next) throw new Error('A case needs an owner and a next date.');
  if (next < torontoToday(now)) throw new Error('The next date cannot be in the past.');
  const moved = owner !== c.owner_email || next !== c.next_day;
  await query(`UPDATE flow_cases SET owner_email = $2, next_date = $3, assigned_at = CASE WHEN $4 THEN $5 ELSE assigned_at END WHERE id = $1`,
    [c.id, owner, next, moved, now.toISOString()]);
  if (moved) await event(c.id, `Owner ${owner}, next step by ${next}`, actor);
  if (body.note) await event(c.id, body.note, actor);
  return { ok: true };
}

export async function saveChecks(body, actor) {
  const c = await getCase(body.id);
  const ticked = listFor(c.kind).filter((q) => body.checks?.[q]);
  await query('UPDATE flow_cases SET checks = $2 WHERE id = $1', [c.id, JSON.stringify(Object.fromEntries(ticked.map((q) => [q, true])))]);
  await event(c.id, `Checks done: ${ticked.length} of ${listFor(c.kind).length}`, actor);
  return { ok: true };
}

export async function askForPhotos(body, actor) {
  const c = await getCase(body.id);
  if (c.is_client) throw new Error('This is a client company’s customer: ask the client for photos.');
  const r = await askPhotos({ phone: c.phone, order_number: c.order_number });
  if (r.ok) await event(c.id, 'Asked the client to text photos and the model sticker', actor);
  return { ok: r.ok, message: r.say };
}

/** Days in the next week when a truck is already near this address. */
export async function daysNear(city, { now = new Date() } = {}) {
  await ensureJobSchema();
  const place = clip(city, 80).toLowerCase();
  if (!place) return [];
  return rows(
    `SELECT job_date::text AS day, count(*)::int AS stops FROM jobs
      WHERE status NOT IN ('done','failed','cancelled') AND job_date > $1::date AND job_date <= $1::date + 7
        AND (lower(city) = $2 OR ($2 <> '' AND lower(address) LIKE '%' || $2 || '%'))
      GROUP BY job_date ORDER BY stops DESC, job_date`, [torontoToday(now), place]);
}

export async function bookVisit(body, actor, { now = new Date() } = {}) {
  const c = await getCase(body.id);
  const missing = listFor(c.kind).filter((q) => !c.checks?.[q]);
  if (missing.length && !clip(body.skipReason)) throw new Error(`Basic checks first: ${missing.join('; ')}. Or give a reason to skip them.`);
  if (!body.date || body.date < torontoToday(now)) throw new Error('Pick a day from today on.');
  if (c.job_id) {
    const [j] = await rows("SELECT job_number FROM jobs WHERE id = $1 AND status NOT IN ('done','failed','cancelled')", [c.job_id]);
    if (j) throw new Error(`A visit is already booked: ${j.job_number}.`);
  }
  const job = c.ticket_id ? await bookRevisit(c.ticket_id, actor) : await createJob({
    type: 'service_call', orderId: c.order_id, source: c.order_id ? 'bargain_bay' : 'manual', customerName: c.name, phone: c.phone, email: c.email,
    address: c.address || body.address, appliance: c.sku, issue: c.detail, createdBy: actor });
  await assignJob(job.id, { jobDate: body.date }, actor);
  await query('UPDATE flow_cases SET job_id = $2, ticket_id = COALESCE(ticket_id, $3), next_date = $4 WHERE id = $1', [c.id, job.id, job.ticketId || c.ticket_id, body.date]);
  await event(c.id, `Visit ${job.jobNumber} booked for ${body.date}${missing.length ? ` (checks skipped: ${clip(body.skipReason, 100)})` : ''}`, actor);
  return { ok: true, jobNumber: job.jobNumber };
}

export async function partOrdered(body, actor, { now = new Date() } = {}) {
  const c = await getCase(body.id);
  const part = clip(body.part, 120);
  if (!part || !body.eta || body.eta < torontoToday(now)) throw new Error('Name the part and the date it is due.');
  await query('UPDATE flow_cases SET part = $2, part_eta = $3, next_date = $3 WHERE id = $1', [c.id, part, body.eta]);
  await event(c.id, `Part ordered: ${part}, due ${body.eta}`, actor);
  const told = await tell(c, SW.partsDate, `parts:${c.id}:${body.eta}`,
    `${hello(c)} the part for your appliance is ordered and due ${niceDay(body.eta)}. We'll be in touch to book the fix. ${brandLine}`, now, now);
  return { ok: true, client: told };
}

export async function askOwner(body, actor, { now = new Date() } = {}) {
  const c = await getCase(body.id);
  const ask = clip(body.ask, 200);
  if (!ask) throw new Error('Write the yes/no question.');
  await query('UPDATE flow_cases SET decision_ask = $2, decision = NULL, decided_at = NULL WHERE id = $1', [c.id, ask]);
  await event(c.id, `Asked the owner: ${ask}`, actor);
  const facts = await decisionFacts(c, now);
  await textOwner({ sw: SW.askOwner, key: `ask:${c.id}:${ask}`.slice(0, 180), body: clip(`Bargain Bay YES/NO: ${ask}. ${c.name || 'Client'}. ${facts.join('. ')}. Answer on /admin/flow-office`, 450) });
  return { ok: true, facts };
}

export async function decisionFacts(c, now = new Date()) {
  const facts = [];
  if (c.order_id) {
    const [o] = await rows('SELECT order_number, total::float AS total, status FROM orders WHERE id = $1', [c.order_id]);
    const owing = (await balancesForOrders([c.order_id])).get(c.order_id)?.balanceDue || 0;
    if (o) facts.push(`${o.order_number} ${money(o.total)}, ${o.status.replace(/_/g, ' ')}`, owing > 0 ? `${money(owing)} still owing` : 'no open balance', await warrantyLine(c.order_id, now));
  }
  const [{ n }] = await rows('SELECT count(*)::int AS n FROM flow_cases WHERE id <> $1 AND phone_key = $2', [c.id, c.phone_key]);
  facts.push(`${n} earlier case${n === 1 ? '' : 's'}`, `Problem: ${clip(c.detail, 120)}`);
  return facts;
}

const answerText = (c) => `${hello(c)} about your request: ${c.decision === 'yes' ? 'it has been approved' : 'we are not able to approve it'}.${c.decision_note ? ` ${c.decision_note}` : ''} ${brandLine}`;

export async function decide(body, actor, { now = new Date() } = {}) {
  if (!actor?.admin) throw new Error('Only the owner decides this.');
  const c = await getCase(body.id);
  if (!c.decision_ask) throw new Error('There is no question on this case.');
  if (!['yes', 'no'].includes(body.answer)) throw new Error('Answer yes or no.');
  const note = clip(body.note, 200);
  await query('UPDATE flow_cases SET decision = $2, decision_note = $3, decided_at = $4 WHERE id = $1', [c.id, body.answer, note, now.toISOString()]);
  await event(c.id, `Decision: ${body.answer.toUpperCase()}${note ? `, ${note}` : ''}`, actor);
  const told = await tell(c, SW.decision, `decision:${c.id}:${now.toISOString()}`, answerText({ ...c, decision: body.answer, decision_note: note }), now, now);
  if (c.owner_email && told !== 'sent') {
    await textStaff({ key: `decided:${c.id}:${now.toISOString()}`, email: c.owner_email, caseId: c.id,
      body: `Answer for ${c.name || 'client'} (${formatPhone(c.phone)}): ${body.answer.toUpperCase()}${note ? `, ${note}` : ''}. Tell them within the hour.` });
  }
  return { ok: true, client: told };
}

export async function applyGoodwill(body, actor) {
  const c = await getCase(body.id);
  if (!(await config()).goodwill.includes(body.item)) throw new Error('That is not on the pre-approved list.');
  await query('UPDATE flow_cases SET goodwill = $2 WHERE id = $1', [c.id, body.item]);
  await event(c.id, `Goodwill given (pre-approved): ${body.item}`, actor);
  return { ok: true };
}

export async function resolveCase(body, actor, { now = new Date() } = {}) {
  const c = await getCase(body.id);
  await query("UPDATE flow_cases SET status = 'resolved', resolved_at = $2, next_date = $3 WHERE id = $1", [c.id, now.toISOString(), addDays(torontoToday(now), 1)]);
  await event(c.id, 'Marked fixed, waiting for the client to say so', actor);
  const told = await tell(c, SW.fixedAsk, `fixed:${c.id}:${now.toISOString()}`,
    `${hello(c)} is your problem fixed? Please text or call ${SALES_PHONE} and tell us yes or no. Bargain Bay`, now, now);
  return { ok: true, client: told };
}

/** The client's answer. Only a yes closes a case; an owner can close without one, with a reason. */
export async function closeCase(body, actor, { now = new Date() } = {}) {
  const c = await getCase(body.id);
  if (body.answer === 'no') {
    await query("UPDATE flow_cases SET status = 'open', resolved_at = NULL, next_date = $2 WHERE id = $1", [c.id, torontoToday(now)]);
    await event(c.id, 'Client says it is NOT fixed. Reopened.', actor);
    return { ok: true, status: 'open' };
  }
  const reason = clip(body.reason, 200);
  if (body.answer !== 'yes' && !(actor?.admin && reason)) throw new Error('A case closes on the client’s yes. The owner can close it with a reason.');
  await query("UPDATE flow_cases SET status = 'closed', closed_at = $2, closed_note = $3, client_confirmed_at = CASE WHEN $4 THEN $2::timestamptz END WHERE id = $1",
    [c.id, now.toISOString(), reason || null, body.answer === 'yes']);
  await event(c.id, body.answer === 'yes' ? 'Client confirmed it is fixed. Closed.' : `Closed without a confirmation: ${reason}`, actor);
  return { ok: true, status: 'closed' };
}

// ---------------------------------------------------------------- every ten minutes
export async function caseTick({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const h = hour(now);
  const out = { angry: 0, told: 0, updates: 0, chased: 0, overdue: 0, answers: 0 };
  const open = await rows("SELECT *, next_date::text AS next_day FROM flow_cases WHERE status <> 'closed' ORDER BY id LIMIT 500");
  const capped = (k) => out[k] >= 10;
  for (const c of open) {
    const age = now - new Date(c.created_at);
    if (c.angry && c.status === 'open' && age < 2 * 3600000 && !capped('angry')) {
      const who = c.owner_email ? await ownerName(c.owner_email) : 'someone on our team';
      if (await tell(c, SW.angryAck, `angry:${c.id}`, `${hello(c)} we got your message and we're sorry. ${who} will call you ${h < 17 ? 'today' : 'tomorrow'}. ${brandLine}`, c.created_at, now) === 'sent') out.angry++;
    } else if (c.owner_email && c.next_day && c.next_day >= today && c.status === 'open' && !capped('told')) {
      if (await tell(c, SW.ownerTold, `owner:${c.id}:${c.owner_email}:${c.next_day}`,
        `${hello(c)} ${await ownerName(c.owner_email)} is looking after your request and will be in touch by ${niceDay(c.next_day)}. ${brandLine}`, c.assigned_at, now) === 'sent') out.told++;
    }
    if (c.status === 'open' && c.owner_email && !capped('updates') && now - new Date(c.last_client_at || c.assigned_at) >= 48 * 3600000) {
      const [fresh] = await rows('SELECT last_client_at FROM flow_cases WHERE id = $1', [c.id]);
      if (!fresh.last_client_at || now - new Date(fresh.last_client_at) >= 48 * 3600000) {
        if (await tell(c, SW.twoDay, `update:${c.id}:${today}`, `${hello(c)} a quick update: we are still working on your request and have not forgotten you. ${brandLine}`, c.created_at, now) === 'sent') out.updates++;
      }
    }
    // A decision made at night goes out in the morning.
    if (c.decided_at && now - new Date(c.decided_at) < 24 * 3600000 && !capped('answers')) {
      if (await tell(c, SW.decision, `decision:${c.id}:${new Date(c.decided_at).toISOString()}`, answerText(c), c.decided_at, now) === 'sent') out.answers++;
    }
    if (h >= 8 && h < 19 && c.owner_email && c.next_day && c.next_day >= today && c.next_day <= addDays(today, 1) && c.status === 'open' && !capped('chased')) {
      if (await textStaff({ sw: SW.chaseOwner, key: `chase:${c.id}:${c.next_day}`, email: c.owner_email, caseId: c.id,
        body: `Case due ${c.next_day === today ? 'TODAY' : 'tomorrow'}: ${c.name || 'client'} ${formatPhone(c.phone)}, ${clip(c.detail, 80)}. /admin/flow-office` }) === 'sent') out.chased++;
    }
    if (h >= 9 && h < 18 && (!c.next_day || c.next_day < today) && !capped('overdue')) {
      if (await emailOffice({ sw: SW.overdueEmail, key: `overdue:${c.id}:${c.next_day}`, to: SERVICE_EMAIL, caseId: c.id,
        subject: `Case overdue: ${c.name || formatPhone(c.phone)}`, lines: [`${clip(c.detail, 200)}`, `Owner: ${c.owner_email || 'nobody'}. Was due ${c.next_day || 'never set'}.`, 'Open /admin/flow-office'] }) === 'sent') out.overdue++;
    }
  }
  return out;
}
