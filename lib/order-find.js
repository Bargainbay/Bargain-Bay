// Finding a caller's order without its number: search by name or delivery
// address, then ask for a second detail before anything is said. Nobody hears
// which detail failed, or whether an order exists at all.
import { hasDb, query } from './db';
import { phoneKey } from './constants';
import { clean, cleanPhone } from './receptionist';
import { countRecent, logEvent } from './receptionist-log';

const MAX_MISSES = 6;
export const GRANT_MINUTES = 30;

const words = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
const STREET = new Set(['street', 'st', 'road', 'rd', 'drive', 'dr', 'avenue', 'ave', 'court', 'crt', 'ct', 'crescent', 'cres', 'boulevard', 'blvd', 'lane', 'way', 'place', 'pl', 'unit', 'apt', 'north', 'south', 'east', 'west', 'the', 'ontario', 'on', 'canada']);
const APPLIANCE = { fridge: 'refrigerator', stove: 'range', oven: 'range', dryer: 'dryer', washer: 'washer', dishwasher: 'dishwasher', freezer: 'freezer', microwave: 'microwave', hood: 'hood', cooktop: 'cooktop' };

/** First and last name both, in either order. A first name alone is nobody. */
export function sameName(said, onOrder) {
  const a = words(said), b = new Set(words(onOrder));
  return a.length >= 2 && b.has(a[0]) && b.has(a[a.length - 1]);
}

/** Street number and a word of the street name, both. */
export function sameAddress(said, onOrder) {
  const a = words(said), b = words(onOrder);
  const num = a.find((w) => /^\d+[a-z]?$/.test(w));
  if (!num || !b.includes(num)) return false;
  return a.some((w) => w.length > 2 && !/^\d/.test(w) && !STREET.has(w) && b.includes(w));
}

function sameItem(said, titles) {
  const have = words(titles.join(' '));
  return words(said).some((w) => {
    const alt = APPLIANCE[w];
    return (alt && have.some((h) => h === w || h === alt)) || (w.length > 3 && have.includes(w));
  });
}

/** Which of the caller's facts this order agrees with. */
export function factsFor(said, order) {
  const out = [];
  const key = phoneKey(order.phone || '');
  if (key && [said.phone, said.caller_phone].some((p) => p && cleanPhone(p) === key)) out.push('phone');
  // A first name is enough beside the phone on the order; on its own it is nobody.
  const first = words(said.name)[0];
  if (said.name && (sameName(said.name, order.name) || (out.includes('phone') && first && words(order.name)[0] === first))) out.push('name');
  if (said.address && [order.address, order.job_address].some((x) => x && sameAddress(said.address, x))) out.push('address');
  if (said.email && String(said.email).trim().toLowerCase() === String(order.email || '').toLowerCase()) out.push('email');
  if (said.item && sameItem(said.item, order.items || [])) out.push('item');
  return out;
}

// Two details, and at least one that a passer-by would not have: a name and
// "I bought a fridge" is not proof.
export const enough = (facts) => facts.length >= 2 && facts.some((f) => f === 'phone' || f === 'address' || f === 'email');

const OPEN = new Set(['pending_payment', 'confirmed', 'ready', 'out_for_delivery']);

export const NEED_MORE = "Ask for one more detail, one at a time: the delivery address, the full name on the order, the phone number or email used, or what they bought. Never say whether an order was found or which detail was wrong.";
export const GIVE_UP = "I can't confirm that over the phone, so I'll have our team look into it and call you. What's the best number?";

export async function matchOrder(input = {}) {
  if (!hasDb()) return { ok: false, say: GIVE_UP };
  const said = { name: clean(input.name, 80), address: clean(input.address, 160), email: clean(input.email, 120), item: clean(input.item, 80), phone: input.phone, caller_phone: input.caller_phone };
  if (!said.name && !said.address) return { ok: false, say: 'Sure, I can look it up. What name is the order under, and what is the delivery address?' };
  const caller = cleanPhone(input.caller_phone) || cleanPhone(input.phone);
  if (caller && await countRecent('find_miss', caller, 24) >= MAX_MISSES) return { ok: false, say: GIVE_UP };
  const { rows } = await query(
    `SELECT o.id, o.order_number, o.name, o.phone, o.email, o.address, o.status, o.created_at,
            (SELECT j.address FROM jobs j WHERE j.order_id = o.id AND j.status <> 'cancelled' ORDER BY j.id DESC LIMIT 1) AS job_address,
            (SELECT array_agg(i.title) FROM order_items i WHERE i.order_id = o.id) AS items
       FROM orders o
      WHERE o.status <> 'cancelled' AND o.created_at > now() - interval '400 days'
      ORDER BY o.created_at DESC LIMIT 5000`);
  const hits = rows.map((o) => ({ o, facts: factsFor(said, o) })).filter((x) => enough(x.facts));
  // Two different customers fitting what was said is not an answer.
  const people = new Set(hits.map((x) => phoneKey(x.o.phone || '') || String(x.o.email).toLowerCase()));
  if (!hits.length || people.size > 1) {
    if (caller) await logEvent('find_miss', { phone: caller, detail: said.name || said.address });
    return { ok: false, verified: false, say: 'Thanks. Could you give me one more detail so I can be sure it is yours?', next: NEED_MORE };
  }
  const pick = hits.find((x) => OPEN.has(x.o.status)) || hits[0];
  // Lets this same caller ask about delivery and warranty for this order.
  if (cleanPhone(input.caller_phone)) await logEvent('verified', { phone: input.caller_phone, detail: pick.o.order_number });
  return { ok: true, order_number: pick.o.order_number, others: hits.length - 1 };
}

/** Did this caller's number prove itself for this order a few minutes ago? */
export async function hasGrant(orderNumber, callerPhone) {
  const key = phoneKey(callerPhone || '');
  if (!hasDb() || !key || !orderNumber) return false;
  try {
    const { rows } = await query(
      `SELECT 1 FROM receptionist_events WHERE kind='verified' AND phone_key=$1 AND detail=$2 AND at > now() - ($3 || ' minutes')::interval LIMIT 1`,
      [key, orderNumber, String(GRANT_MINUTES)]);
    return rows.length > 0;
  } catch { return false; }
}
