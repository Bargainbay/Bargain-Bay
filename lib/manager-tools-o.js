// What the SYSTEM did on its own: the texts and emails it sent, who is waiting for
// a call, who asked to visit, and what was switched on lately. All read only.
import { query } from './db';
import { formatPhone } from './constants';
import { newSince } from './whats-new';

const S = (properties = {}) => ({ type: 'object', properties, required: [] });

export const TOOLS_O = [
  { name: 'system_messages', description: 'Texts and emails the SYSTEM sent by itself or for staff (alerts like "Lead not called", reminders, reports, customer messages). Use it FIRST whenever he asks about a text, alert or email he got, or what was sent to somebody. Read only.', input_schema: S({ q: { type: 'string', description: 'A name, phone number, email or words to look for. Leave out for the latest.' }, days: { type: 'number', description: 'How far back, default 3, most 60.' } }) },
  { name: 'leads_and_visits', description: 'Who is waiting for a call back (the 10-minute lead queue, which rep has each, how many times missed) and who asked on the website to come in and see something. Use it when he asks who a lead is, why it was not called, or about visit or booking requests. Read only.', input_schema: S() },
  { name: 'whats_new', description: 'What has been switched on or changed in the system lately and how it works. Use it when he asks "since when do we do that?" or "how does that work?". Read only.', input_schema: S() }
];
export const NAMES_O = new Set(TOOLS_O.map((t) => t.name));
export const readBackO = (name) => name;

const when = (d) => new Date(d).toLocaleString('en-CA', { timeZone: 'America/Toronto', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const digits = (s) => String(s || '').replace(/\D/g, '');

export async function ownerNumbers(env = process.env) {
  const { callers } = await import('./manager-policy');
  const { getSetting } = await import('./settings');
  const saved = env.MANAGER_CALL_TO || (await getSetting('manager_call_to', '').catch(() => ''));
  return new Set([saved, ...callers(env).filter((c) => /owner|sai/i.test(c.name)).map((c) => c.number)]
    .map((n) => digits(n).slice(-10)).filter((n) => n.length === 10));
}

export async function sentMessages({ q = '', days = 3, limit = 25 } = {}) {
  const d = Math.min(Math.max(Number(days) || 3, 1), 60);
  const like = String(q || '').trim();
  const num = digits(like).length >= 7 ? digits(like).slice(-10) : '';
  const { rows } = await query(
    `SELECT at, channel, to_addr, subject, body, ok FROM system_messages
      WHERE at > now() - ($1 || ' days')::interval
        AND ($2 = '' OR concat_ws(' ', to_addr, subject, body) ILIKE '%' || $2 || '%'
             OR ($3 <> '' AND regexp_replace(concat_ws(' ', to_addr, body), '\\D', '', 'g') LIKE '%' || $3 || '%'))
      ORDER BY at DESC LIMIT $4`, [String(d), like, num, limit]);
  const owner = await ownerNumbers();
  return rows.map((r) => ({
    at: when(r.at), how: r.channel === 'sms' ? 'text' : 'email',
    to: owner.has(digits(r.to_addr).slice(-10)) ? 'him' : r.to_addr,
    said: String(r.body || r.subject || '').slice(0, 400), ...(r.ok ? {} : { failed: true })
  }));
}

export async function waitingLeads() {
  const { rows } = await query(
    `SELECT name, phone_key, source, state, assigned_to, misses, attempts, lead_created_at, owner_alerted_at
       FROM flow_lead_items WHERE closed_at IS NULL AND state <> 'done'
      ORDER BY misses DESC, lead_created_at LIMIT 25`);
  return rows.map((r) => ({
    name: r.name || 'no name', phone: r.phone_key ? formatPhone(r.phone_key) : null, from: r.source, status: r.state,
    with: r.assigned_to || 'nobody', missed: r.misses, tries: r.attempts, came_in: when(r.lead_created_at),
    ...(r.owner_alerted_at ? { he_was_texted: when(r.owner_alerted_at) } : {})
  }));
}

export async function visitRequests() {
  const { rows } = await query(
    `SELECT title, note, created_at FROM customer_tasks
      WHERE created_by = 'web:visit' AND done_at IS NULL ORDER BY due_on, id LIMIT 20`);
  return rows.map((r) => ({ asked: r.title, details: r.note, sent: when(r.created_at), confirmed_by_a_person: false }));
}

export async function runToolO(name, i = {}) {
  if (name === 'whats_new') return { changes: newSince(45) };
  const read = async (fn) => { try { return await fn(); } catch (e) { return { could_not_read: String(e.message || e).slice(0, 150) }; } };
  if (name === 'system_messages') {
    return { messages: await read(() => sentMessages(i)), note: 'Recording began December 14, 2026. Anything sent before that is not here.' };
  }
  if (name === 'leads_and_visits') return { waiting_for_a_call: await read(waitingLeads), open_visit_requests: await read(visitRequests) };
  return { error: 'Unknown tool.' };
}
