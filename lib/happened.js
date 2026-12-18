// What has already happened with somebody, worked out from what is on record:
// calls (RingCentral), Instagram messages, orders, invoices, follow-ups and the
// giveaway. The manager asks this before saying anyone is still waiting.
import { hasDb, query } from './db';
import { phoneKey, formatPhone } from './constants';
import { ringCentralKeys, callLog } from './ringcentral';
import { completeTask } from './crm';

const rows = async (sql, args = []) => { try { return (await query(sql, args)).rows; } catch (e) { console.error('happened', e.message); return []; } };
const when = (d) => new Date(d).toLocaleString('en-CA', { timeZone: 'America/Toronto', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Follow-ups whose job is already done: the invoice is settled, or the quote is closed. */
export async function closeSettled() {
  if (!hasDb()) return { closed: 0 };
  const done = await rows(
    `SELECT t.id, 'invoice ' || i.status AS why FROM customer_tasks t JOIN invoices i ON i.number = substring(t.title from 'INV-[0-9]+')
      WHERE t.done_at IS NULL AND t.title LIKE 'Collect INV-%' AND i.status IN ('paid','void','refunded')
     UNION ALL
     SELECT t.id, 'quote ' || q.status FROM customer_tasks t JOIN quotes q ON q.number = split_part(t.title, ' ', 3)
      WHERE t.done_at IS NULL AND t.title LIKE 'Chase quote %' AND q.status <> 'open'`);
  let closed = 0;
  for (const t of done) if ((await completeTask(t.id, { by: 'system', outcome: t.why })).ok) closed++;
  return { closed };
}

/** Everything on record about a name, phone number, Instagram handle, order or invoice number. */
export async function whatHappened(search, { log = callLog, ready = ringCentralKeys, now = new Date() } = {}) {
  const q = String(search || '').trim().replace(/^@/, '').slice(0, 80);
  if (q.length < 3 || !hasDb()) return { error: 'Give me a name, phone number, Instagram name or order number.' };
  const like = `%${q.replace(/[%_\\]/g, '')}%`;
  const digits = q.replace(/\D/g, '');
  const tail = digits.length >= 10 ? `%${digits.slice(-10)}` : null;
  const orders = await rows(
    `SELECT order_number, name, phone, status, delivery_method, delivered_at, delivery_date FROM orders
      WHERE name ILIKE $1 OR order_number ILIKE $1 OR ($2::text IS NOT NULL AND regexp_replace(coalesce(phone,''), '\\D', '', 'g') LIKE $2)
      ORDER BY created_at DESC LIMIT 5`, [like, tail]);
  const customers = await rows(
    `SELECT id, name, phone_key FROM customers WHERE name ILIKE $1 OR ($2::text IS NOT NULL AND phone_key LIKE $2) ORDER BY updated_at DESC LIMIT 3`, [like, tail]);
  const ids = customers.map((c) => c.id);
  const invoices = await rows(
    `SELECT i.number, i.name, i.status, i.total::float8 AS total, coalesce((SELECT sum(p.amount) FROM invoice_payments p WHERE p.invoice_id=i.id),0)::float8 AS paid
       FROM invoices i WHERE i.name ILIKE $1 OR i.number ILIKE $1 ORDER BY i.id DESC LIMIT 5`, [like]);
  const history = ids.length ? await rows('SELECT at, by_name, body FROM customer_activity WHERE customer_id = ANY($1) ORDER BY at DESC LIMIT 12', [ids]) : [];
  const openTasks = ids.length ? await rows('SELECT title FROM customer_tasks WHERE customer_id = ANY($1) AND done_at IS NULL LIMIT 8', [ids]) : [];
  const chat = await rows(
    `SELECT t.username, m.source, m.body, m.at FROM ig_threads t JOIN ig_messages m ON m.igsid = t.igsid
      WHERE t.username ILIKE $1 OR t.name ILIKE $1 ORDER BY m.at DESC, m.id DESC LIMIT 8`, [like]);
  const giveaway = await rows(
    `SELECT e.handle, d.draw_date::text AS day, d.status FROM twelve_days_draws d JOIN twelve_days_entrants e ON e.id = d.entrant_id
      WHERE e.handle ILIKE $1 ORDER BY d.draw_date DESC LIMIT 5`, [like]);

  const phones = new Set([...orders.map((o) => phoneKey(o.phone || '')), ...customers.map((c) => c.phone_key), phoneKey(digits)].filter(Boolean));
  let calls = [], callsNote = '';
  if (phones.size && ready()) {
    try {
      calls = (await log(new Date(now.getTime() - 14 * 86400000)))
        .filter((c) => phones.has(phoneKey((c.direction === 'Outbound' ? c.to : c.from)?.phoneNumber || '')))
        .slice(0, 8)
        .map((c) => `${when(c.startTime)}: ${c.direction === 'Outbound' ? `${c.from?.name || 'we'} called them` : 'they called us'}, ${c.result || 'unknown'}, ${Math.round((c.duration || 0) / 60)} min`);
    } catch (e) { callsNote = 'The phone system could not be read just now.'; console.error('happened calls', e.message); }
  }
  const money = (n) => `$${Number(n || 0).toFixed(2)}`;
  return {
    searched: q,
    orders: orders.map((o) => `${o.order_number} ${o.name || ''}: ${o.status}${o.delivered_at ? `, handed over ${when(o.delivered_at)}` : ''}${o.delivery_method === 'pickup' ? ' (pickup)' : ''}`),
    invoices: invoices.map((i) => `${i.number} ${i.name || ''}: ${i.status}, ${money(i.paid)} paid of ${money(i.total)}`),
    calls,
    instagram: chat.reverse().map((m) => `${when(m.at)} ${m.source === 'customer' ? `@${m.username} wrote` : 'we wrote'}: ${String(m.body || '(attachment)').slice(0, 160)}`),
    giveaway: giveaway.map((g) => `@${g.handle} drawn for ${g.day}: ${g.status}${g.status === 'selected' ? ' (waiting on the page; check giveaway_answers for what they wrote back)' : ''}`),
    history: history.map((a) => `${when(a.at)} ${a.by_name || ''}: ${String(a.body || '').slice(0, 160)}`),
    open_follow_ups: openTasks.map((t) => t.title),
    note: [callsNote, 'Personal cellphones and in-person pickups nobody recorded do not show. A reply on Instagram means they responded, even if a page still says waiting. Phone numbers: ' + ([...phones].map((p) => formatPhone(p)).join(', ') || 'none found')].filter(Boolean).join(' ')
  };
}
