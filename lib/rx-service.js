// Receptionist ideas 124-139 (showroom visits, service and repair desk) and
// 188-195 (new money on the same phone line).
//
// Same rules as lib/receptionist.js: the caller may be lying and the model may
// say anything. Order details only after verifiedOrder. Texts go to the number
// on our record (or the caller's own line for something they just asked for),
// once, in the SMS window. Nothing here moves money, books a date, promises a
// price or decides a claim: it writes it down for a person and says so.
import { hasDb, query } from './db';
import { upsertCustomer } from './customers';
import { addTask, logActivity } from './crm';
import { sendSms } from './sms';
import { sendEmail, esc } from './email';
import { SITE_URL } from './site';
import { getSetting } from './settings';
import { getAvailable } from './inventory';
import { searchParts } from './parts';
import { addonsFor } from './addons';
import { loadAddonOverrides } from './addon-prices';
import { validateBooking, createBooking, checkBookingRate, MOVE_SIZES } from './bookings';
import { ensureJobSchema, bookRevisit, noteJobEvent, FAIL_REASONS } from './jobs';
import {
  PICKUP_ADDRESS, BUSINESS_HOURS, CUSTOMER_SERVICE_EMAIL, dispatchDesk, formatPhone, money
} from './constants';
import {
  clean, cleanPhone, cleanEmail, smsWindowOpen, followUpDue, verifiedOrder, NO_MATCH_SAY,
  postToTeam, staffNumbers, openCase
} from './receptionist';
import { warrantyStatus, askPhotos } from './receptionist-extra';
import { logEvent, claim, countRecent } from './receptionist-log';

const MAIN_LINE_SPOKEN = '(647) 943-7714';
const BY = 'phone receptionist';   // the CRM author every receptionist task carries
const BOT = { name: 'Phone receptionist' };

const fmt = (p) => { try { return p ? formatPhone(p) : ''; } catch { return p || ''; } };
const callerPhone = (i) => cleanPhone(i.phone) || cleanPhone(i.caller_phone);
// For a text nobody has verified, the line they are actually calling from wins.
const ownLine = (i) => cleanPhone(i.caller_phone) || cleanPhone(i.phone);
const yes = (v) => v === true || v === 'true';
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const dayOf = (d) => d.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const addDays = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const minutesOf = (now) => {
  const [h, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now).split(':').map(Number);
  return (h % 24) * 60 + m;
};
const rowsOf = async (sql, params) => (await query(sql, params).catch((e) => { console.error('rx-service', e.message); return { rows: [] }; })).rows;

async function textStaff(kind, body, now) {
  if (!smsWindowOpen(now)) return 0;
  const sent = await Promise.all(staffNumbers(kind).map((to) => sendSms({ to, body: clean(body, 420) }).catch(() => ({ ok: false }))));
  return sent.filter((s) => s && s.ok).length;
}

/** A follow-up on My Day. 'new' | 'dup' (already waiting) | 'fail' (nothing saved). */
async function task({ phone, name, title, now }) {
  if (!hasDb() || !phone) return 'fail';
  try {
    const customerId = await upsertCustomer({ phone, name: name || null });
    if (!customerId) return 'fail';
    const t = clean(title, 280);
    const { rows } = await query('SELECT 1 FROM customer_tasks WHERE customer_id=$1 AND title=$2 AND done_at IS NULL LIMIT 1', [customerId, t]);
    if (rows.length) return 'dup';
    await addTask({ customerId, title: t, note: `Phone: ${fmt(phone)}\nTaken by the phone receptionist.`, dueOn: followUpDue(now), ownerEmail: null, createdBy: BY });
    await logActivity({ customerId, kind: 'call', byName: 'Phone receptionist', body: t }).catch(() => {});
    return 'new';
  } catch (e) { console.error('rx-service task failed', e.message); return 'fail'; }
}

const NOT_SAVED = `I couldn't record that from here, so please email ${CUSTOMER_SERVICE_EMAIL} or text ${MAIN_LINE_SPOKEN}.`;

// ================================================================ visits

const VISIT_RE = /^Showroom visit (\d{4}-\d{2}-\d{2}) (\d{1,2}):(\d{2})/;
const SKU_RE = /\b[A-Za-z]{1,6}-[A-Za-z0-9]+(?:[-.][A-Za-z0-9]+)*\b/g;
const skusIn = (s) => [...new Set((String(s || '').match(SKU_RE) || []).map((x) => x.toUpperCase()))].slice(0, 8);

/** Sold to somebody else, held for them, or pulled. A visitor's own purchase does not count. */
export async function goneFor(sku, phone = '') {
  const s = clean(sku, 60).toUpperCase();
  if (!s || !hasDb()) return null;
  const rows = await rowsOf('SELECT make, category, active FROM products WHERE upper(sku) = $1', [s]);
  if (!rows.length) return null;                       // not a unit we know: say nothing
  const mine = last10(phone);
  const sold = await rowsOf(
    `SELECT right(regexp_replace(coalesce(o.phone,''), '\\D', '', 'g'), 10) AS p
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE upper(oi.sku) = $1 AND o.status NOT IN ('cancelled','pending_payment','refunded')
     UNION ALL
     SELECT right(regexp_replace(coalesce(o.phone,''), '\\D', '', 'g'), 10)
       FROM reservations r LEFT JOIN orders o ON o.id = r.order_id
      WHERE upper(r.sku) = $1 AND r.expires_at > now() + interval '1 day'`, [s]);
  if (mine && sold.some((r) => r.p === mine)) return { gone: false, label: '' };
  return { gone: rows[0].active === false || sold.length > 0, label: [rows[0].make, rows[0].category].filter(Boolean).join(' ') };
}

async function visitUpdate(input = {}, { now = new Date() } = {}) {
  let topic = clean(input.topic, 20).toLowerCase();
  const phone = callerPhone(input);
  const name = clean(input.name, 80) || 'Caller';
  const note = clean(input.note || input.message, 200);
  // Somebody at the door who cannot get in has no unit reference to give.
  if (!clean(input.sku, 60) && !['late', 'arrived', 'feedback'].includes(topic) && /outside|door|entrance|get in|parking|here/i.test(note)) topic = 'outside';

  if (topic === 'unit') {
    const sku = clean(input.sku, 60).toUpperCase();
    const g = await goneFor(sku, phone);
    if (!g) return { ok: false, say: "I can't find that reference. Which appliance are you coming to see?" };
    if (g.gone) return { ok: true, available: false, say: 'Before you drive over: that one is no longer available. Would you like me to look for the closest one we have?' };
    if (phone) await logEvent('visit_unit', { phone, detail: sku, ref: `${phone}|${sku}` });
    return { ok: true, available: true, say: "It's showing as available right now. That isn't a hold, so it can still sell before you get here." };
  }

  if (topic === 'feedback') {
    const reason = clean(input.reason || input.note || input.message, 300);
    if (!reason) return { ok: false, say: 'What held you back, if you do not mind me asking?' };
    const saved = await logEvent('visit_reason', { phone, detail: reason });
    if (phone) await task({ phone, name: clean(input.name, 80), title: `Visit feedback, did not buy: ${reason}`, now });
    return saved ? { ok: true, say: "Thank you, that helps. I've noted it for the team." } : { ok: false, say: 'Thank you for telling me.' };
  }

  if (!['late', 'arrived', 'outside'].includes(topic)) return { ok: false, say: 'Are you running late, or are you here now?' };
  // Same message from the same line within 15 minutes. "Late" then "outside" still goes through.
  const again = phone ? await rowsOf(`SELECT 1 FROM receptionist_events WHERE kind='visit_ping' AND phone_key=$1 AND detail=$2 AND at > now() - interval '15 minutes' LIMIT 1`, [phone, topic]) : [];
  if (again.length) return { ok: true, say: "I've already let the team know a few minutes ago." };
  const [{ n } = { n: 0 }] = await rowsOf(`SELECT count(*)::int AS n FROM receptionist_events WHERE kind='visit_ping' AND at > now() - interval '1 hour'`, []);
  if (n >= 15) return { ok: false, say: `Please text ${MAIN_LINE_SPOKEN} so the floor sees it.` };
  const what = topic === 'late' ? 'is running late' : 'says they are OUTSIDE / at the door';
  const line = `${name}${phone ? ` ${fmt(phone)}` : ''} ${what}${note ? `: ${note}` : ''}`;
  const posted = await postToTeam({ kind: 'sales', handoff: topic !== 'late', title: topic === 'late' ? `Visitor running late: ${name}` : `Visitor outside NOW: ${name}`, lines: [line] });
  const texted = await textStaff('sales', `Bargain Bay: ${line}`, now);
  await logEvent('visit_ping', { phone, detail: topic });
  if (!posted.ok && !texted) return { ok: false, say: `I couldn't reach the team from here. Please text ${MAIN_LINE_SPOKEN}.` };
  return { ok: true, say: topic === 'late' ? "No problem, I've let the team know." : `I've told the team you're here. We're at ${PICKUP_ADDRESS}.` };
}

async function visitTasks(where, params = []) {
  const rows = await rowsOf(
    `SELECT t.id, t.title, t.note, t.outcome, t.done_at, t.created_at, c.name, c.phone_key, c.phone
       FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE t.title LIKE 'Showroom visit %' AND ${where} ORDER BY t.id DESC LIMIT 100`, params);
  return rows.map((r) => {
    const m = VISIT_RE.exec(r.title);
    return m ? { ...r, day: m[1], mins: Number(m[2]) * 60 + Number(m[3]), time: `${m[2]}:${m[3]}`, to: cleanPhone(r.phone_key || r.phone) } : null;
  }).filter(Boolean);
}

/** An hour before: where we are, and the door and parking if the owner has written them down. */
async function visitDirections(now) {
  const today = dayOf(now), m = minutesOf(now);
  if (!smsWindowOpen(now)) return 0;
  const info = (await getSetting('receptionist_visit_info', null)) || {};
  let sent = 0;
  for (const v of await visitTasks('t.done_at IS NULL')) {
    const ahead = v.mins - m;
    if (v.day !== today || ahead < 10 || ahead > 70 || !v.to) continue;
    if (!await claim('visit_directions', v.id)) continue;
    const extra = [info.door && `Door: ${clean(info.door, 80)}.`, info.parking && `Parking: ${clean(info.parking, 80)}.`].filter(Boolean).join(' ');
    const r = await sendSms({ to: v.to, body: `Bargain Bay: see you at ${v.time} today. ${PICKUP_ADDRESS}. Map: https://maps.google.com/?q=${encodeURIComponent(PICKUP_ADDRESS)} ${extra} Running late? Call or text ${MAIN_LINE_SPOKEN}.` }).catch(() => ({ ok: false }));
    if (r.ok) sent++;
  }
  return sent;
}

/** The unit they are coming for has gone: tell them before they drive. */
async function visitSoldWarnings(now) {
  const today = dayOf(now);
  let warned = 0;
  for (const v of await visitTasks('t.done_at IS NULL')) {
    if (v.day < today || v.day > addDays(today, 1) || (v.day === today && v.mins < minutesOf(now)) || !v.to) continue;
    const added = await rowsOf(`SELECT detail FROM receptionist_events WHERE kind='visit_unit' AND phone_key=$1 AND at > now() - interval '30 days'`, [v.to]);
    for (const sku of [...new Set([...skusIn(`${v.title} ${v.note}`), ...added.map((a) => a.detail)])]) {
      const g = await goneFor(sku, v.to);
      if (!g?.gone || !smsWindowOpen(now)) continue;
      if (!await claim('visit_sold', `${v.id}:${sku}`)) continue;
      const r = await sendSms({ to: v.to, body: `Bargain Bay: before your visit on ${v.day}, the ${g.label || 'unit'} you were coming to see (${sku}) is no longer available. Call or text ${MAIN_LINE_SPOKEN} and we'll find the closest one.` }).catch(() => ({ ok: false }));
      await postToTeam({ kind: 'sales', handoff: true, title: `Booked visitor's unit is gone: ${sku}`, lines: [`${v.name || 'Customer'} ${fmt(v.to)}, visit ${v.day} ${v.time}.`, r.ok ? 'They were texted.' : 'THE TEXT DID NOT SEND. Call them.'] });
      warned++;
    }
  }
  return warned;
}

const NO_SHOW = /no[\s-]?show|did(n'?t| not) (show|come|turn)/i;

/** Staff say who did not show (on the follow-up); only those are texted a new time. */
async function visitNoShows(now) {
  if (!smsWindowOpen(now)) return 0;
  let sent = 0;
  for (const v of await visitTasks(`t.done_at > $1::timestamptz - interval '3 days'`, [now.toISOString()])) {
    if (!NO_SHOW.test(v.outcome || '') || !v.to) continue;
    if (!await claim('visit_noshow', v.id)) continue;
    const r = await sendSms({ to: v.to, body: `Bargain Bay: sorry we missed you on ${v.day}. Want another time? We're open ${BUSINESS_HOURS}. Call or text ${MAIN_LINE_SPOKEN}.` }).catch(() => ({ ok: false }));
    if (r.ok) sent++;
  }
  return sent;
}

/** Next morning: did they come, and if they did not buy, why? A person asks. */
async function visitDayAfter(now) {
  if (minutesOf(now) < 10 * 60 || minutesOf(now) >= 20 * 60) return 0;
  const yesterday = addDays(dayOf(now), -1);
  const due = [];
  for (const v of await visitTasks('true')) {
    if (v.day !== yesterday || NO_SHOW.test(v.outcome || '')) continue;
    const bought = await rowsOf(
      `SELECT 1 FROM orders WHERE right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $1
        AND created_at >= $2 AND status NOT IN ('cancelled','refunded') LIMIT 1`, [last10(v.to), v.created_at]);
    if (!bought.length) due.push(v);
  }
  if (!due.length || !await claim('visit_dayafter', yesterday)) return 0;
  await postToTeam({
    kind: 'sales', handoff: true, title: `Yesterday's visits with no sale (${due.length})`,
    lines: [...due.map((v) => `${v.name || 'Caller'} ${fmt(v.to)} at ${v.time}`),
      'For each: close the follow-up with "no show" (they get one text offering a new time), or ask what stopped them and write it as the outcome.']
  });
  return due.length;
}

// ================================================================ their unit

async function orderUnits(orderId) {
  return rowsOf(
    `SELECT oi.sku, oi.title, p.make, p.model, p.category, p.uid AS serial
       FROM order_items oi LEFT JOIN products p ON p.sku = oi.sku
      WHERE oi.order_id = $1 AND coalesce(oi.kind,'unit') = 'unit' ORDER BY oi.id LIMIT 8`, [orderId]);
}

async function unitRecord(input = {}, { now = new Date() } = {}) {
  const v = await verifiedOrder(input.order_number, callerPhone(input));
  if (!v.ok) return { ok: false, verified: false, say: NO_MATCH_SAY };
  const units = (await orderUnits(v.order.id)).map((u) => ({
    sku: u.sku, make: u.make || '', model: u.model || '', serial: u.serial || '',
    what: clean([u.make, u.category].filter(Boolean).join(' ') || u.title, 80)
  }));
  if (!units.length) return { ok: false, verified: true, say: "I don't see an appliance on that order, so I'll have the team check." };
  const w = await warrantyStatus(input, { now });
  const outside = /: ended/.test(w.say || '');
  const have = units.every((u) => u.model);
  return {
    ok: true, verified: true, units,
    say: `${have ? "I have the model on file, so there's no need to go looking for the sticker" : "I have your order here"}: ${units.map((u) => [u.what, u.model && `model ${u.model}`].filter(Boolean).join(', ')).join('; ')}. ${w.say || ''}${outside ? ' Outside warranty, a technician visit and any parts are chargeable, and the team confirms the price with you before any work.' : ''}`.trim(),
    say_how: 'Put the model and serial into the open_case issue. Do not read the serial out unless asked.'
  };
}

// ================================================================ after the repair call

/** The newest open repair quote on the order's email: our record, never the caller's figure. */
async function repairQuote(email) {
  if (!email) return null;
  const rows = await rowsOf(
    `SELECT q.number, q.total::float8 AS total FROM quotes q
      WHERE lower(q.email) = lower($1) AND q.status = 'open'
        AND EXISTS (SELECT 1 FROM quote_items i WHERE i.quote_id = q.id AND i.description ~* 'repair|diagnos|service call|labou?r|replacement part')
      ORDER BY q.id DESC LIMIT 2`, [email]);
  return rows.length === 1 ? rows[0] : null;
}

async function secondVisit(v, input, now) {
  const phone = callerPhone(input);
  const want = clean([input.date, input.time, input.note || input.message].filter(Boolean).join(' '), 160);
  await ensureJobSchema().catch(() => {});
  const [ticket] = await rowsOf(`SELECT id, ticket_number FROM service_tickets WHERE order_id = $1 AND status IN ('open','awaiting_parts','scheduled') ORDER BY id DESC LIMIT 1`, [v.order.id]);
  let jobId = null;
  if (ticket) {
    const [job] = await rowsOf(`SELECT id, job_date::text AS day FROM jobs WHERE ticket_id = $1 AND status NOT IN ('done','failed','cancelled') ORDER BY id DESC LIMIT 1`, [ticket.id]);
    if (job?.day && job.day >= dayOf(now)) return { ok: true, say: `A visit is already booked for ${job.day}. If that day doesn't work, tell me what does and I'll pass it on.` };
    jobId = job?.id || null;
    // An undated stop in "To assign": a person picks the day, nothing is promised.
    if (!jobId) { try { jobId = (await bookRevisit(ticket.id, BOT)).id; } catch (e) { console.error('rx-service revisit failed', e.message); } }
    if (jobId && want) await noteJobEvent(jobId, 'note', `Customer would like: ${want}`, BOT);
  }
  const title = `Second service visit ${v.order.order_number}${want ? `: would like ${want}` : ''}`;
  const t = await task({ phone, name: clean(input.name, 80) || v.order.name, title, now });
  if (t === 'fail' && !jobId) return { ok: false, say: NOT_SAVED };
  if (t !== 'dup') {
    await postToTeam({ kind: 'delivery', handoff: true, title: `Book a second visit: ${v.order.order_number}`, lines: [`${fmt(phone)} (verified). ${ticket ? ticket.ticket_number : 'No open service ticket found.'}`, want && `Would like: ${want}`, 'No day has been given to them yet.'] });
    await textStaff('delivery', `Bargain Bay: book a second service visit for ${v.order.order_number}, ${fmt(phone)}${want ? `, would like ${want}` : ''}.`, now);
  }
  return { ok: true, booked: false, say: "I've put the second visit in for the team with the time you'd like. The day isn't confirmed until they confirm it with you." };
}

async function serviceFollowup(input = {}, { now = new Date() } = {}) {
  const topic = clean(input.topic, 30).toLowerCase();
  const phone = callerPhone(input);
  const name = clean(input.name, 80);
  const note = clean(input.note || input.message || input.reason, 300);

  if (topic === 'damage') {
    const issue = clean(input.message || input.note || input.reason, 450);
    if (!issue) return { ok: false, say: 'Tell me what was damaged and when it happened.' };
    const r = await openCase({ ...input, kind: 'complaint', issue: `DAMAGE CLAIM: ${issue}` }, { now });
    if (!r.ok) return r;
    await logEvent('damage_claim', { phone, detail: issue });
    const p = await askPhotos(input).catch(() => ({ ok: false }));
    return { ...r, say: `${r.say} ${p.ok ? "I've texted you where to send photos of the damage, and any receipts." : `Please text photos of the damage and any receipts to ${MAIN_LINE_SPOKEN}.`}` };
  }

  if (topic === 'fixed' || topic === 'not_fixed') {
    const bad = topic === 'not_fixed';
    await logEvent('repair_check', { phone, detail: `${topic}${note ? `: ${note}` : ''}` });
    if (!bad) return { ok: true, say: "That's great to hear. Thanks for letting me know." };
    const order = clean(input.order_number, 30);
    const v = await verifiedOrder(order, phone);
    const tag = v.ok ? v.order.order_number : `${order || 'no order number'} [not verified]`;
    const t = await task({ phone, name, title: `URGENT repair did not fix it (${tag}): ${note || 'fault still there'}`, now });
    if (t === 'fail') return { ok: false, say: NOT_SAVED };
    if (t === 'new') {
      await postToTeam({ kind: 'delivery', handoff: true, title: `Still broken after repair: ${tag}`, lines: [`${name || 'Caller'} ${fmt(phone)}`, note] });
      await textStaff('delivery', `Bargain Bay: repair did NOT fix it, ${tag}, ${fmt(phone)}. Call them.`, now);
    }
    return { ok: true, say: "I'm sorry it's still not right. I've passed it to the service team as urgent, and someone will call you." };
  }

  if (topic === 'second_visit') {
    const v = await verifiedOrder(input.order_number, phone);
    return v.ok ? secondVisit(v, input, now) : { ok: false, verified: false, say: NO_MATCH_SAY };
  }

  if (topic === 'approve' || topic === 'decline') {
    const v = await verifiedOrder(input.order_number, phone);
    if (!v.ok) return { ok: false, verified: false, say: NO_MATCH_SAY };
    const q = await repairQuote(v.order.email);
    const what = q ? `quote ${q.number}, ${money(q.total)}` : `the repair on order ${v.order.order_number}`;
    if (topic === 'approve' && !yes(input.agreed)) {
      return { ok: false, ask_consent: `Ask: "Just to confirm, you approve ${what}?" Only call again with agreed=true after a clear yes. Never state any other figure.` };
    }
    const word = topic === 'approve' ? 'APPROVED' : 'DECLINED';
    const t = await task({ phone, name: name || v.order.name, title: `Repair quote ${word} by phone, ${v.order.order_number}${q ? ` (${q.number})` : ''}${note ? `: ${note}` : ''}`, now });
    if (t === 'fail') return { ok: false, say: NOT_SAVED };
    let texted = false;
    if (t === 'new') {
      await postToTeam({ kind: 'delivery', handoff: true, title: `Repair ${word}: ${v.order.order_number}`, lines: [`${fmt(phone)} (verified) ${word.toLowerCase()} ${what} by phone.`, note, q ? 'No money has moved and the quote is not converted.' : 'No single open repair quote on file: confirm the price with them in writing before any work.'] });
      const to = cleanPhone(v.order.phone);
      if (to && smsWindowOpen(now)) {
        texted = !!(await sendSms({ to, body: `Bargain Bay: we recorded that you ${word.toLowerCase()} ${what} on our call today. ${q ? '' : 'The team will confirm the price in writing before any work. '}Not right? Call or text ${MAIN_LINE_SPOKEN}.` }).catch(() => ({ ok: false }))).ok;
      }
    }
    return { ok: true, say: `I've recorded that you ${word.toLowerCase()} ${what}. ${texted ? "I've texted you a written confirmation." : 'The team will confirm it with you in writing.'}` };
  }

  return { ok: false, say: 'Is this about approving a repair, a second visit, or how the last repair went?' };
}

// ================================================================ questions

const CARE = {
  refrigerator: ['Unplug first, then vacuum the coils about twice a year.', 'Wipe the door seals with warm soapy water and check they close snugly.', 'Keep the fridge at or below 4 degrees and the freezer at minus 18.'],
  washer: ['Leave the door open after a wash so it dries out.', 'Run an empty hot cycle monthly with a washer cleaner.', 'Look over the hoses for bulges or cracks.'],
  dryer: ['Clean the lint screen after every load.', 'Have the vent duct cleared at least once a year, it is a fire risk.', 'Never run it with a blocked outside vent flap.'],
  dishwasher: ['Clean the filter at the bottom of the tub monthly.', 'Check the spray arm holes are not clogged.', 'Run a dishwasher cleaner every month or two.'],
  range: ['Wipe spills once the surface is cool.', 'Do not line the oven floor with foil.', 'If you smell gas, leave and call your gas utility or 911 from outside.'],
  microwave: ['Steam a bowl of water with lemon, then wipe it out.', 'Never run it empty.', 'Wash the grease filter under an over-the-range unit monthly.']
};
const careKey = (s) => (/fridge|refrig|freezer/.test(s) ? 'refrigerator' : /dishwash/.test(s) ? 'dishwasher' : /dryer/.test(s) ? 'dryer' : /wash|laundry/.test(s) ? 'washer' : /range|stove|oven|cooktop/.test(s) ? 'range' : /microwave|hood/.test(s) ? 'microwave' : '');
const SEASON = (m) => (m >= 10 || m <= 1 ? 'Before holiday cooking, give the oven and fridge a once-over.' : m <= 4 ? 'Spring is a good time to clear the dryer vent.' : m <= 7 ? 'In summer the fridge works hardest, so keep its coils clean and leave space behind it.' : 'Before winter, check the outside dryer vent is clear.');
const APPLIANCE_LIKE = { refrigerator: 'fridge|refrig|freezer', washer: '\\mwasher', dryer: 'dryer', dishwasher: 'dishwasher', range: 'range|stove|oven|cooktop', microwave: 'microwave|hood' };

const median = (list) => { const s = [...list].sort((a, b) => a - b); const i = Math.floor(s.length / 2); return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };

async function serviceInfo(input = {}, { now = new Date() } = {}) {
  const topic = clean(input.topic, 20).toLowerCase();
  const key = careKey(clean(input.interest || input.question, 120).toLowerCase());
  if (topic === 'timing') {
    const rows = await rowsOf(
      `SELECT extract(epoch FROM (closed_at - opened_at)) / 86400 AS days FROM service_tickets
        WHERE status IN ('resolved','closed') AND closed_at IS NOT NULL AND opened_at > now() - interval '18 months'
          ${key ? 'AND appliance ~* $1' : ''}`, key ? [APPLIANCE_LIKE[key]] : []);
    if (rows.length < 5) return { ok: false, say: "I don't have enough past repairs to give you an honest estimate, so the team will tell you." };
    const d = Math.max(1, Math.round(median(rows.map((r) => Number(r.days)))));
    return { ok: true, days: d, say: `Looking at our past repairs${key ? ` on ${key}s` : ''}, a typical one is finished in about ${d} day${d === 1 ? '' : 's'}. That isn't a promise; parts can take longer.` };
  }
  if (!key) return { ok: false, say: 'Which appliance is it: fridge, washer, dryer, dishwasher, stove or microwave?' };
  const season = SEASON(Number(dayOf(now).slice(5, 7)) - 1);
  const tips = [...CARE[key], season];
  const to = ownLine(input);
  let texted = false;
  if (yes(input.agreed) && to && smsWindowOpen(now) && !await countRecent('care_text', to)) {
    texted = !!(await sendSms({ to, body: `Bargain Bay ${key} care: ${tips.join(' ')}`.slice(0, 600) }).catch(() => ({ ok: false }))).ok;
    if (texted) await logEvent('care_text', { phone: to });
  }
  return { ok: true, tips, texted, say: `${tips[0]} ${season}${texted ? " I've texted you the rest." : ''}`, say_how: texted ? '' : 'Offer to text them the tips; call again with agreed=true if they want that.' };
}

// ================================================================ new money

async function addonsAction(input = {}) {
  const sku = clean(input.sku, 60).toUpperCase();
  let unit = null;
  if (sku) unit = (await getAvailable().catch(() => [])).find((u) => String(u.id).toUpperCase() === sku) || null;
  if (!unit && input.interest) {
    const k = careKey(clean(input.interest, 60).toLowerCase());
    const cat = { refrigerator: 'Refrigerator', washer: 'Washer', dryer: 'Dryer', dishwasher: 'Dishwasher', range: 'Range', microwave: 'Microwave' }[k];
    if (cat) unit = { id: 'any', category: cat };
  }
  if (!unit) return { ok: false, say: 'Which appliance is it for?' };
  const list = addonsFor(unit, { priceOverrides: await loadAddonOverrides() });
  return {
    ok: list.length > 0,
    addons: list.map((a) => `${a.label}: ${money(a.price)} before tax${a.note ? ` (${a.note})` : ''}`),
    say_how: 'Delivery orders only. Offer at most two that fit, once, after they choose delivery. They can tick them at online checkout; on an existing order use opportunity topic=addon.'
  };
}

const PART_TOKEN = /[A-Za-z0-9][A-Za-z0-9.\-/]{3,}/g;
const loose = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

async function partsCheck(input = {}, { now = new Date() } = {}) {
  const asked = clean(input.interest || input.question, 160);
  const phone = callerPhone(input);
  if (!asked) return { ok: false, say: "What's the part number, or the model number of your appliance?" };
  let hit = null;
  // Only an exact part or model number counts: "the fridge shelf" must not claim we have theirs.
  for (const tok of (asked.match(PART_TOKEN) || []).filter((t) => /\d/.test(t)).slice(0, 4)) {
    const found = await searchParts(tok, { limit: 10 }).catch(() => []);
    hit = found.find((p) => p.available > 0 && (loose(p.partNumber) === loose(tok) || p.fits.some((f) => loose(f) === loose(tok))));
    if (hit) break;
  }
  if (!phone) return { ok: false, in_stock: !!hit, say: `${hit ? 'We show a matching part on our shelf.' : "I don't see it on our shelf."} What number should the team call you on?` };
  await logEvent('part_ask', { phone, detail: `${asked} - ${hit ? `in stock (part ${hit.id})` : 'not found'}` });
  const t = await task({ phone, name: clean(input.name, 80), title: `Part sale: ${asked}${hit ? ` (on shelf: ${hit.name}${hit.partNumber ? ` ${hit.partNumber}` : ''})` : ' (not matched on shelf)'}`, now });
  if (t === 'fail') return { ok: false, in_stock: !!hit, say: NOT_SAVED };
  if (t === 'new') await postToTeam({ kind: 'sales', handoff: true, title: 'Part enquiry to quote', lines: [`${clean(input.name, 80) || 'Caller'} ${fmt(phone)}`, asked, hit ? `Looks like we have: ${hit.name} ${hit.partNumber}` : 'No exact match on the shelf.'] });
  return {
    ok: true, in_stock: !!hit,
    say: hit
      ? `We show a ${clean(hit.name, 60)} on our shelf under that number. I've asked the team to confirm it fits and give you the price.`
      : "I don't see it on our shelf right now. I've asked the team to check and call you."
  };
}

const LEADS = {
  trade_in: { title: 'Trade-in offer', say: 'The team will look at it and tell you if we can take it and for what. I cannot promise a value.' },
  checkup: { title: 'Annual check-up interest', say: "I've noted you're interested in a yearly check-up. The team will tell you what it costs; there's no price I can give yet." },
  addon: { title: 'Add a service to an order', say: "I've asked the team to add it. It isn't on the order until they confirm it and the price with you." },
  landlord: { title: 'Landlord service arrangement', desk: true, say: "I've passed it to RS Solutions, our service side. Someone will call to go over your units." },
  delivery_business: { title: 'Business delivery work (RS Solutions lead)', desk: true, say: "I've passed that to RS Solutions, our delivery company. Someone will call you." },
  moving: { title: 'Delivery or moving job (public)', desk: true, say: "I've sent that to our delivery team for a quote. Nothing is booked until they confirm." }
};

async function opportunity(input = {}, { now = new Date() } = {}) {
  const topic = clean(input.topic, 30).toLowerCase();

  if (topic === 'affiliate') {
    const to = ownLine(input);
    if (!to) return { ok: false, say: 'What mobile number should I text the details to?' };
    if (!yes(input.agreed)) return { ok: false, ask_consent: 'Ask: "Want me to text you the link to our affiliate programme?" Call again with agreed=true after a clear yes.' };
    if (!smsWindowOpen(now) || await countRecent('affiliate_text', to)) return { ok: false, say: `You can find it any time at ${SITE_URL.replace(/^https?:\/\//, '')}/affiliate.` };
    const r = await sendSms({ to, body: `Bargain Bay affiliate programme, as you asked: ${SITE_URL}/affiliate . Applications are reviewed by our team.` }).catch(() => ({ ok: false }));
    if (!r.ok) return { ok: false, say: `It's on our website at ${SITE_URL.replace(/^https?:\/\//, '')}/affiliate.` };
    await logEvent('affiliate_text', { phone: to });
    return { ok: true, say: "I've texted you the link. You apply there and the team reviews it." };
  }

  const lead = LEADS[topic];
  if (!lead) return { ok: false, say: 'What can we help you with?' };
  const phone = callerPhone(input);
  if (!phone) return { ok: false, say: 'What number can we reach you on?' };
  const name = clean(input.name, 80);
  const note = clean(input.note || input.message || input.interest, 300);
  let order = '';
  if (topic === 'addon') {
    const v = await verifiedOrder(input.order_number, phone);
    if (!v.ok) return { ok: false, verified: false, say: NO_MATCH_SAY };
    order = v.order.order_number;
  }
  if (!note) return { ok: false, say: topic === 'trade_in' ? 'What appliance do you have, and roughly how old is it?' : 'Tell me briefly what you need.' };

  // A move with everything the booking queue needs goes into that queue as well.
  let ref = '';
  if (topic === 'moving') {
    const size = MOVE_SIZES.find((s) => s.toLowerCase() === clean(input.size, 40).toLowerCase()) || '';
    const v = validateBooking({ kind: 'move', name, email: cleanEmail(input.email), phone, fromAddress: input.address, toAddress: input.to_address, fromCity: input.city, fromPostal: input.postal, size, preferredDate: input.date, note });
    if (v.ok && (await checkBookingRate({ email: v.value.email })).ok) {
      try { ref = (await createBooking(v.value, { userAgent: BY })).ref || ''; } catch (e) { console.error('rx-service booking failed', e.message); }
    }
  }
  const detail = [note, order, ref, input.address && `from ${clean(input.address, 160)}`, input.to_address && `to ${clean(input.to_address, 160)}`, input.date && `date ${clean(input.date, 20)}`].filter(Boolean).join('; ');
  const t = await task({ phone, name, title: `${lead.title}: ${detail}`, now });
  if (t === 'fail' && !ref) return { ok: false, say: NOT_SAVED };
  if (t === 'dup') return { ok: true, say: "I've already passed that on. Someone will be in touch." };
  await logEvent('opportunity', { phone, detail: `${topic}: ${detail}` });
  await postToTeam({ kind: lead.desk ? 'delivery' : 'sales', handoff: true, title: `${lead.title}: ${name || fmt(phone)}`, lines: [`${name || 'Caller'} ${fmt(phone)}`, detail] });
  if (lead.desk) {
    await sendEmail({ to: dispatchDesk(), brand: 'rs_solutions', subject: `[Phone lead] ${lead.title}: ${name || fmt(phone)}`, html: `<p><b>${esc(name || 'Caller')}</b> ${esc(fmt(phone))}</p><p>${esc(detail)}</p><p>Taken by the phone receptionist. Nothing was quoted or booked.</p>` }).catch(() => ({ ok: false }));
  }
  let say = lead.say;
  if (topic === 'trade_in') {
    const to = ownLine(input);
    let asked = false;
    if (to && smsWindowOpen(now) && !await countRecent('tradein_text', to)) {
      asked = !!(await sendSms({ to, body: `Bargain Bay trade-in: please text photos of the front, the inside and the model sticker to ${MAIN_LINE_SPOKEN} with your name.` }).catch(() => ({ ok: false }))).ok;
      if (asked) await logEvent('tradein_text', { phone: to });
    }
    say = `${asked ? "I've texted you where to send photos." : `Please text photos of it and its model sticker to ${MAIN_LINE_SPOKEN}.`} ${say}`;
  }
  return { ok: true, reference: ref || undefined, say };
}

export const ACTIONS = {
  visit_update: { use: "A visitor is late, has arrived or is outside; they named the unit they are coming to see (topic=unit, check it before they drive); or they say why they did not buy (topic=feedback).", params: ['topic', 'phone', 'caller_phone', 'name', 'sku', 'note', 'reason'], handler: visitUpdate },
  unit_record: { use: 'A service or repair call about something we sold: get the model, serial and warranty from our records (needs order number) instead of asking them to find the sticker.', params: ['order_number', 'phone', 'caller_phone'], handler: unitRecord },
  service_followup: { use: 'topic=approve|decline (a repair quote), second_visit (a part is needed), fixed|not_fixed (after a repair), damage (spoiled food or water damage claim).', params: ['topic', 'order_number', 'phone', 'caller_phone', 'name', 'agreed', 'date', 'time', 'note', 'message', 'urgent'], handler: serviceFollowup },
  service_info: { use: 'topic=timing: how long a repair usually takes. topic=care: cleaning and maintenance advice for an appliance (interest). agreed=true texts it.', params: ['topic', 'interest', 'agreed', 'caller_phone'], handler: serviceInfo },
  addons_for: { use: 'Install, haul-away and door-removal prices that apply to one unit (sku) or appliance type (interest), when arranging delivery.', params: ['sku', 'interest'], handler: addonsAction },
  parts_check: { use: '"Do you have parts?": pass the part number or model number in interest.', params: ['interest', 'phone', 'caller_phone', 'name'], handler: partsCheck },
  opportunity: { use: 'topic=trade_in, checkup, addon (add a service to an existing order), landlord, delivery_business, moving (delivery or move for the public; ask email, address, to_address, size, date) or affiliate (agreed=true to text the link).', params: ['topic', 'phone', 'caller_phone', 'name', 'note', 'order_number', 'agreed', 'email', 'address', 'city', 'postal', 'date', 'to_address', 'size'], handler: opportunity }
};

// ================================================================ technician brief

/** One page: symptom, unit, history, photos, past visits. */
export async function buildBrief(ticketId) {
  if (!hasDb()) return null;
  await ensureJobSchema();
  const [t] = await rowsOf('SELECT * FROM service_tickets WHERE id = $1', [Number(ticketId)]);
  if (!t) return null;
  const units = t.order_id ? await orderUnits(t.order_id) : [];
  const visits = await rowsOf(
    `SELECT j.job_date::text AS day, j.status, j.outcome, j.parts_used, j.parts_needed, j.fail_reason,
            (SELECT count(*)::int FROM job_photos p WHERE p.job_id = j.id) AS photos
       FROM jobs j WHERE j.ticket_id = $1 AND j.status IN ('done','failed') ORDER BY j.id`, [t.id]);
  const past = await rowsOf(
    `SELECT ticket_number, issue, status FROM service_tickets
      WHERE id <> $1 AND ((order_id IS NOT NULL AND order_id = $2)
         OR ($3 <> '' AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $3))
      ORDER BY id DESC LIMIT 5`, [t.id, t.order_id, last10(t.phone)]);
  const photos = visits.reduce((n, v) => n + v.photos, 0);
  return [
    `${t.ticket_number} - ${clean(t.customer_name, 80) || 'Customer'}`,
    `Symptom: ${clean(t.issue, 300) || 'not written down'}`,
    `Appliance: ${clean(t.appliance, 100) || 'not written down'}`,
    ...units.map((u) => `Sold to them: ${clean([u.make, u.model].filter(Boolean).join(' ') || u.title, 80)}${u.serial ? `, serial ${u.serial}` : ''}`),
    ...(visits.length ? visits.map((v) => `Visit ${v.day || '?'}: ${v.status === 'failed' ? `not completed (${FAIL_REASONS[v.fail_reason] || v.fail_reason || 'no reason'})` : v.outcome || 'done'}${v.parts_used ? `; used ${clean(v.parts_used, 80)}` : ''}${v.parts_needed ? `; needs ${clean(v.parts_needed, 80)}` : ''}`) : ['No earlier visits on this ticket.']),
    ...past.map((p) => `Earlier call ${p.ticket_number} (${p.status}): ${clean(p.issue, 120)}`),
    `Photos from past visits: ${photos}. Photos the customer texted are on the main line.`
  ];
}

// A brief is for whoever is going: it is texted to the technician on the stop, never
// posted on the team board. Nobody assigned yet = nothing sent; the next pass after
// somebody is assigned sends it.
export async function techBriefs(now, { send = sendSms } = {}) {
  if (minutesOf(now) < 7 * 60 || minutesOf(now) >= 20 * 60 || !smsWindowOpen(now)) return 0;
  await ensureJobSchema();
  const jobs = await rowsOf(
    `SELECT j.id, j.job_number, j.ticket_id, j.job_date::text AS day, u.id AS tech_id, u.phone AS tech_phone
       FROM jobs j JOIN users u ON u.id IN (j.driver_id, j.driver2_id)
      WHERE j.type = 'service_call' AND j.ticket_id IS NOT NULL AND j.status NOT IN ('done','failed','cancelled')
        AND j.job_date IN ($1::date, $2::date) ORDER BY j.job_date, j.id LIMIT 30`, [dayOf(now), addDays(dayOf(now), 1)]);
  let sent = 0;
  for (const j of jobs) {
    const to = cleanPhone(j.tech_phone);
    if (sent >= 8 || !to || !await claim('tech_brief', `${j.id}:${j.day}:${j.tech_id}`)) continue;
    const lines = await buildBrief(j.ticket_id);
    if (!lines) continue;
    const body = `Tech brief ${j.job_number}, ${j.day}\n${lines.join('\n')}`.slice(0, 900);
    if ((await send({ to, body }).catch(() => ({ ok: false }))).ok) sent++;
  }
  return sent;
}

// ================================================================ repeating faults

const FAULTS = [
  ['not cooling', /not? *(cool|cold|freez)|warm(ing)? (inside|up)|isn'?t (cold|cooling|freezing)/i],
  ['leaking', /leak|water on|puddle|flood/i],
  ['not draining', /drain/i],
  ['not heating', /not? *heat|no heat|isn'?t heating|not (getting )?hot|won'?t heat/i],
  ['noise', /nois|loud|rattl|bang|grind|squeal/i],
  ['will not start', /(won'?t|will not|not) *(start|turn on|power)|no power|dead/i],
  ['door or seal', /door|seal|gasket|latch/i],
  ['not spinning', /spin|agitat/i]
];
export const faultOf = (text) => FAULTS.find(([, re]) => re.test(String(text || '')))?.[0] || '';

/** The same model failing the same way on two or more orders in six months. */
export async function repeatFaults({ now = new Date() } = {}) {
  if (!hasDb()) return [];
  const since = new Date(now.getTime() - 180 * 86400000).toISOString();
  await ensureJobSchema();
  const tickets = await rowsOf(`SELECT order_id, issue, appliance FROM service_tickets WHERE order_id IS NOT NULL AND opened_at > $1`, [since]);
  const cases = await rowsOf(
    `SELECT o.id AS order_id, t.title AS issue, '' AS appliance
       FROM customer_tasks t JOIN orders o ON o.order_number = substring(t.title from 'BB-[0-9]+')
      WHERE t.title ~ 'Case \\((warranty|doa|damage|missing parts|complaint)' AND t.title NOT LIKE '%NOT verified%' AND t.created_at > $1`, [since]);
  const groups = new Map();
  for (const c of [...tickets, ...cases]) {
    const fault = faultOf(c.issue);
    if (!fault) continue;
    let units = (await orderUnits(c.order_id)).filter((u) => u.model);
    if (units.length > 1) {
      const said = `${c.appliance} ${c.issue}`.toLowerCase();
      units = units.filter((u) => careKey(String(u.category || '').toLowerCase()) && careKey(String(u.category || '').toLowerCase()) === careKey(said));
    }
    if (units.length !== 1) continue;          // cannot tell which appliance: do not guess
    const key = `${units[0].model.toUpperCase()}|${fault}`;
    const g = groups.get(key) || { model: units[0].model, make: units[0].make || '', fault, orders: new Set() };
    g.orders.add(c.order_id);
    groups.set(key, g);
  }
  const repeats = [...groups.values()].filter((g) => g.orders.size >= 2);
  if (!repeats.length) return [];
  const stock = await getAvailable().catch(() => []);
  return repeats.map((g) => ({
    model: g.model, make: g.make, fault: g.fault, count: g.orders.size,
    onFloor: stock.filter((u) => loose(u.model) === loose(g.model)).map((u) => u.id)
  }));
}

async function faultAlerts(now) {
  if (minutesOf(now) < 9 * 60 || minutesOf(now) >= 20 * 60 || !await claim('fault_scan', dayOf(now))) return 0;
  let sent = 0;
  for (const f of await repeatFaults({ now })) {
    if (!f.onFloor.length || !await claim('fault_alert', `${f.model}|${f.fault}|${f.count}`.toUpperCase())) continue;
    await postToTeam({ kind: 'sales', handoff: true, title: `Repeat fault: ${f.make} ${f.model}, ${f.fault}`, lines: [`${f.count} orders in six months reported "${f.fault}".`, `Still on the floor: ${f.onFloor.slice(0, 10).join(', ')}. Test these before they sell.`] });
    sent++;
  }
  return sent;
}

// ================================================================ after a repair

/** Two days after our own repair was marked fixed: is it actually gone? Once, by text. */
async function repairChecks(now) {
  if (!smsWindowOpen(now)) return 0;
  await ensureJobSchema();
  // client_id NULL: another company's customer is theirs to follow up, not ours.
  const rows = await rowsOf(
    `SELECT id, phone FROM jobs WHERE type = 'service_call' AND status = 'done' AND outcome = 'fixed' AND client_id IS NULL
        AND completed_at < $1::timestamptz - interval '2 days' AND completed_at > $1::timestamptz - interval '6 days'
      ORDER BY id LIMIT 20`, [now.toISOString()]);
  let sent = 0;
  for (const j of rows) {
    const to = cleanPhone(j.phone);
    if (!to || !await claim('repair_ask', j.id)) continue;
    const r = await sendSms({ to, body: `Bargain Bay: we repaired your appliance a few days ago. Is the problem gone? If anything is still wrong, call or text ${MAIN_LINE_SPOKEN}.` }).catch(() => ({ ok: false }));
    if (r.ok) sent++;
  }
  return sent;
}

export async function cronTick({ now = new Date() } = {}) {
  if (!hasDb()) return {};
  const out = {};
  const jobs = { directions: visitDirections, soldWarnings: visitSoldWarnings, noShows: visitNoShows, dayAfter: visitDayAfter, briefs: techBriefs, faults: faultAlerts, repairChecks };
  for (const [name, fn] of Object.entries(jobs)) {
    try { out[name] = await fn(now); } catch (e) { console.error(`rx-service ${name} failed`, e.message); out[name] = 0; }
  }
  return out;
}

export async function reportSections({ now = new Date(), days = 1 } = {}) {
  if (!hasDb()) return [];
  try {
    const since = new Date(now.getTime() - days * 86400000).toISOString();
    const events = async (kind) => (await rowsOf('SELECT detail FROM receptionist_events WHERE kind=$1 AND at > $2 ORDER BY at DESC LIMIT 15', [kind, since])).map((r) => r.detail);
    const outcomes = await rowsOf(
      `SELECT outcome FROM customer_tasks WHERE title LIKE 'Showroom visit %' AND done_at > $1 AND coalesce(outcome,'') <> '' LIMIT 15`, [since]);
    const sections = [
      { title: 'Showroom visits: outcomes and why people did not buy', lines: [...await events('visit_reason'), ...outcomes.map((o) => o.outcome).filter((o) => !NO_SHOW.test(o))] },
      { title: 'Repairs the customer says are not fixed', lines: (await events('repair_check')).filter((d) => d.startsWith('not_fixed')) },
      { title: 'Damage claims waiting on a decision', lines: await events('damage_claim') },
      { title: 'Part enquiries', lines: await events('part_ask') },
      { title: 'New money asked about on the phone', lines: await events('opportunity') }
    ];
    if (days >= 7) sections.push({ title: 'Repeating faults by model', lines: (await repeatFaults({ now })).map((f) => `${f.make} ${f.model}: ${f.fault} x${f.count}, ${f.onFloor.length} still on the floor`) });
    return sections.filter((s) => s.lines.length);
  } catch (e) { console.error('rx-service report failed', e.message); return []; }
}

export const PROMPT = `Visits: if a caller is coming in for a particular unit, call visit_update topic=unit with its reference. "I'm outside" or "running late": visit_update at once. If someone visited and did not buy, ask once, kindly, what stopped them and record it with topic=feedback.
Repairs: for something we sold, call unit_record before asking for any model or serial. Never say a repair is covered, free, or booked for a day unless a tool said so. If a part is needed, offer to put in the second visit (service_followup topic=second_visit). Claims for spoiled food or water damage: topic=damage; never promise compensation.
Extras: when delivery is being arranged, mention only the install, haul-away or door removal that fits (addons_for), once. Offer trade-in if they mention an old appliance. A landlord, or a business needing deliveries: opportunity topic=landlord or delivery_business. Only a clearly delighted customer may be asked about the affiliate programme, once.`;
