// What a driver or employee texts back. It used to be dropped unless it said
// DONE, so "where are you?" was asked and the answer went nowhere. Every reply is
// now kept, passed to the owner by text and readable by the Manager.
//
// The sender is matched on their number against OUR staff records only. The words
// are information from a person, never an instruction to anything.
import { query, hasDb } from './db';
import { sendSms } from './sms';
import { findStaff } from './staff-texts';
import { phoneKey, formatPhone } from './constants';

// Carrier keywords keep their own handling (consent, lockout warnings).
const KEYWORD = /^\s*(stop|stopall|unsubscribe|cancel|end|quit|start|unstop|help|info)\s*[.!]*\s*$/i;
const FORWARDS_PER_HOUR = 40;

let ready;
export function ensureReplyStore() {
  ready ||= query(`CREATE TABLE IF NOT EXISTS staff_replies (
      id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), name text NOT NULL, email text,
      phone text NOT NULL, body text NOT NULL, answering text, sid text UNIQUE)`)
    .catch((e) => { ready = null; throw e; });
  return ready;
}

/** Returns what to text back, or null when the sender is not staff (or sent a keyword). */
export async function staffReply(from, body, { media = [], sid = null, sms = sendSms, owner = null } = {}) {
  const key = phoneKey(from);
  if (!key || !hasDb() || KEYWORD.test(body || '')) return null;
  const { matches } = await findStaff(String(key).replace(/\D/g, '').slice(-10));
  const who = matches.find((m) => m.phoneKey === key);
  if (!who) return null;
  const words = [String(body || '').trim().slice(0, 600), media.length ? '(sent a photo)' : ''].filter(Boolean).join(' ');
  if (!words) return null;
  await ensureReplyStore();

  // What we last asked them, so "20 mins" means something.
  let answering = null;
  try {
    const { rows } = await query(
      `SELECT body FROM staff_texts WHERE to_phone = $1 AND status = 'sent' AND at > now() - interval '12 hours' ORDER BY at DESC, id DESC LIMIT 1`, [key]);
    answering = rows[0]?.body?.slice(0, 300) || null;
  } catch { /* no log, no context */ }

  const { rows: [row] } = await query(
    `INSERT INTO staff_replies (name, email, phone, body, answering, sid) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (sid) DO NOTHING RETURNING id`, [who.name, who.email || null, key, words, answering, sid]);
  if (!row) return '';   // Twilio retrying the same message

  const { rows: [n] } = await query(`SELECT count(*)::int AS n FROM staff_replies WHERE at > now() - interval '1 hour'`);
  const to = owner || await (await import('./manager-call')).managerTarget().catch(() => null);
  if (to && phoneKey(to) !== key && n.n <= FORWARDS_PER_HOUR) {
    const asked = answering ? `\n(after: ${answering.replace(/\s+/g, ' ').slice(0, 90)})` : '';
    const r = await sms({ to, body: `${who.name} ${formatPhone(key)} texted: ${words.slice(0, 400)}${asked}` }).catch(() => ({ ok: false }));
    if (r?.ok) return 'Got it, passed on.';
  }
  return 'Got it.';
}

/** Replies from the last `hours`, newest first, for one person or everyone. */
export async function recentReplies({ who = '', hours = 24, limit = 20 } = {}) {
  if (!hasDb()) return [];
  await ensureReplyStore();
  const { rows } = await query(
    `SELECT at, name, body, answering FROM staff_replies
      WHERE at > now() - ($1::int * interval '1 hour') AND ($2 = '' OR lower(name) LIKE '%' || $2 || '%')
      ORDER BY at DESC, id DESC LIMIT $3`,
    [Math.min(168, Math.max(1, Number(hours) || 24)), String(who || '').trim().toLowerCase(), Math.min(40, limit)]);
  return rows;
}
