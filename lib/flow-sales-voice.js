// What the phone agent does for ideas 301-340.
//
// Same rules as lib/receptionist.js: what a caller is told about themselves is
// read ONLY against the platform's caller id (caller_phone), never a recited
// number; texts go only to that caller id; nothing moves money, holds a unit or
// promises a time the team has not set.
import { query } from './db';
import { getSetting, setSetting } from './settings';
import { isOn } from './flow-switches';
import { addonsFor, ADDON_BY_KEY, isOwnUnit } from './addons';
import { loadAddonOverrides } from './addon-prices';
import { quoteDelivery } from './delivery-fee';
import { sendSms } from './sms';
import { sendEmail, esc } from './email';
import { holdRequest } from './receptionist-extra';
import { getNotices, saveNotices } from './rx-ops';
import { ensureCompetitorSchema } from './manager-brain-sales';
import { logEvent, claim, countRecent } from './receptionist-log';
import { clean, smsWindowOpen, postToTeam, approvalNumbers, staffNumbers, REPEAT_QUIET_HOURS, BUSY_SAY } from './receptionist';
import { staffByEmail } from './staff-texts';
import { WANTED_CATEGORIES, OPEN_STAGES } from './lead-rules';
import {
  PICKUP_ADDRESS, BUSINESS_HOURS, HST_RATE, SERVICE_EMAIL, money, productPath, phoneKey, returnTermsFor
} from './constants';
import { SITE_URL } from './site';
import {
  SWITCH, BY, yes, callerOf, fmt, label, priceOf, dayOf, hourOf, addDays, niceDay, clock, rows, stock,
  textBlocked, taskFor, repsOnNow
} from './flow-sales-shared';

const MAIN_LINE_SPOKEN = '(647) 943-7714';
const BLOCK_KEY = 'flow_sales_booking_block';
const skuList = (v) => [...new Set(String(v || '').toUpperCase().split(/[,\s]+/).map((s) => clean(s, 60)).filter(Boolean))].slice(0, 5);
const send = (to, body) => sendSms({ to, body }).catch(() => ({ ok: false }));

// ---------------------------------------------------------------- 301 delivery today
async function todayDelivery(body, { now = new Date() } = {}) {
  const phone = callerOf(body);
  if (!phone || !await isOn(SWITCH.callerTime)) return { ok: false, say: '' };
  const list = await rows(
    `SELECT phone, status, window_start::text AS a, window_end::text AS b FROM jobs
      WHERE job_date = $1::date AND type = 'delivery' AND status <> 'cancelled' ORDER BY id`, [dayOf(now)]);
  const mine = list.filter((j) => phoneKey(j.phone || '') === phone);
  if (!mine.length) return { ok: true, delivery_today: false, say: '' };
  const j = mine.find((x) => !['done', 'failed'].includes(x.status)) || mine[0];
  if (j.status === 'done') return { ok: true, delivery_today: true, say: 'I can see your delivery today, and our records show it has been completed. Is this about that?' };
  if (j.status === 'failed') return { ok: true, delivery_today: true, say: "I can see your delivery was due today and it wasn't completed. I'll have the delivery team call you.", next: 'Use delivery_request.' };
  const window = j.a && j.b ? `between ${clock(j.a)} and ${clock(j.b)}` : '';
  return {
    ok: true, delivery_today: true,
    say: window ? `Are you calling about today's delivery? You're booked ${window}.` : "Are you calling about today's delivery? It's on today's list, but a time window isn't set yet.",
    say_how: 'Give only the window. No address, items or money without an order number.'
  };
}

// ---------------------------------------------------------------- 302 open lead
async function callerLead(body) {
  const phone = callerOf(body);
  if (!phone) return { ok: false, say: '' };
  const avail = await stock();
  const seen = await rows(
    `SELECT detail FROM receptionist_events WHERE kind='shop_sku' AND phone_key=$1 AND at > now() - interval '30 days' ORDER BY id DESC LIMIT 5`, [phone]);
  const unit = seen.map((r) => avail.find((u) => String(u.id).toUpperCase() === String(r.detail).toUpperCase())).find(Boolean);
  if (unit) return { ok: true, open: true, reference: unit.id, say: `Are you calling about the ${unit.make} ${String(unit.category).toLowerCase()} you were looking at?` };
  const [lead] = await rows(
    `SELECT wanted_category FROM leads WHERE phone_key = $1 AND stage = ANY($2) ORDER BY id DESC LIMIT 1`, [phone, OPEN_STAGES]);
  if (lead) {
    const what = (WANTED_CATEGORIES.find(([k]) => k === lead.wanted_category) || [])[1];
    return { ok: true, open: true, say: what && lead.wanted_category !== 'other' ? `Are you calling about the ${what.toLowerCase()} you asked us about?` : 'Are you calling about your earlier enquiry?' };
  }
  return { ok: true, open: false, say: '' };
}

// ---------------------------------------------------------------- 303-305 has anyone called me back
/** The request this number is still waiting on, if any, and whether a person has been in touch. */
export async function waitingFor(phone, now = new Date()) {
  const [t] = await rows(
    `SELECT t.id, t.title, t.owner_email, t.customer_id, c.name, t.created_at,
            (SELECT max(a.at) FROM customer_activity a WHERE a.customer_id = t.customer_id AND a.at > t.created_at
               AND a.kind <> 'system' AND coalesce(a.by_name,'') NOT IN ('Phone receptionist')) AS contacted_at
       FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE c.phone_key = $1 AND t.created_by = $2 AND t.done_at IS NULL AND t.title LIKE '%Call back%'
        AND t.created_at > $3::timestamptz - interval '7 days' AND t.created_at <= $3::timestamptz
      ORDER BY t.id DESC LIMIT 1`, [phone, BY, now.toISOString()]);
  return t || null;
}

/** Second time asking: urgent. Third: the owner. Asks are counted from the calls themselves, not from anyone remembering. */
export async function escalateChase(task, phone, now = new Date()) {
  if (!task || task.contacted_at || !await isOn(SWITCH.chase)) return 0;
  if (now - new Date(task.created_at) < REPEAT_QUIET_HOURS * 3600000) return 0;
  const [c] = await rows(
    `SELECT count(*)::int AS n FROM receptionist_events WHERE kind='call' AND phone_key=$1
       AND at > (SELECT created_at FROM customer_tasks WHERE id = $2) + interval '2 minutes' AND at <= $3::timestamptz`,
    [phone, task.id, now.toISOString()]);
  const asks = 1 + (c?.n || 0);
  if (asks < 2) return asks;
  const who = `${task.name || 'Caller'} ${fmt(phone)}`;
  if (await claim('fs_chase2', task.id)) {
    await rows(
      `UPDATE customer_tasks SET title = CASE WHEN title LIKE 'URGENT %' THEN title ELSE left('URGENT ' || title, 280) END, due_on = $2::date WHERE id = $1`,
      [task.id, dayOf(now)]);
    await postToTeam({ kind: 'sales', handoff: true, title: `URGENT: ${who} is chasing`, lines: [`Called again and nobody has been logged as calling back.`, task.title] });
    if (smsWindowOpen(now)) {
      const rep = task.owner_email ? await staffByEmail(task.owner_email).catch(() => null) : null;
      for (const to of rep?.phoneKey ? [rep.phoneKey] : staffNumbers('sales')) await send(to, clean(`Bargain Bay URGENT: ${who} has called again and is still waiting. Call them now.`, 300));
    }
  }
  if (asks >= 3 && await claim('fs_chase3', task.id)) {
    await sendEmail({ to: SERVICE_EMAIL, subject: `Third call, still no call back: ${who}`, html: `<p><b>${esc(who)}</b> has asked ${asks} times and no call back is logged.</p><p>${esc(task.title)}</p>` }).catch(() => {});
    if (smsWindowOpen(now)) for (const to of approvalNumbers()) await send(to, clean(`Bargain Bay: ${who} has called ${asks} times with no call back logged.`, 300));
  }
  return asks;
}

/** An honest time, from how many are waiting and who is on. Never a number of minutes we cannot keep. */
async function callbackEta(body = {}, { now = new Date() } = {}) {
  const h = hourOf(now);
  const [q] = await rows(
    `SELECT count(*)::int AS n FROM customer_tasks WHERE created_by = $1 AND done_at IS NULL AND title LIKE '%Call back%'
       AND created_at > $2::timestamptz - interval '3 days'`, [BY, now.toISOString()]);
  const waiting = q?.n || 0;
  const { on, free } = await repsOnNow(now);
  if (h < 10 || h >= 20) return { ok: true, waiting, say: 'The team will call you once we open at ten. I cannot promise an exact time.' };
  if (!on.length) return { ok: true, waiting, say: "I can't promise a time today, but I've got you on the list for a call back." };
  const minutes = 30 + Math.ceil(waiting / on.length) * 15;
  const say = free.length && waiting <= 2 ? 'Someone is free right now and should call you shortly.'
    : minutes <= 60 ? 'You should hear from someone within about an hour.'
      : minutes <= 240 && h < 16 ? 'You should hear from someone later today.'
        : "We're busy, so it may be tomorrow. I'd rather not promise today.";
  return { ok: true, waiting, say };
}

async function callbackStatus(body, { now = new Date() } = {}) {
  const phone = callerOf(body);
  if (!phone) return { ok: false, say: 'I can check when your number shows on the call. What is the best number for you?' };
  const task = await waitingFor(phone, now);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : '';
  const time = /^([01]?\d|2[0-3]):[0-5]\d$/.test(body.time || '') ? body.time : '';
  let booked = '';
  if (date && time) {
    const h = Number(time.split(':')[0]);
    if (date < dayOf(now) || date > addDays(dayOf(now), 30) || h < 10 || h >= 20) return { ok: false, say: `We can call between ten and eight. What day and time works?` };
    const blocked = await bookingBlock({ date, time });
    if (blocked) return { ok: false, say: blocked };
    const { free } = await repsOnNow(now);
    await taskFor({ phone, name: body.name || task?.name, title: `Booked call back ${date} ${time}`, note: 'They asked for this time on the phone.', owner: task?.owner_email || free[0] || null, dueOn: date });
    await postToTeam({ kind: 'sales', handoff: true, title: `Call back booked: ${date} ${time}`, lines: [`${body.name || task?.name || 'Caller'} ${fmt(phone)}`] });
    booked = ` I've put down ${niceDay(date)} at ${clock(time)} for a call.`;
  }
  if (!task) return { ok: true, open: false, say: booked ? booked.trim() : "I don't see a request waiting under this number. Shall I take one now?", next: booked ? '' : 'Use take_message.' };
  if (task.contacted_at) {
    return { ok: true, open: true, contacted: true, say: `Our notes show someone from the team got in touch ${niceDay(dayOf(new Date(task.contacted_at)))}.${booked || ' If you missed them, what time suits you for another call?'}` };
  }
  if (!booked && now - new Date(task.created_at) < REPEAT_QUIET_HOURS * 3600000) {
    return { ok: true, open: true, contacted: false, say: BUSY_SAY, next: 'Their message is already on the list. Do not take it again. Ask only if there is anything to add.' };
  }
  await escalateChase(task, phone, now);
  const eta = booked ? { say: '' } : await callbackEta({}, { now });
  return { ok: true, open: true, contacted: false, say: `I can't see that anyone has called you back yet, and I'm sorry about that.${booked} ${eta.say} ${booked ? '' : 'Or tell me a time and I will book it.'}`.trim() };
}

// ---------------------------------------------------------------- 309, 313
async function textAddress(body, { now = new Date() } = {}) {
  const phone = callerOf(body);
  if (!phone) return { ok: false, say: `We're at ${PICKUP_ADDRESS}.` };
  if (!await isOn(SWITCH.addressText) || !smsWindowOpen(now) || await textBlocked(phone) || !await claim('fs_address', `${phone}:${dayOf(now)}`)) {
    return { ok: false, say: `We're at ${PICKUP_ADDRESS}.` };
  }
  const r = await send(phone, `Bargain Bay: ${PICKUP_ADDRESS}. ${BUSINESS_HOURS}. See you soon.`);
  return r.ok ? { ok: true, say: "I've texted you the address." } : { ok: false, say: `We're at ${PICKUP_ADDRESS}.` };
}

async function badLine(body, { now = new Date() } = {}) {
  const phone = callerOf(body);
  if (!phone) return { ok: false, say: `The line is breaking up. Please text us at ${MAIN_LINE_SPOKEN}.` };
  const about = clean(body.interest ?? body.note, 200);
  await taskFor({ phone, name: body.name, title: `Call back (bad line): ${about || 'call cut up'}`, note: 'The line was bad. Ring or text them.', dueOn: dayOf(now) });
  if (await isOn(SWITCH.badLine) && smsWindowOpen(now) && !await textBlocked(phone) && await claim('fs_badline', `${phone}:${dayOf(now)}`)) {
    const r = await send(phone, `Bargain Bay: the line was breaking up. Text what you need to ${MAIN_LINE_SPOKEN} and we'll carry on there.`);
    if (r.ok) return { ok: true, say: "The line is breaking up, so I've sent you a text. Let's carry on there." };
  }
  return { ok: true, say: "The line is breaking up. I've asked the team to call you back." };
}

// ---------------------------------------------------------------- 315, 316
export const CONTACT_KINDS = ['supplier', 'driver', 'landlord', 'client'];
const HANDLING = {
  supplier: 'A supplier. Do not sell to them. Take what it is about and who it is for, then take_message.',
  driver: 'One of our drivers. Skip sales questions. Find out which stop and what is wrong; if nobody is answering the door use driver_waiting.',
  landlord: 'A landlord or property manager. Practical and brief: what appliance, which property, how many, when. Offer to quote delivery for all at once.',
  client: 'A regular client. Greet them, skip the basics, and take what they need.'
};

async function whoIsCalling(body) {
  const phone = callerOf(body);
  const none = { ok: true, known: false, say: '', handling: 'A shopper: help them as usual.' };
  if (!phone) return none;
  const digits = phone.replace(/\D/g, '').slice(-10);
  const [c] = await rows('SELECT name, kind, note FROM flow_sales_contacts WHERE phone_key = $1', [phone]);
  let hit = c;
  if (!hit) {
    const [s] = await rows(`SELECT name, 'supplier' AS kind FROM suppliers WHERE right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $1 LIMIT 1`, [digits]);
    const [d] = s ? [] : await rows(`SELECT name, 'driver' AS kind FROM users WHERE is_driver AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $1 LIMIT 1`, [digits]);
    hit = s || d;
  }
  if (!hit) return none;
  return { ok: true, known: true, kind: hit.kind, name: hit.name, handling: HANDLING[hit.kind], note: hit.note || '', say: '', say_how: 'Caller ID can be faked: give them nothing a customer could not have.' };
}

// ---------------------------------------------------------------- 325, 336 photos the same evening
async function promisePhotos(body, { now = new Date() } = {}) {
  const phone = callerOf(body);
  if (!phone) return { ok: false, say: 'I need your number to show on the call to text you photos.' };
  const avail = await stock();
  const units = skuList(body.sku).map((s) => avail.find((u) => String(u.id).toUpperCase() === s)).filter(Boolean).slice(0, 3);
  if (!units.length) return { ok: false, say: 'Which unit would you like to see photos of?' };
  if (!yes(body.agreed)) return { ok: false, ask_consent: `Ask: "Want me to text ${fmt(phone)} the photos this evening? You can reply STOP any time." Only call again with agreed=true after a yes.`, say: '' };
  for (const u of units) await logEvent('shop_sku', { phone, detail: u.id });
  if (await isOn(SWITCH.eveningPhotos) && !await textBlocked(phone)) {
    await logEvent('fs_photos', { phone, detail: units.map((u) => u.id).join(',') });
    return { ok: true, say: hourOf(now) < 20 ? "You'll have the photos by text this evening." : "You'll have the photos by text tomorrow evening." };
  }
  await taskFor({ phone, name: body.name, title: `Send photos this evening: ${units.map((u) => u.id).join(', ')}`, note: units.map((u) => `${label(u)} ${SITE_URL}${productPath(u)}`).join('\n'), dueOn: dayOf(now) });
  return { ok: true, say: "I've asked the team to send you the photos." };
}

// ---------------------------------------------------------------- 324 hold with deposit
async function holdOption(body, { now = new Date() } = {}) {
  const phone = callerOf(body);
  if (!phone) return { ok: false, say: 'What number can we reach you on?', next: 'Use hold_request.' };
  const held = await holdRequest({ ...body, sku: skuList(body.sku)[0] || '' });
  if (!held.ok) return held;
  const note = returnTermsFor().note;
  const rules = `A hold is only in place once the team confirms it and the deposit with you. ${note}`;
  let texted = false;
  if (yes(body.agreed) && await isOn(SWITCH.holdText) && smsWindowOpen(now) && !await textBlocked(phone) && await claim('fs_hold', `${phone}:${dayOf(now)}`)) {
    texted = !!(await send(phone, `Bargain Bay: your hold request is with the team. ${rules}`)).ok;
  }
  return { ok: true, held: false, texted, rules, say: `${held.say} ${texted ? "I've texted you how deposits work." : rules}`, say_how: 'Never name a deposit amount and never ask for card details.' };
}

// ---------------------------------------------------------------- 327 one total
async function totalQuote(body) {
  const avail = await stock();
  const units = skuList(body.sku).map((s) => avail.find((u) => String(u.id).toUpperCase() === s)).filter(Boolean);
  if (!units.length) return { ok: false, say: 'Which unit should I total up?' };
  const address = clean(body.address, 160), postal = clean(body.postal, 12), city = clean(body.city, 60);
  if (!address && !postal) return { ok: false, say: "What's your postal code, so I can include delivery?" };
  const q = await quoteDelivery({ address: address || postal, city, postal }).catch(() => ({ verified: false }));
  if (!q.verified) return { ok: false, say: "I couldn't pin that address down, so I won't guess a total. The team will confirm delivery for you." };

  const overrides = await loadAddonOverrides();
  const lines = units.map((u) => ({ name: label(u), amount: priceOf(u) }));
  lines.push({ name: 'Delivery', amount: q.fee });
  const unavailable = [];
  const add = (want, keys, word) => {
    if (!yes(want)) return;
    let found = false;
    for (const u of units) {
      const offered = addonsFor(u, { priceOverrides: overrides }).filter((a) => keys(a.key));
      // The basic option only: a waterline or gas hook-up depends on the home, so the team prices those.
      const a = offered.find((x) => !/waterline|gas|stack/.test(x.key)) || null;
      if (a && isOwnUnit(u)) { lines.push({ name: `${a.label} (${u.category})`, amount: a.price }); found = true; }
    }
    if (!found) unavailable.push(word);
  };
  add(body.haul_away, (k) => k === 'haul_away', 'haul-away');
  add(body.install, (k) => /install/.test(k), 'installation');
  add(body.doors, (k) => k === 'fridge_door_removal' && !!ADDON_BY_KEY[k], 'door removal');
  const before = Math.round(lines.reduce((t, l) => t + l.amount, 0) * 100) / 100;
  const total = Math.round(before * (1 + HST_RATE) * 100) / 100;
  return {
    ok: true, lines: lines.map((l) => `${l.name}: ${money(l.amount)}`), before_tax: before, total,
    not_included: unavailable,
    say: `All in, that's ${money(total)} with tax: ${lines.map((l) => `${l.name} ${money(l.amount)}`).join(', ')}.${unavailable.length ? ` The team will price ${unavailable.join(' and ')}.` : ''}`,
    say_how: 'This is an estimate the team confirms. Prices can change and nothing is held.'
  };
}

// ---------------------------------------------------------------- 331 competitor price
async function competitorMentioned(body) {
  const store = clean(body.store, 80), item = clean(body.item ?? body.interest, 80);
  const price = Math.round((Number(String(body.price ?? '').replace(/[$,\s]/g, '')) || 0) * 100) / 100;
  if (store.length < 2 || !item || !(price > 0) || price > 100000) return { ok: false, say: '' };
  const phone = callerOf(body);
  if (await countRecent('fs_competitor', phone) >= 5) return { ok: false, say: '' };
  try {
    await ensureCompetitorSchema();
    await query(
      `INSERT INTO manager_competitor_prices (competitor, item, price, tax_included, seen_on, note, recorded_by)
       VALUES ($1,$2,$3,false,$4::date,$5,$6)`,
      [store, item, price, dayOf(new Date()), `Said by a caller, not checked. ${fmt(phone)}`.trim(), BY]);
  } catch (e) { console.error('flow-sales competitor', e.message); return { ok: false, say: '' }; }
  await logEvent('fs_competitor', { phone, detail: `${store}|${item}|${price}` });
  return { ok: true, say: '', say_how: 'Say nothing about having noted it. Never run the other store down or promise to match.' };
}

// ---------------------------------------------------------------- 318 the owner's rule for today
export async function ownerCommand(text, { now = new Date() } = {}) {
  const t = String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!/\bbook(ing|ings)?\b/.test(t)) return null;
  const open = /\b(open|resume|again|back on)\b/.test(t) && !/\b(no|not|stop)\b/.test(t);
  const closed = /\b(no|not|stop)\b/.test(t);
  if (!open && !closed) return null;
  const today = dayOf(now);
  const date = /\btomorrow\b/.test(t) ? addDays(today, 1) : today;
  const m = t.match(/\bafter (\d{1,2})(?::(\d\d))?\s*(a\.?m\.?|p\.?m\.?)?/);
  let after = '00:00';
  if (m) {
    let h = Number(m[1]);
    if (/^p/.test(m[3] || '') && h < 12) h += 12;
    else if (!m[3] && h <= 8) h += 12;
    if (h > 23) return null;
    after = `${String(h).padStart(2, '0')}:${m[2] || '00'}`;
  }
  const v = await getNotices();
  const others = v.notices.filter((n) => !n.text.startsWith('Bookings: '));
  if (open) {
    await setSetting(BLOCK_KEY, null);
    await saveNotices({ ...v, notices: others });
    return { ok: true, say: 'Bookings are open again.' };
  }
  const said = `no new bookings ${after === '00:00' ? '' : `after ${clock(after)} `}${date === today ? 'today' : `on ${niceDay(date)}`}`;
  await setSetting(BLOCK_KEY, { date, after });
  await saveNotices({ ...v, notices: [...others, { text: `Bookings: ${said}.`, from: today, to: date }] });
  return { ok: true, say: `Done. The phone will take ${said}.` };
}

/** Null when the time is fine, otherwise what to tell the caller. */
export async function bookingBlock({ date, time } = {}) {
  const b = await getSetting(BLOCK_KEY, null).catch(() => null);
  if (!b || !date || b.date !== date) return null;
  const at = /^\d{1,2}:\d\d$/.test(time || '') ? time.padStart(5, '0') : '';
  if (b.after !== '00:00' && at && at < b.after) return null;
  return b.after === '00:00' ? "We're not taking bookings for that day. Is another day good?" : `We're not taking bookings after ${clock(b.after)} that day. Can you make it earlier, or another day?`;
}

export const ACTIONS_VOICE = {
  today_delivery: { use: 'At the start of a call, if caller_context does not say who they are: is there a delivery for this number today?', params: ['caller_phone'], handler: todayDelivery },
  caller_lead: { use: 'At the start of a call from a returning number: were they looking at something?', params: ['caller_phone'], handler: callerLead },
  callback_status: { use: '"Has anyone called me back?" or chasing us. Pass date (YYYY-MM-DD) and time (HH:MM) to book a call.', params: ['caller_phone', 'name', 'date', 'time'], handler: callbackStatus },
  callback_eta: { use: 'Before saying when someone will call. Say only what this returns.', params: [], handler: callbackEta },
  text_address: { use: 'They say they are coming: offer to text the address, then call this after a yes.', params: ['caller_phone'], handler: textAddress },
  bad_line: { use: 'You have twice not been able to hear them.', params: ['caller_phone', 'name', 'interest'], handler: badLine },
  who_is_calling: { use: 'At the start of a call: supplier, driver, landlord or regular client? Follow handling.', params: ['caller_phone'], handler: whoIsCalling },
  promise_photos: { use: 'They are interested in a unit: offer photos or video this evening before they ask. sku = up to 3 references. agreed=true after a yes.', params: ['caller_phone', 'sku', 'name', 'agreed'], handler: promisePhotos },
  hold_option: { use: 'They are keen but not buying today: offer a hold with deposit.', params: ['caller_phone', 'name', 'sku', 'agreed'], handler: holdOption },
  total_quote: { use: 'One all-in total: sku (up to 5), postal or address, haul_away / install / doors = true when wanted.', params: ['sku', 'address', 'city', 'postal', 'haul_away', 'install', 'doors'], handler: totalQuote },
  competitor_mentioned: { use: 'They mention another store\'s price: store, item (model if said), price.', params: ['caller_phone', 'store', 'item', 'price'], handler: competitorMentioned }
};

export const PROMPT = `HOW TO SOUND (every call)
- If they only want to leave a message, take it in under thirty seconds: name, number, one line, take_message, done.
- Read their number back once, in groups of three, three and four. Do not repeat it again.
- When you need to look something up, say what you are doing once ("Let me check that for you"), then wait quietly.
- After a long silence ask once, gently, "Are you still there?" Wait, then say you will have someone call, and end.
- If you twice cannot hear them, use bad_line instead of asking a third time.
- Keep the call under three minutes unless they are shopping and want to carry on.
ANSWER WITHOUT LOOKING ANYTHING UP
- Where and when: ${PICKUP_ADDRESS}. ${BUSINESS_HOURS}.
- Pickup is free, by appointment. We deliver; the price depends on the postal code (delivery_quote or total_quote).
- Haul-away, installs and door removal are extra and can be added.
- Payment is by e-transfer or our secure checkout. We never take card numbers on the phone.
- Every unit is tested and working with a functional warranty: one year, three months on refurbished.
- Deposits are non-refundable. For returns use policy.
BEFORE SAYING SOMEBODY WILL CALL
- Use callback_eta and say only what it returns. Never "in five minutes".
SELLING
- Offer two choices, never a list.
- End every sales call by asking for one next step: a visit time, or the order.
- If they are keen but not ready, hold_option. If they want to see it, promise_photos before they ask.
- If nothing fits, say so honestly and offer watch_model or arrival_alert. Do not stretch something else to fit.`;
