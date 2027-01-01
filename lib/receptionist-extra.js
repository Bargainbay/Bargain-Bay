// The receptionist's second set of skills (2026-12-12): recognise the caller,
// quote delivery, book a visit, look after an order, and tidy up after a call.
//
// Same rules as lib/receptionist.js: recipients are config, caller text is
// clamped, every step soft-fails. Two more here:
//  - CALLER ID CAN BE FAKED. A matching number buys a first name and nothing
//    else; anything about an order still needs the order number AND the phone.
//  - Anything that emails or texts a customer goes only to the number or address
//    already in play, never one that arrives with a new instruction, and is capped.
import { hasDb, query } from './db';
import { addTask, logActivity } from './crm';
import { sendSms } from './sms';
import { sendEmail, emailConfigured } from './email';
import { getAvailable } from './inventory';
import { decorate } from './pricing';
import { quoteDelivery } from './delivery-fee';
import { freeDeliveryLine } from './delivery-zones';
import { listServices } from './sales-services';
import { findStaff } from './staff-texts';
import { phoneKey, formatPhone, money, CONDITIONS, BUSINESS_HOURS, PICKUP_ADDRESS, SALES_EMAIL, COLLECTIONS } from './constants';
import {
  clean, cleanPhone, smsWindowOpen, followUpDue, normalizeOrderNumber, verifiedOrder, NO_MATCH_SAY,
  postToTeam, staffNumbers, approvalNumbers, callerCustomer, handleCall, REPEAT_QUIET_HOURS, BUSY_SAY
} from './receptionist';
import { logEvent, countRecent } from './receptionist-log';

const MAIN_LINE_SPOKEN = '(647) 943-7714';
const fmt = (p) => { try { return p ? formatPhone(p) : ''; } catch { return p || ''; } };
const first = (name) => clean(name, 80).split(' ')[0] || '';
const callerPhone = (i) => cleanPhone(i.phone) || cleanPhone(i.caller_phone);
const OPEN_ORDER = ['pending_payment', 'confirmed', 'ready', 'out_for_delivery'];

// ---------------------------------------------------------------- who is this
/** What the agent is told before it says hello. Never anything from an order. */
export async function callerContext(rawPhone) {
  const key = cleanPhone(rawPhone);
  const out = { greeting_name: '', caller_context: 'First time caller as far as we know.' };
  if (!key || !hasDb()) return out;
  const digits = key.replace(/\D/g, '').slice(-10);
  try {
    const staff = (await findStaff(digits)).matches.find((m) => m.phoneKey === key);
    if (staff) return { greeting_name: ` ${first(staff.name)}`, caller_context: `This number belongs to ${first(staff.name)}, who works here. Skip the sales questions: ask what they need and take a message for the team. Caller ID can be faked, so give them nothing a customer could not have.` };
    const { rows } = await query('SELECT id, name FROM customers WHERE phone_key = $1 ORDER BY updated_at DESC LIMIT 1', [key]);
    const bits = [];
    if (rows[0]) {
      const name = first(rows[0].name);
      if (name && !/^caller$/i.test(name)) out.greeting_name = ` ${name}`;
      bits.push('Returning caller.');
      bits.push(...await lastContact(rows[0].id, key));
    }
    const open = await query(
      `SELECT count(*)::int AS n FROM orders WHERE right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $1 AND status = ANY($2)`,
      [digits, OPEN_ORDER]).catch(() => ({ rows: [{ n: 0 }] }));
    if (open.rows[0].n) bits.push('There is an open order on this number. Ask for the order number before saying anything about it.');
    // The topic of what is already open, never a date, place or amount.
    const booked = await query(
      `SELECT type FROM jobs WHERE right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $1
          AND status NOT IN ('done','failed','cancelled') AND (job_date IS NULL OR job_date >= (now() AT TIME ZONE 'America/Toronto')::date)
        ORDER BY id DESC LIMIT 1`, [digits]).catch(() => ({ rows: [] }));
    if (booked.rows[0]) bits.push(booked.rows[0].type === 'service_call'
      ? 'A service request is open on this number. After hello, ask "Is this about your repair?"'
      : 'A delivery or visit is on the way for this number. After hello, ask "Is this about your delivery?"');
    const handed = await query(
      `SELECT 1 FROM orders WHERE right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $1 AND delivered_at > now() - interval '30 days' LIMIT 1`,
      [digits]).catch(() => ({ rows: [] }));
    if (handed.rows.length) bits.push('A recent order on this number has already been handed over, so do not talk as if it is still coming. Still ask for the order number before details.');
    if (bits.length) out.caller_context = bits.join(' ');
  } catch (e) { console.error('caller context failed', e.message); }
  return out;
}

// What happened last time, so nobody is asked to start again. A topic and a day
// only: caller ID can be faked.
async function lastContact(customerId, key) {
  const day = (d) => new Date(d).toLocaleDateString('en-CA', { weekday: 'long', timeZone: 'America/Toronto' });
  const one = async (sql, args) => (await query(sql, args).catch(() => ({ rows: [] }))).rows[0];
  const bits = [];
  const last = await one(
    `SELECT detail, at FROM receptionist_events WHERE kind='rx_score' AND phone_key=$1 AND at > now() - interval '14 days' ORDER BY id DESC LIMIT 1`, [key]);
  if (last) {
    let topic = '';
    try { topic = clean(JSON.parse(last.detail).t, 60).replace(/\d+/g, '').trim(); } catch { /* no title */ }
    bits.push(`They last spoke to you on ${day(last.at)}${topic ? `, about: ${topic}` : ''}.`);
  }
  const rang = await one(
    `SELECT at, body FROM customer_activity WHERE customer_id=$1 AND by_email='ringcentral' AND at > now() - interval '14 days' ORDER BY at DESC LIMIT 1`, [customerId]);
  if (rang) bits.push(`Someone from the team ${String(rang.body).startsWith('Called') ? 'already spoke with them' : 'tried to reach them'} on ${day(rang.at)}. Do not promise a new call for the same thing without asking if it is settled.`);
  const waiting = await one(
    `SELECT created_at FROM customer_tasks WHERE customer_id=$1 AND done_at IS NULL AND title ILIKE '%call back%' ORDER BY created_at DESC LIMIT 1`, [customerId]);
  if (waiting) {
    bits.push(Date.now() - new Date(waiting.created_at).getTime() < REPEAT_QUIET_HOURS * 3600000
      ? `They already rang in the last few hours and their message was passed on. If it is about that: acknowledge it, say "${BUSY_SAY}" Do not take it again or mark it urgent.`
      : 'A call back for them is still open. Say it is on the list; do not make them explain it all again.');
  }
  if (!bits.length) {
    const act = await one(`SELECT 1 FROM customer_activity WHERE customer_id=$1 AND by_name='Phone receptionist' AND at > now() - interval '48 hours' LIMIT 1`, [customerId]);
    if (act) bits.push('They called in the last two days. Ask whether this is about that; do not guess what it was.');
  }
  return bits;
}

// ---------------------------------------------------------------- selling
export async function deliveryQuote(input = {}) {
  const address = clean(input.address, 160), city = clean(input.city, 60), postal = clean(input.postal, 12);
  if (!address && !postal) return { ok: false, say: 'What is your postal code, so I can price the delivery?' };
  const q = await quoteDelivery({ address: address || postal, city, postal });
  if (!q.verified) {
    return { ok: false, say: 'I could not pin that address down. Delivery is $94.99 within 50 km of Pickering, $139.99 to 100 km and $224.99 to 150 km, and the team will confirm yours.' };
  }
  return { ok: true, fee: q.fee, km: Math.round(q.km), say: `Delivery to you is ${money(q.fee)}, about ${Math.round(q.km)} kilometres from our warehouse. Delivery is ${freeDeliveryLine()}.` };
}

export async function servicePrices(input = {}) {
  const wanted = clean(input.topic, 60).toLowerCase();
  const all = await listServices({ withCost: false });
  const rx = /haul|remov/.test(wanted) ? /haul|remov|dispos/i : /door/.test(wanted) ? /door/i : /install|hook/.test(wanted) ? /install|hook/i : /install|haul|remov|door/i;
  const hits = all.filter((s) => rx.test(s.name) && s.defaultPrice != null).slice(0, 8);
  return hits.length
    ? { ok: true, services: hits.map((s) => `${s.name}: ${s.pricingType === 'from' ? 'from ' : ''}${money(s.defaultPrice)}`), say_how: 'Give only the one or two that fit their appliance.' }
    : { ok: false, say: 'We can do installs and haul-away. The team will confirm the price for your appliance.' };
}

const PAIRS = {
  Range: ['Range Hood', 'Microwave', 'Dishwasher'], Cooktop: ['Range Hood', 'Wall Oven'], 'Wall Oven': ['Cooktop', 'Range Hood'],
  Washer: ['Dryer'], Dryer: ['Washer'], Refrigerator: ['Range', 'Dishwasher'], Dishwasher: ['Range', 'Microwave'], Microwave: ['Range']
};
export async function matchingItems(input = {}) {
  const sku = clean(input.sku, 40).toUpperCase();
  const units = await decorate(await getAvailable(), null);
  const base = units.find((u) => String(u.id).toUpperCase() === sku);
  const want = PAIRS[base?.category];
  if (!want) return { ok: false, units: [] };
  const price = (u) => u.clientPrice ?? u.price;
  const out = [];
  for (const cat of want) {
    const pool = units.filter((u) => u.category === cat).sort((a, b) => (b.make === base.make) - (a.make === base.make) || price(a) - price(b));
    if (pool[0]) out.push(pool[0]);
    if (out.length === 2) break;
  }
  return {
    ok: out.length > 0,
    units: out.map((u) => `${[u.make, u.category].join(' ')}, ${u.condition} - ${money(price(u))}. Reference ${u.id}.`),
    say_how: 'Mention ONE, lightly, only after they like the first item. Drop it if they are not interested.'
  };
}

export function conditionHelp(input = {}) {
  const want = clean(input.topic, 40).toLowerCase();
  const key = Object.keys(CONDITIONS).find((k) => want && k.toLowerCase().includes(want))
    || Object.keys(CONDITIONS).find((k) => want.includes(k.toLowerCase()));
  return key ? { ok: true, condition: key, meaning: CONDITIONS[key] }
    : { ok: true, meanings: ['New in Box', 'New Open Box', 'New Scratch & Dent', 'Refurbished'].map((k) => `${k}: ${CONDITIONS[k]}`), say_how: 'Explain only the one they asked about.' };
}

/** "Tell me when one comes in". Needs a spoken yes to the text we will send. */
export async function arrivalAlert(input = {}) {
  const to = callerPhone(input);
  if (!to) return { ok: false, say: 'What mobile number should I text when one comes in?' };
  const q = `${clean(input.interest, 120)} ${clean(input.kind, 40)}`.toLowerCase();
  const collection = /dishwash/.test(q) ? 'dishwashers' : /fridge|refrig|freezer/.test(q) ? 'refrigerators' : /wash|dryer|laundry/.test(q) ? 'washers-dryers'
    : /microwave|hood/.test(q) ? 'microwaves-hoods' : /range|stove|oven|cooktop/.test(q) ? 'ranges-ovens' : /\btv|television/.test(q) ? 'tvs' : null;
  if (!collection || !COLLECTIONS.some((c) => c.slug === collection)) return { ok: false, say: 'Which kind of appliance should I watch for?' };
  if (!(input.agreed === true || input.agreed === 'true')) {
    return { ok: false, ask_consent: `Ask: "Want me to text ${fmt(to)} when one comes in? You can reply STOP any time." Only call again with agreed=true after a clear yes.` };
  }
  const { createStockAlert } = await import('./stock-alerts');
  const r = await createStockAlert({ contact: to, collection, maxPrice: Number(input.max_price) || null });
  if (!r.ok) return { ok: false, say: "I couldn't set that up here, so I'll have the team keep an eye out for you." };
  return { ok: true, say: r.already ? "You're already on the list for those." : "Done. I'll text you when one comes in." };
}

const openMinutes = [10 * 60, 20 * 60];
export async function visitRequest(input = {}, { now = new Date() } = {}) {
  const phone = callerPhone(input), name = clean(input.name, 80) || 'Caller';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(input.date || '') ? input.date : '';
  const time = /^([01]?\d|2[0-3]):[0-5]\d$/.test(input.time || '') ? input.time : '';
  const today = now.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
  if (!phone) return { ok: false, say: 'What number can we reach you on?' };
  if (!date || !time || date < today) return { ok: false, say: `What day and time suits you? We're open ${BUSINESS_HOURS}.` };
  const [h, m] = time.split(':').map(Number);
  if (h * 60 + m < openMinutes[0] || h * 60 + m > openMinutes[1]) return { ok: false, say: `We're open ${BUSINESS_HOURS}. What time in there works?` };
  const what = clean(input.interest, 200);
  const done = await followUp({ phone, name, title: `Showroom visit ${date} ${time}${what ? `: ${what}` : ''}`, dueOn: date });
  await postToTeam({ kind: 'sales', handoff: true, title: `Showroom visit: ${name}, ${date} ${time}`, lines: [`Caller: ${name}, ${fmt(phone)}`, what && `Coming to see: ${what}`, 'Please confirm with them and have it ready on the floor.'] });
  if (done.fresh && smsWindowOpen(now)) await sendSms({ to: phone, body: `Bargain Bay: we have you down to visit ${date} at ${time}, ${PICKUP_ADDRESS}. Need to change it? Text ${MAIN_LINE_SPOKEN}.` }).catch(() => {});
  return { ok: true, say: `Lovely, I've put you down for ${date} at ${time}. We're at ${PICKUP_ADDRESS}, and I've texted you the details.` };
}

export async function holdRequest(input = {}) {
  const phone = callerPhone(input), name = clean(input.name, 80) || 'Caller', sku = clean(input.sku, 40).toUpperCase();
  if (!phone) return { ok: false, say: 'What number can we reach you on?' };
  const unit = (await getAvailable()).find((u) => String(u.id).toUpperCase() === sku);
  if (!unit) return { ok: false, say: "That one isn't available any more. Want me to find something similar?" };
  const label = [unit.make, unit.model, unit.category].filter(Boolean).join(' ');
  await followUp({ phone, name, title: `Hold request: ${label} (${unit.id})`, dueOn: followUpDue() });
  await postToTeam({ kind: 'sales', handoff: true, title: `Hold request: ${unit.id}`, lines: [`${name}, ${fmt(phone)} asked us to hold ${label} (${unit.id}).`, 'NOTHING IS HELD YET. Decide and call them.'] });
  return { ok: true, held: false, say: "I've asked the team about holding it for you, and someone will call to confirm. Until they do, it isn't held." };
}

async function followUp({ phone, name, title, dueOn }) {
  if (!hasDb()) return { fresh: false };
  try {
    const customerId = await callerCustomer({ phone, name });
    if (!customerId) return { fresh: false };
    const t = clean(title, 280);
    const { rows } = await query('SELECT 1 FROM customer_tasks WHERE customer_id=$1 AND title=$2 AND done_at IS NULL LIMIT 1', [customerId, t]);
    if (rows.length) return { fresh: false };
    await addTask({ customerId, title: t, note: `Phone: ${fmt(phone)}\nTaken by the phone receptionist.`, dueOn, ownerEmail: null, createdBy: 'phone receptionist' });
    await logActivity({ customerId, kind: 'call', byName: 'Phone receptionist', body: t });
    return { fresh: true };
  } catch (e) { console.error('receptionist follow-up failed', e.message); return { fresh: false }; }
}

// ---------------------------------------------------------------- looking after an order
const niceDate = (d) => new Date(`${String(d).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const clock = (t) => { const [h, m] = String(t).split(':').map(Number); return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'a.m.' : 'p.m.'}`; };

export async function deliveryStatus(input = {}, { now = new Date() } = {}) {
  const phone = callerPhone(input);
  const v = await verifiedOrder(input.order_number, phone, { grant: true });
  if (!v.ok) return { ok: false, verified: false, say: NO_MATCH_SAY, next: 'Before taking a message, call order_status with this order_number plus name and address.' };
  const o = v.order;
  const { rows } = await query(
    `SELECT job_date::text AS day, window_start::text AS a, window_end::text AS b, status FROM jobs
      WHERE order_id = $1 AND type = 'delivery' AND status <> 'cancelled' ORDER BY id DESC LIMIT 1`, [o.id]).catch(() => ({ rows: [] }));
  const j = rows[0];
  // Filed here, so a caller waiting for a time is on the delivery team's list without
  // having to say their number again.
  const chase = async (why, urgent) => {
    await handleCall('delivery', { name: o.name, phone, order_number: o.order_number, issue: why, urgent }, { now }).catch((e) => console.error('delivery chase failed', e.message));
    return { ok: true, verified: true, filed: true, next: 'Already passed to the delivery team. Do not call delivery_request, and do not ask for their number.' };
  };
  if (!j?.day) return { ...await chase(`Wants a delivery day for ${o.order_number}: none is booked`, false), say: `${o.order_number} doesn't have a delivery day booked yet. I've asked the delivery team to call you with one.` };
  if (j.status === 'done') return { ok: true, verified: true, say: `Our records show ${o.order_number} was delivered on ${niceDate(j.day)}.` };
  if (j.status === 'on_the_way') return { ok: true, verified: true, say: 'Your driver is on the way to you now.' };
  if (j.status === 'arrived') return { ok: true, verified: true, say: 'Our records show the driver is at your address now.' };
  const today = now.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
  if (j.status === 'failed' || j.day < today) {
    return { ...await chase(`MISSED DELIVERY: ${o.order_number} was booked for ${j.day} and is not marked delivered`, true), say: `That was booked for ${niceDate(j.day)} and I don't see it marked delivered. I'm sorry. I've flagged it to the delivery team as urgent so they call you.` };
  }
  // Owner (2026-12-30): a date, never a time. The delivery team rings before they come.
  if (j.day === today) return { ok: true, verified: true, say: "It's on today's run. The delivery team will call you before they come, so you won't be caught off guard." };
  return { ok: true, verified: true, say: `Your delivery is booked for ${niceDate(j.day)}. The delivery team always calls before they come.` };
}

export async function rescheduleRequest(input = {}, { now = new Date() } = {}) {
  const phone = callerPhone(input);
  const v = await verifiedOrder(input.order_number, phone, { grant: true });
  if (!v.ok) return { ok: false, verified: false, say: NO_MATCH_SAY };
  const wants = clean(input.best_time, 160);
  if (!wants) return { ok: false, say: 'What day and time would work better?' };
  const name = clean(input.name, 80) || v.order.name || 'Customer';
  await followUp({ phone, name, title: `Reschedule delivery ${v.order.order_number}: ${wants}`, dueOn: followUpDue(now) });
  await postToTeam({ kind: 'delivery', handoff: true, title: `Reschedule: ${v.order.order_number}`, lines: [`${name}, ${fmt(phone)} (verified) asks for: ${wants}`, 'Nothing has been moved. Confirm with them.'] });
  if (smsWindowOpen(now)) for (const to of staffNumbers('delivery')) await sendSms({ to, body: clean(`Bargain Bay RESCHEDULE ${v.order.order_number}: ${name} ${fmt(phone)} wants ${wants}`, 300) }).catch(() => {});
  return { ok: true, say: "I've sent that to our delivery team. Your current booking stands until they confirm the change with you." };
}

/** Only ever to the email already on the invoice, once a day. */
export async function resendReceipt(input = {}) {
  const phone = callerPhone(input);
  const v = await verifiedOrder(input.order_number, phone);
  if (!v.ok) return { ok: false, verified: false, say: NO_MATCH_SAY };
  const { rows } = await query(
    `SELECT id, email FROM invoices WHERE order_id = $1 AND status IN ('open','partial','paid') AND coalesce(email,'') <> '' ORDER BY id DESC LIMIT 1`, [v.order.id]).catch(() => ({ rows: [] }));
  if (!rows[0] || !emailConfigured()) return { ok: false, say: "I can't send it from here, so I'll have the team email it to you." };
  if (await countRecent('resend', phone)) return { ok: false, say: 'I sent that once already today. Check your inbox and spam folder.' };
  try {
    const { resendInvoice } = await import('./invoices');
    await resendInvoice(rows[0].id);
  } catch (e) {
    console.error('receptionist resend failed', e.message);
    return { ok: false, say: "That didn't go through, so I'll have the team email it to you." };
  }
  await logEvent('resend', { phone, detail: v.order.order_number });
  const [who, domain] = String(rows[0].email).split('@');
  return { ok: true, say: `I've just emailed it to the address on your order, the one starting with ${who.slice(0, 2)} at ${domain}.` };
}

export async function warrantyStatus(input = {}, { now = new Date() } = {}) {
  const v = await verifiedOrder(input.order_number, callerPhone(input), { grant: true });
  if (!v.ok) return { ok: false, verified: false, say: NO_MATCH_SAY };
  const from = v.order.delivered_at;
  if (!from) return { ok: true, verified: true, say: `Your warranty starts when ${v.order.order_number} is delivered or picked up.` };
  const { rows } = await query(
    `SELECT it.description, it.warranty_months FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id
      WHERE i.order_id = $1 AND i.status <> 'void' AND it.warranty_months IS NOT NULL`, [v.order.id]).catch(() => ({ rows: [] }));
  if (!rows.length) return { ok: true, verified: true, say: "I can't see the warranty length on that order, so I'll have the team confirm it." };
  const lines = rows.slice(0, 3).map((r) => {
    const end = new Date(from); end.setUTCMonth(end.getUTCMonth() + Number(r.warranty_months));
    const day = end.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
    // The year is said: without it, "covered until November 19" was heard as already over.
    return `${clean(r.description, 60)}: ${end < now ? 'ended' : 'covered until'} ${niceDate(day)}, ${day.slice(0, 4)}`;
  });
  return { ok: true, verified: true, say: `${lines.join('. ')}.` };
}

export async function askPhotos(input = {}) {
  const to = callerPhone(input);
  if (!to) return { ok: false, say: 'What mobile number should I text?' };
  if (await countRecent('photo_text', to) >= 2) return { ok: false, say: 'I already texted you where to send them.' };
  const order = normalizeOrderNumber(input.order_number);
  const r = await sendSms({ to, body: `Bargain Bay: please reply to this text with a photo of the problem and one of the model sticker.${order ? ` (Order ${order})` : ''}` });
  if (r.ok) await logEvent('photo_text', { phone: to });
  return r.ok ? { ok: true, say: "I've sent you a text. Just reply to it with your photos." } : { ok: false, say: `Please text photos to ${MAIN_LINE_SPOKEN}.` };
}

// ---------------------------------------------------------------- after the call
/** A short written record for the caller. Links are stripped: the words came from a model. */
export async function textSummary(input = {}, { now = new Date() } = {}) {
  const to = callerPhone(input);
  const what = clean(input.summary, 220).replace(/\b(https?:\/\/|www\.)\S+/gi, '').replace(/\S+\.(com|ca|net|org|io)\S*/gi, '').trim();
  if (!to || !what) return { ok: false, say: '' };
  if (!smsWindowOpen(now) || await countRecent('summary_text', to) >= 2) return { ok: false, say: '' };
  const r = await sendSms({ to, body: `Bargain Bay, from our call: ${what} Questions? Text ${MAIN_LINE_SPOKEN} or email ${SALES_EMAIL}.` });
  if (r.ok) await logEvent('summary_text', { phone: to });
  return r.ok ? { ok: true, say: "I've texted you a quick summary." } : { ok: false, say: '' };
}

/** A question the receptionist could not answer, kept so the script can be improved. */
export async function noteGap(input = {}) {
  const q = clean(input.question, 300);
  if (!q) return { ok: false };
  await logEvent('gap', { phone: callerPhone(input), detail: q });
  return { ok: true, say: "I don't want to guess on that one, so I'll have someone confirm it for you." };
}
