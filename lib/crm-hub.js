// The CRM screen: who is waiting, everyone, one person's whole history.
//
// Built on the lead tracker (lib/leads) and its rule: identity and scope come from the session's viewer. An
// admin sees everything; anyone else sees only the leads they own. Nothing here returns a cost.
import { hasDb, query } from './db';
import { phoneKey } from './constants';
import { LeadError } from './leads';
import { ensureCrmHubSchema, findLead } from './lead-capture';
import { matchUnits, scoreLead } from './crm-rules';
import { normalizeLeadFields, LOST_REASONS } from './lead-rules';

const norm = (e) => String(e || '').trim().toLowerCase();
const TODAY = `(now() AT TIME ZONE 'America/Toronto')::date`;
const OPEN = `l.stage IN ('new','contacted','conversation','meeting','proposal')`;
// Waiting on us: they reached out after the last thing we did.
const WAITING = `(${OPEN} AND l.inbound_at IS NOT NULL AND (l.last_activity_at IS NULL OR l.inbound_at > l.last_activity_at))`;
const DUE = `(${OPEN} AND l.next_step_at IS NOT NULL AND l.next_step_at <= ${TODAY})`;

// Called, wrote or visited since the start of yesterday: today's work, shown first.
const FRESH = `(COALESCE(l.inbound_at, l.created_at) >= ((${TODAY} - 1)::timestamp AT TIME ZONE 'America/Toronto'))`;
// A service or delivery matter, not somebody shopping: the next step says so, or the receptionist just logged a
// delivery call. Listed after the sales leads, and never closed as Won by the order it is about.
const SERVICE = `(COALESCE(l.next_step, '') ~* '^(service|delivery):' OR EXISTS (SELECT 1 FROM lead_activities s
  WHERE s.lead_id = l.id AND s.notes LIKE 'Inbound call (delivery)%' AND s.occurred_at > now() - interval '3 days'))`;

const COLS = `l.id, l.side, l.company, l.contact_name, l.email, l.phone, l.address, l.source, l.source_detail, l.stage,
  l.temperature, l.est_value::float8 AS est_value, l.owner_email, l.created_at, l.last_activity_at, l.inbound_at,
  l.inbound_channel, l.wanted, l.wanted_category, l.next_step, l.next_step_at::text AS next_step_at, l.lost_reason,
  l.customer_id, l.handle, ${WAITING} AS waiting, ${DUE} AS next_step_due, ${FRESH} AS fresh, ${SERVICE} AS service,
  (SELECT json_build_object('at', a.occurred_at, 'by', a.by_name, 'kind', a.kind, 'note', a.notes) FROM lead_activities a
    WHERE a.lead_id = l.id AND (a.kind = 'call' OR (a.kind = 'inbound' AND a.notes LIKE '%Answered call%'))
    ORDER BY a.occurred_at DESC, a.id DESC LIMIT 1) AS last_call,
  (SELECT a.notes FROM lead_activities a WHERE a.lead_id = l.id AND a.notes IS NOT NULL ORDER BY a.occurred_at DESC, a.id DESC LIMIT 1) AS last_note`;

export const VIEWS = {
  waiting:   { label: 'Waiting on us', where: WAITING },
  due:       { label: 'Follow-up due', where: DUE },
  open:      { label: 'All open', where: OPEN },
  stock:     { label: 'We have it now', where: `l.wanted_category IS NOT NULL AND (${OPEN} OR (l.stage = 'lost' AND l.lost_reason = 'no_stock'))` },
  nocontact: { label: 'No phone or email', where: `${OPEN} AND l.phone IS NULL AND l.email IS NULL` },
  lost:      { label: 'Lost', where: `l.stage = 'lost' AND COALESCE(l.lost_reason, '') <> 'junk'` },
  all:       { label: 'Everyone', where: 'true' }
};
export const PAGE_SIZE = 100;

function scope(viewer, params) {
  if (viewer?.admin) return '';
  params.push(norm(viewer?.email));
  return ` AND lower(l.owner_email) = $${params.length}`;
}

function filters({ q, source, owner, side }, viewer, params) {
  let where = '';
  if (owner && viewer?.admin) {
    if (owner === 'pool') where += ' AND l.owner_email IS NULL';
    else { params.push(norm(owner)); where += ` AND lower(l.owner_email) = $${params.length}`; }
  }
  if (side === 'bb' || side === 'rs') { params.push(side); where += ` AND l.side = $${params.length}`; }
  if (source) { params.push(String(source)); where += ` AND COALESCE(l.inbound_channel, l.source) = $${params.length}`; }
  if (q) {
    params.push(`%${String(q).toLowerCase().slice(0, 80)}%`);
    const p = `$${params.length}`;
    const digits = String(q).replace(/\D/g, '');
    let phone = '';
    if (digits.length >= 4) { params.push(`%${digits}%`); phone = ` OR regexp_replace(coalesce(l.phone,''), '\\D', '', 'g') LIKE $${params.length}`; }
    where += ` AND (lower(concat_ws(' ', l.company, l.contact_name, l.email, l.phone, l.wanted, l.source_detail)) LIKE ${p}${phone})`;
  }
  return where + scope(viewer, params);
}

async function stock() {
  const { getAvailable } = await import('./inventory');
  return getAvailable().catch(() => []);
}
const slim = (u) => ({ id: u.id, title: u.title, make: u.make, price: u.price, condition: u.condition });

const ten = (c) => `right(regexp_replace(coalesce(${c},''), '\\D', '', 'g'), 10)`;
// Every live sale: what closes a lead, and what keeps it closed.
const SALES = `(
       SELECT ${ten('o.phone')} AS phone, lower(o.email) AS email, o.created_at FROM orders o
        WHERE o.status NOT IN ('cancelled','refunded')
          AND (o.status <> 'pending_payment' OR EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id
               AND (i.status = 'partial' OR (i.status = 'open' AND COALESCE(i.channel, 'manual') <> 'web'))))
     )`;

/**
 * Whoever has bought since they asked is Won, so nobody is told to ring them. Matched on the last ten digits of
 * the phone, the email or the linked customer. "Bought" means an invoice has been raised for them (paid or not), or
 * an order that is paid, confirmed or holds a deposit. An unpaid website checkout is not a sale yet.
 * The 12 hours of grace covers an enquiry written down just after the sale was entered.
 */
export async function closeBought() {
  return query(
    `WITH bought AS (
       SELECT l.id FROM leads l JOIN ${SALES} s ON length(s.phone) = 10 AND ${ten('l.phone')} = s.phone
        WHERE ${OPEN} AND NOT ${SERVICE} AND s.created_at >= COALESCE(l.inbound_at, l.created_at) - interval '12 hours'
       UNION
       SELECT l.id FROM leads l JOIN ${SALES} s ON s.email = lower(l.email)
        WHERE ${OPEN} AND NOT ${SERVICE} AND s.created_at >= COALESCE(l.inbound_at, l.created_at) - interval '12 hours'
       UNION
       SELECT l.id FROM leads l JOIN customers c ON c.id = l.customer_id JOIN ${SALES} s ON s.email = lower(c.email)
        WHERE ${OPEN} AND NOT ${SERVICE} AND s.created_at >= COALESCE(l.inbound_at, l.created_at) - interval '12 hours'
     )
     UPDATE leads SET stage = 'won', lost_reason = NULL, updated_at = now() WHERE id IN (SELECT id FROM bought)`
  ).then((r) => r.rowCount).catch((e) => { console.error('crm close-on-sale failed', e.message); return 0; });
}

export async function listCrm(opts, viewer, { units } = {}) {
  if (!hasDb()) return { rows: [], total: 0, counts: {} };
  await ensureCrmHubSchema();
  await closeBought();
  const view = VIEWS[opts.view] ? opts.view : 'waiting';
  const all = units || await stock();

  const cp = [];
  const scoped = filters(opts, viewer, cp);
  const sel = Object.entries(VIEWS).filter(([k]) => k !== 'stock').map(([k, v]) => `count(*) FILTER (WHERE ${v.where})::int AS ${k}`);
  const counts = (await query(`SELECT ${sel.join(', ')} FROM leads l WHERE true${scoped}`, cp)).rows[0];

  const params = [];
  const where = `WHERE ${VIEWS[view].where}${filters(opts, viewer, params)}`;
  const order = `ORDER BY ${FRESH} DESC, ${SERVICE} ASC, ${WAITING} DESC, ${DUE} DESC, COALESCE(l.inbound_at, l.created_at) DESC, l.id DESC`;
  const offset = Math.max(Number(opts.offset) || 0, 0);
  // The stock view can only be decided in code, so it reads a wider window first.
  const limit = view === 'stock' ? 2000 : PAGE_SIZE;
  const { rows } = await query(`SELECT ${COLS} FROM leads l ${where} ${order} LIMIT ${limit} OFFSET ${view === 'stock' ? 0 : offset}`, params);

  let out = rows.map((l) => {
    const m = matchUnits(l, all, 3);
    return { ...l, matches: m.map(slim), ...scoreLead(l, { matches: m.length }) };
  });
  let total = counts[view] ?? 0;
  if (view === 'stock') {
    out = out.filter((l) => l.matches.length);
    total = out.length;
    out = out.slice(offset, offset + PAGE_SIZE);
  }
  // Within the page: yesterday's and today's first, sales before service, then the most urgent.
  out.sort((a, b) => (b.fresh - a.fresh) || (a.service - b.service) || (b.score - a.score));
  return { rows: out, total, counts };
}

/** One person: the lead, what they could buy today, and everything that has happened, newest first. */
export async function person(id, viewer, { units } = {}) {
  if (!hasDb()) return null;
  await ensureCrmHubSchema();
  await closeBought();
  const params = [Number(id) || 0];
  const { rows } = await query(`SELECT ${COLS} FROM leads l WHERE l.id = $1${scope(viewer, params)}`, params);
  const lead = rows[0];
  if (!lead) return null;

  const email = norm(lead.email) || null;
  const pk = phoneKey(lead.phone || '') || null;
  const soft = (sql, p) => query(sql, p).then((r) => r.rows).catch(() => []);
  const cust = lead.customer_id ? [{ id: lead.customer_id }] : await soft(
    `SELECT id FROM customers WHERE ($1::text IS NOT NULL AND lower(email) = $1) OR ($2::text IS NOT NULL AND phone_key = $2) LIMIT 1`, [email, pk]);
  const customerId = cust[0]?.id || null;
  const tail = pk ? `%${pk.replace(/\D/g, '').slice(-10)}` : null;

  const [acts, custActs, orders, invoices, quotes, igs] = await Promise.all([
    soft('SELECT kind, outcome, notes, by_name, by_email, occurred_at AS at FROM lead_activities WHERE lead_id = $1', [lead.id]),
    customerId ? soft('SELECT kind, body, by_name, by_email, at FROM customer_activity WHERE customer_id = $1', [customerId]) : [],
    soft(`SELECT order_number, status, total::float8 AS total, created_at FROM orders
           WHERE ($1::text IS NOT NULL AND lower(email) = $1) OR ($2::text IS NOT NULL AND regexp_replace(coalesce(phone,''), '\\D', '', 'g') LIKE $2)
           ORDER BY created_at DESC LIMIT 30`, [email, tail]),
    soft(`SELECT number, status, total::float8 AS total, created_at FROM invoices
           WHERE ($1::text IS NOT NULL AND lower(email) = $1) OR ($2::text IS NOT NULL AND regexp_replace(coalesce(phone,''), '\\D', '', 'g') LIKE $2)
           ORDER BY created_at DESC LIMIT 30`, [email, tail]),
    soft(`SELECT number, status, total::float8 AS total, created_at FROM quotes
           WHERE ($1::text IS NOT NULL AND lower(email) = $1) OR ($2::text IS NOT NULL AND regexp_replace(coalesce(phone,''), '\\D', '', 'g') LIKE $2)
           ORDER BY created_at DESC LIMIT 30`, [email, tail]),
    lead.handle?.startsWith('ig:') ? soft('SELECT source, body, at FROM ig_messages WHERE igsid = $1 ORDER BY at DESC LIMIT 60', [lead.handle.slice(3)]) : []
  ]);

  const money = (n) => `$${Number(n || 0).toFixed(2)}`;
  const timeline = [
    ...acts.map((a) => ({ at: a.at, type: a.kind, text: [a.outcome?.replace(/_/g, ' '), a.notes].filter(Boolean).join(': '), by: a.by_name || a.by_email })),
    ...custActs.map((a) => ({ at: a.at, type: a.kind, text: a.body, by: a.by_name || a.by_email })),
    ...orders.map((o) => ({ at: o.created_at, type: 'order', text: `Order ${o.order_number} ${money(o.total)} (${o.status})` })),
    ...invoices.map((o) => ({ at: o.created_at, type: 'invoice', text: `Invoice ${o.number} ${money(o.total)} (${o.status})` })),
    ...quotes.map((o) => ({ at: o.created_at, type: 'quote', text: `Quote ${o.number} ${money(o.total)} (${o.status})` })),
    ...igs.map((m) => ({ at: m.at, type: 'instagram', text: m.body, by: m.source === 'customer' ? 'Them' : 'Us' }))
  ].sort((a, b) => new Date(b.at) - new Date(a.at));

  const m = matchUnits(lead, units || await stock(), 8);
  const paid = orders.filter((o) => !['cancelled', 'refunded', 'pending_payment'].includes(o.status));
  return {
    lead: { ...lead, ...scoreLead(lead, { matches: m.length }) },
    matches: m.map(slim), timeline, customerId,
    spent: paid.reduce((a, o) => a + o.total, 0), orders: paid.length
  };
}

async function own(id, viewer) {
  const params = [Number(id) || 0];
  const { rows } = await query(`SELECT l.id, l.phone_key, l.email FROM leads l WHERE l.id = $1${scope(viewer, params)}`, params);
  if (!rows[0]) throw new LeadError('Lead not found.', 'notfound');
  return rows[0];
}

/** Correct or complete a person's details. A number another lead already has is refused and named. */
export async function updateLead(id, input, viewer) {
  await ensureCrmHubSchema();
  const lead = await own(id, viewer);
  const f = normalizeLeadFields(input);
  const pk = phoneKey(f.phone || '') || null;
  const clash = await findLead({ pk: pk !== lead.phone_key ? pk : null, email: f.email !== norm(lead.email) ? f.email : null, handle: null });
  if (clash && clash.id !== lead.id) {
    throw new LeadError(viewer.admin ? `Lead #${clash.id} already has that phone or email. Merge them instead.` : 'Another lead already has that phone or email. Ask the owner to merge them.', 'duplicate', { existingId: viewer.admin ? clash.id : null });
  }
  const set = [], p = [lead.id];
  const map = { contactName: ['contact_name', f.contactName], company: ['company', f.company], phone: ['phone', f.phone],
    email: ['email', f.email], wanted: ['wanted', f.wanted], wantedCategory: ['wanted_category', f.wantedCategory],
    estValue: ['est_value', f.estValue], nextStep: ['next_step', f.nextStep], nextStepAt: ['next_step_at', f.nextStepAt],
    address: ['address', f.address], temperature: ['temperature', f.temperature], side: ['side', f.side] };
  for (const [k, [col, v]] of Object.entries(map)) {
    if (!(k in input)) continue; // only what was sent, so nothing is blanked by accident
    p.push(v); set.push(`${col} = $${p.length}`);
    if (k === 'phone') { p.push(pk); set.push(`phone_key = $${p.length}`); }
  }
  if (set.length) await query(`UPDATE leads SET ${set.join(', ')}, updated_at = now() WHERE id = $1`, p);
  return { ok: true };
}

/** Admin: one person entered twice. The first keeps its details; blanks are filled from the second. */
export async function mergeLeads(keepId, dropId, viewer) {
  if (!viewer?.admin) throw new LeadError('Only the owner can merge.', 'denied');
  await ensureCrmHubSchema();
  const keep = Number(keepId), drop = Number(dropId);
  if (!keep || !drop || keep === drop) throw new LeadError('Pick two different leads.');
  const { rows } = await query('SELECT * FROM leads WHERE id = ANY($1::int[])', [[keep, drop]]);
  const a = rows.find((r) => r.id === keep), b = rows.find((r) => r.id === drop);
  if (!a || !b) throw new LeadError('Lead not found.', 'notfound');
  // A partner's lead carries their commission claim; folding it away would lose it.
  if (b.partner_email) throw new LeadError('The second one is a partner lead. Keep that one and merge the other into it.', 'partner');
  await query('UPDATE lead_activities SET lead_id = $1 WHERE lead_id = $2', [keep, drop]);
  await query('UPDATE lead_inbox SET lead_id = $1 WHERE lead_id = $2', [keep, drop]);
  await query('DELETE FROM leads WHERE id = $1', [drop]);
  const fill = ['company', 'contact_name', 'email', 'phone', 'phone_key', 'company_key', 'address', 'handle', 'wanted', 'wanted_category', 'est_value', 'owner_email', 'customer_id', 'inbound_at', 'inbound_channel', 'next_step', 'next_step_at'];
  const cols = fill.filter((c) => c in a && a[c] == null && b[c] != null);
  if (cols.length) await query(`UPDATE leads SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [keep, ...cols.map((c) => b[c])]);
  await query(`INSERT INTO lead_activities (lead_id, kind, notes, by_email, by_name) VALUES ($1,'note',$2,$3,$4)`,
    [keep, `Merged lead #${drop} (${b.contact_name || b.company || b.phone || 'no name'}) into this one.`, norm(viewer.email), viewer.name || null]);
  return { ok: true };
}

/** Many at once. Admin assigns; anyone may close their own as lost. */
export async function bulk(ids, action, value, viewer) {
  await ensureCrmHubSchema();
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Boolean))].slice(0, 500);
  if (!list.length) throw new LeadError('Tick some leads first.');
  if (action === 'assign') {
    if (!viewer?.admin) throw new LeadError('Only the owner assigns leads.', 'denied');
    const owner = norm(value) || null;
    const { rowCount, affectedRows } = await query(
      `UPDATE leads SET owner_email = $2, assigned_by = $3, assigned_at = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END,
              accepted_at = NULL, updated_at = now() WHERE id = ANY($1::int[])`, [list, owner, norm(viewer.email)]);
    return { ok: true, done: rowCount ?? affectedRows ?? list.length };
  }
  if (action === 'lost') {
    if (!LOST_REASONS.some(([k]) => k === value)) throw new LeadError('Say why.', 'reason');
    const params = [list, value];
    const { rows } = await query(
      `UPDATE leads AS l SET stage = 'lost', lost_reason = $2, last_activity_at = now(), updated_at = now()
        WHERE l.id = ANY($1::int[]) AND ${OPEN}${scope(viewer, params)} RETURNING l.id`, params);
    return { ok: true, done: rows.length };
  }
  throw new LeadError('Unknown action.');
}

const csvCell = (v) => {
  let s = v instanceof Date ? v.toISOString() : String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // a spreadsheet must not run what a stranger typed
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Admin: the whole book as a file, so it is never locked in here. */
export async function exportCsv(viewer) {
  if (!viewer?.admin) throw new LeadError('Only the owner can download the list.', 'denied');
  await ensureCrmHubSchema();
  const { rows } = await query(`SELECT ${COLS} FROM leads l ORDER BY l.id`);
  const head = ['id', 'side', 'contact_name', 'company', 'phone', 'email', 'source', 'source_detail', 'inbound_channel', 'stage', 'lost_reason', 'wanted', 'est_value', 'owner_email', 'created_at', 'last_activity_at', 'next_step_at'];
  return [head.join(','), ...rows.map((r) => head.map((c) => csvCell(r[c])).join(','))].join('\r\n');
}

// Closed leads of this person that no live sale holds closed any more. Same matching and dates as closeBought.
const UNSOLD = `l.stage = 'won'
  AND NOT EXISTS (SELECT 1 FROM ${SALES} s WHERE s.created_at >= COALESCE(l.inbound_at, l.created_at) - interval '12 hours'
    AND ((length(s.phone) = 10 AND ${ten('l.phone')} = s.phone) OR s.email = lower(l.email)
      OR s.email = (SELECT lower(c.email) FROM customers c WHERE c.id = l.customer_id)))`;

/** The contact on an invoice. Read BEFORE deleting one, or there is nobody left to ask about. */
export async function invoiceContact(invoiceId) {
  return query('SELECT i.email, o.phone FROM invoices i LEFT JOIN orders o ON o.id = i.order_id WHERE i.id = $1', [invoiceId])
    .then((r) => r.rows[0] || {}).catch(() => ({}));
}

/** Who to ask about after a sale is voided or deleted: their closed leads with no other sale behind them. */
export async function leadsToAskAfterCancel({ phone, email } = {}) {
  if (!hasDb()) return [];
  const digits = String(phone || '').replace(/\D/g, '').slice(-10);
  return query(
    `SELECT l.id, COALESCE(l.contact_name, l.company, l.phone, l.email) AS name FROM leads l
      WHERE ${UNSOLD} AND ((length($1) = 10 AND ${ten('l.phone')} = $1) OR lower(l.email) = $2)`,
    [digits, norm(email) || null]
  ).then((r) => r.rows).catch((e) => { console.error('crm after-cancel lookup failed', e.message); return []; });
}

/** The answer to that question: back to open, or lost with a reason. Only a lead no live sale holds closed. */
export async function settleLeadAfterCancel(id, { lostReason } = {}, viewer) {
  if (lostReason && !LOST_REASONS.some(([k]) => k === lostReason)) throw new Error('Pick why it was lost.');
  const stage = lostReason ? 'lost' : 'contacted';
  const { rows } = await query(
    `UPDATE leads SET stage = $2, lost_reason = $3, last_activity_at = now(), updated_at = now()
      WHERE id IN (SELECT l.id FROM leads l WHERE l.id = $1 AND ${UNSOLD}) RETURNING id`,
    [Number(id) || 0, stage, lostReason || null]
  );
  if (!rows.length) throw new Error('That lead is not waiting for an answer.');
  const note = lostReason ? `Sale cancelled. Marked lost: ${LOST_REASONS.find(([k]) => k === lostReason)[1]}` : 'Sale cancelled. Lead reopened.';
  await query(`INSERT INTO lead_activities (lead_id, kind, notes, by_email, by_name, occurred_at) VALUES ($1,'note',$2,$3,$4,now())`,
    [rows[0].id, note, norm(viewer?.email) || null, viewer?.name || null]);
  return { ok: true, stage };
}
