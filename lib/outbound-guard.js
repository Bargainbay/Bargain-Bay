// The cross-check that runs BEFORE any message a machine sends to a person
// (owner's standing rule, 2026-12-17): the RS Manager's message to dispatch, the
// receptionist's texts to a caller. A prompt can ask a model to "check
// everything first"; this is the part that makes it impossible not to.
//
// It reads what OUR OWN records say about the person / stop / order the message
// is about, and returns what it looked at (`checked`), anything that contradicts
// sending (`conflicts`) and anything it could not read (`unreadable`).
//
//   ok = no conflicts AND nothing unreadable.   FAILS CLOSED: if a record that
//   matters cannot be read, nothing is sent. (The opposite of the fake-order
//   defences, on purpose: a wrong or doubled message to a person costs more than
//   one that goes out a few minutes later through a human.)
//
// WHAT IT CANNOT SEE, and says so every time (`notSeen`): Indeed, the Gmail
// inboxes, Facebook / Instagram threads and the phone-system call logs are not
// stored in this database, so no function here can read them. They are returned
// in every result so the screen / the model has to tell the person they were not
// checked, instead of letting silence read as "all clear". Wiring one of them in
// means adding a reader here and moving it from `notSeen` to `checked`.
import { hasDb, query } from './db';
import { phoneKey } from './constants';
import { getOrderByNumber } from './orders';

export const NOT_SEEN = [
  'Indeed messages',
  'Gmail inboxes',
  'Facebook / Instagram threads',
  'phone-system call logs'
];

export const WINDOW_MINUTES = 30;

const fold = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Pure: is `body` the same message as something already sent (case/punctuation blind)? */
export function sameMessage(a, b) {
  const x = fold(a), y = fold(b);
  if (!x || !y) return false;
  return x === y || (x.length > 20 && (x.startsWith(y) || y.startsWith(x)));
}

/**
 * @param {object} p
 * @param {'dispatch'|'sms'|'email'} p.channel
 * @param {string} [p.body]          what is about to be sent
 * @param {number} [p.jobId]         the stop it is about
 * @param {string} [p.orderNumber]   the order it is about
 * @param {string} [p.phone]         the recipient (customer-facing sends)
 * @param {string} [p.email]
 * @param {boolean} [p.customerFacing]  also refuse for a cancelled/refunded order
 */
export async function crossCheck(p = {}) {
  const checked = [];
  const conflicts = [];
  const unreadable = [];
  const body = String(p.body || '');

  if (!hasDb()) {
    unreadable.push('the database');
    return { ok: false, checked, conflicts, unreadable, notSeen: NOT_SEEN };
  }

  // 1. The stop: does it exist, and has the office already been told this?
  if (p.jobId) {
    try {
      const j = await query('SELECT id, job_number, status FROM jobs WHERE id = $1', [p.jobId]);
      if (!j.rows.length) unreadable.push(`stop #${p.jobId} (not found)`);
      else {
        checked.push(`stop ${j.rows[0].job_number} (${j.rows[0].status})`);
        const ev = await query(
          `SELECT detail, by_name, at FROM job_events
            WHERE job_id = $1 AND at > now() - make_interval(mins => $2::int)
            ORDER BY at DESC LIMIT 25`,
          [p.jobId, WINDOW_MINUTES]
        );
        checked.push(`${ev.rows.length} event(s) on that stop in the last ${WINDOW_MINUTES} min`);
        const dup = ev.rows.find((e) => sameMessage(String(e.detail || '').replace(/^Driver message:\s*/i, ''), body));
        if (dup) conflicts.push(`dispatch was already told this on that stop (${dup.by_name || 'someone'}, within ${WINDOW_MINUTES} min)`);
      }
    } catch (e) { unreadable.push(`the stop history (${e.message})`); }
  }

  // 2. The order: does it exist, and is it still live?
  if (p.orderNumber) {
    try {
      const o = await getOrderByNumber(String(p.orderNumber).trim());
      if (!o) conflicts.push(`no order ${p.orderNumber} on file`);
      else {
        checked.push(`order ${o.order_number || p.orderNumber} (${o.status})`);
        if (p.customerFacing && ['cancelled', 'refunded'].includes(o.status)) conflicts.push(`order ${p.orderNumber} is ${o.status}`);
      }
    } catch (e) { unreadable.push(`the order (${e.message})`); }
  }

  // 3. The person: has a human or this machine already been in touch lately?
  const key = p.phone ? phoneKey(p.phone) : null;
  const mail = p.email ? String(p.email).trim().toLowerCase() : null;
  if (key || mail) {
    try {
      const c = await query(
        `SELECT id FROM customers WHERE ($1::text IS NOT NULL AND phone_key = $1) OR ($2::text IS NOT NULL AND lower(email) = $2) LIMIT 5`,
        [key, mail]
      );
      if (!c.rows.length) checked.push('no customer record yet for that number / email');
      else {
        const ids = c.rows.map((r) => r.id);
        const a = await query(
          `SELECT kind, body, by_email, by_name, at FROM customer_activity
            WHERE customer_id = ANY($1::int[]) AND at > now() - make_interval(mins => $2::int)
            ORDER BY at DESC LIMIT 25`,
          [ids, WINDOW_MINUTES]
        );
        checked.push(`${a.rows.length} contact(s) logged for them in the last ${WINDOW_MINUTES} min`);
        const person = a.rows.find((r) => r.by_email && ['call', 'email', 'sms', 'note'].includes(r.kind));
        if (person) conflicts.push(`${person.by_name || person.by_email} already dealt with them within ${WINDOW_MINUTES} min — leave it to them`);
        const dup = a.rows.find((r) => sameMessage(r.body, body));
        if (dup) conflicts.push(`this was already sent within ${WINDOW_MINUTES} min`);
      }
    } catch (e) { unreadable.push(`the customer record (${e.message})`); }
  }

  return { ok: !conflicts.length && !unreadable.length, checked, conflicts, unreadable, notSeen: NOT_SEEN };
}

/** One plain sentence for a read-back, or for the model to say out loud. */
export function describeCheck(r) {
  const seen = r.checked.length ? `Checked ${r.checked.join('; ')}.` : 'Nothing could be checked.';
  return `${seen} Not visible to me, so not checked: ${r.notSeen.join(', ')}.`;
}

/** Why it was refused, as one sentence. */
export function refusal(r) {
  const why = [...r.conflicts, ...r.unreadable.map((u) => `could not read ${u}`)].join('; ');
  return `Held back: ${why}.`;
}
