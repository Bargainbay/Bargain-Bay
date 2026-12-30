// Receptionist, ideas 158-187 and 196-200: notices and delays, a driver waiting
// at a door, delivery ratings, fair interest in one-of-a-kind units, follow-up of
// missed calls and the owner's reports.
//
// Same rules as lib/receptionist.js. Every text goes to a number already in our
// records (or the one the order was just verified against), and nothing here
// places a call, moves money or promises a unit.
import { hasDb, query } from './db';
import { getSetting, setSetting } from './settings';
import { upsertCustomer } from './customers';
import { addTask, logActivity } from './crm';
import { sendSms } from './sms';
import { sendEmail, esc } from './email';
import { getAvailable } from './inventory';
import { specFor, sizeLine } from './model-specs';
import { ensureRatingsSchema } from './ratings';
import { findStaff } from './staff-texts';
import { formatPhone, money, REVIEW_URL, SERVICE_EMAIL, CUSTOMER_SERVICE_EMAIL } from './constants';
import {
  clean, cleanPhone, smsWindowOpen, followUpDue, verifiedOrder, NO_MATCH_SAY, normalizeOrderNumber,
  postToTeam, staffNumbers, approvalNumbers
} from './receptionist';
import { logEvent, countRecent, claim, getReceptionistConfig } from './receptionist-log';
import { holdRequest } from './receptionist-extra';
import { TEST_NUMBER } from './voice-inbound';

const MAIN_LINE_SPOKEN = '(647) 943-7714';
const TZ = 'America/Toronto';
const fmt = (p) => { try { return p ? formatPhone(p) : ''; } catch { return p || ''; } };
const callerPhone = (i) => cleanPhone(i.phone) || cleanPhone(i.caller_phone);
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const yes = (v) => v === true || v === 'true';
const dayOf = (now) => now.toLocaleDateString('en-CA', { timeZone: TZ });
const hourOf = (now) => Number(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(now));
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const addDays = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const rowsOf = async (sql, params) => (await query(sql, params).catch((e) => { console.error('rx-ops', e.message); return { rows: [] }; })).rows;

// ---------------------------------------------------------------- office settings
// What the office types: dated notices (holiday, early close, storm), today's
// delivery delay, and approved answers to questions callers keep asking.
export const NOTICES_KEY = 'receptionist_notices';

export function normalizeNotices(v = {}) {
  const notices = (Array.isArray(v.notices) ? v.notices : []).map((n) => {
    const text = clean(n?.text, 240), from = isDay(n?.from) ? n.from : '';
    const to = isDay(n?.to) && n.to >= from ? n.to : from;
    return text && from ? { text, from, to } : null; // an undated notice would never stop
  }).filter(Boolean).slice(0, 20);
  const d = v.delay || {};
  const message = clean(d.message, 200);
  const delay = isDay(d.date) && message ? { date: d.date, message, driverId: Number(d.driverId) || null } : null;
  const answers = (Array.isArray(v.answers) ? v.answers : [])
    .map((a) => ({ question: clean(a?.question, 200), answer: clean(a?.answer, 500) }))
    .filter((a) => a.question && a.answer).slice(0, 100);
  return { notices, delay, answers };
}

export async function getNotices() {
  try { return normalizeNotices((await getSetting(NOTICES_KEY, null)) || {}); } catch { return normalizeNotices({}); }
}
export async function saveNotices(input) {
  const v = normalizeNotices(input);
  await setSetting(NOTICES_KEY, v);
  return v;
}

/** What is true today, in one line the receptionist can say. '' when there is nothing. */
export async function noticeLine({ now = new Date() } = {}) {
  const v = await getNotices();
  const today = dayOf(now);
  const lines = v.notices.filter((n) => n.from <= today && today <= n.to).map((n) => n.text);
  if (v.delay?.date === today) lines.push(`Deliveries today: ${v.delay.message}`);
  return lines.join(' ');
}

export async function noticesAction(input = {}, { now = new Date() } = {}) {
  const line = await noticeLine({ now });
  return line ? { ok: true, say: line } : { ok: true, say: '', none: 'No notices today. Say nothing about it.' };
}

// ---------------------------------------------------------------- hooks for the route
export const noteOutcome = (phone, action) => logEvent('outcome', { phone, detail: clean(action, 40) });
export function noteUnfilled(q, { phone = '', maxPrice = 0 } = {}) {
  const what = clean(q, 120);
  if (!what) return Promise.resolve(false);
  return logEvent('unfilled', { phone, detail: `${what}${Number(maxPrice) ? ` (under ${money(Number(maxPrice))})` : ''}` });
}

// ---------------------------------------------------------------- shared
/** A call-back on the sales list, once per open title. Returns the task id, or null. */
async function addFollowUp({ phone, name, title, note, dueOn }) {
  if (!hasDb()) return null;
  try {
    const customerId = await upsertCustomer({ phone, name: name || null });
    if (!customerId) return null;
    const t = clean(title, 280);
    const { rows } = await query('SELECT id FROM customer_tasks WHERE customer_id=$1 AND title=$2 AND done_at IS NULL LIMIT 1', [customerId, t]);
    if (rows.length) return rows[0].id;
    const task = await addTask({ customerId, title: t, note: note || `Phone: ${fmt(phone)}\nTaken by the phone receptionist.`, dueOn, ownerEmail: null, createdBy: 'phone receptionist' });
    await logActivity({ customerId, kind: 'call', byName: 'Phone receptionist', body: t });
    return task?.id || null;
  } catch (e) { console.error('rx-ops follow-up failed', e.message); return null; }
}

// ---------------------------------------------------------------- a driver at a door
async function driverByPhone(phone) {
  const d = last10(phone);
  if (d.length !== 10 || !hasDb()) return null;
  const rows = await rowsOf(`SELECT id, name FROM users WHERE is_driver = true AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $1 LIMIT 1`, [d]);
  return rows[0] || null;
}

/** The driver rings us; we text the customer on that stop. Only the number on the call counts. */
export async function driverWaiting(input = {}, { now = new Date() } = {}) {
  const driver = await driverByPhone(input.caller_phone);
  if (!driver) return { ok: false, say: "I can only do that from a driver's phone. I can take a message for the delivery team instead." };
  const order = normalizeOrderNumber(input.order_number);
  const jobs = (await rowsOf(
    `SELECT j.id, j.phone, o.phone AS order_phone, o.order_number FROM jobs j LEFT JOIN orders o ON o.id = j.order_id
      WHERE (j.driver_id = $1 OR j.driver2_id = $1) AND j.job_date = $2::date AND j.status IN ('on_the_way','arrived')
      ORDER BY j.id`, [driver.id, dayOf(now)])).filter((j) => !order || j.order_number === order);
  if (!jobs.length) return { ok: false, say: "I don't see a stop of yours in progress to match that. Call the office." };
  if (jobs.length > 1) return { ok: false, say: 'Which order number is the stop?' };
  const job = jobs[0];
  const to = cleanPhone(job.phone) || cleanPhone(job.order_phone);
  let texted = false, already = false;
  // Another company's client is never texted under our name.
  if (job.order_number && to) {
    if (await claim('driver_waiting', job.id)) {
      const r = await sendSms({ to, body: `Bargain Bay: our driver is at your address now with order ${job.order_number}. Please come to the door, or text ${MAIN_LINE_SPOKEN}.` }).catch(() => ({ ok: false }));
      texted = !!r.ok;
    } else already = true;
  }
  if (!already) {
    const line = `Driver ${clean(driver.name, 60)} is waiting at stop ${job.order_number || `job ${job.id}`}. Customer ${texted ? 'was texted' : 'could NOT be texted - please ring them now'}.`;
    await postToTeam({ kind: 'delivery', handoff: true, title: 'Driver waiting: customer not answering', lines: [line] });
    if (smsWindowOpen(now)) for (const n of staffNumbers('delivery')) await sendSms({ to: n, body: clean(`Bargain Bay: ${line}`, 300) }).catch(() => {});
  }
  return {
    ok: true, texted,
    say: texted ? "I've texted the customer that you're at the door, and told the delivery team."
      : already ? 'The customer has already been texted for this stop. Call the office if nobody comes.'
        : "I couldn't text the customer, so I've asked the delivery team to ring them."
  };
}

// ---------------------------------------------------------------- rating a delivery
// Google forbids asking only happy customers, so everyone is offered the link.
export async function rateDelivery(input = {}, { now = new Date() } = {}) {
  const v = await verifiedOrder(input.order_number, callerPhone(input));
  if (!v.ok) return { ok: false, verified: false, say: NO_MATCH_SAY };
  const o = v.order;
  const rating = Math.round(Number(input.rating));
  if (!(rating >= 1 && rating <= 5)) return { ok: false, say: 'Out of five, how did the delivery or pickup go?' };
  if (o.status !== 'delivered') return { ok: false, say: "I don't have that order as delivered yet, so I can't rate it. Is something wrong with it?" };
  const comment = clean(input.note, 600);
  let saved = false;
  try {
    await ensureRatingsSchema();
    const { rows } = await query('SELECT 1 FROM order_ratings WHERE order_id = $1 LIMIT 1', [o.id]);
    // A rating they typed themselves is never overwritten by a phone call.
    if (!rows.length) await query('INSERT INTO order_ratings (order_id, order_number, rating, comment) VALUES ($1,$2,$3,$4)', [o.id, o.order_number, rating, comment || null]);
    saved = true;
  } catch (e) { console.error('rx-ops rating failed', e.message); }
  if (await claim('rating', o.order_number)) await logEvent('rating_score', { phone: o.phone, detail: `${rating} ${o.order_number} ${comment}` });

  let alerted = false;
  if (rating <= 3 && await claim('low_rating', o.order_number)) {
    const line = `${o.order_number} rated ${rating}/5 by phone. ${comment || 'No reason given.'}`;
    const taskId = await addFollowUp({ phone: o.phone, title: `Call back (low rating ${rating}/5) ${o.order_number}`, dueOn: followUpDue(now) });
    const post = await postToTeam({ kind: 'sales', handoff: true, title: `Low delivery rating: ${o.order_number}`, lines: [line, 'Call them today.'] });
    const mail = await sendEmail({ to: CUSTOMER_SERVICE_EMAIL, subject: `Low delivery rating ${rating}/5 - ${o.order_number}`, html: `<p>${esc(line)}</p>` }).catch(() => ({ ok: false }));
    if (smsWindowOpen(now)) for (const to of approvalNumbers()) await sendSms({ to, body: clean(`Bargain Bay LOW RATING: ${line}`, 320) }).catch(() => {});
    alerted = !!(taskId || post.ok || mail?.ok);
  }

  let linked = false;
  if (yes(input.agreed) && smsWindowOpen(now) && await claim('review_link', o.order_number)) {
    const r = await sendSms({ to: cleanPhone(o.phone), body: `Bargain Bay: thank you. If you'd like to leave a Google review: ${REVIEW_URL}` }).catch(() => ({ ok: false }));
    linked = !!r.ok;
  }
  return {
    ok: saved || alerted, rating, review_link_sent: linked,
    say: `${saved ? 'Thank you, I\'ve noted that.' : "Thank you - I couldn't save that here."}${rating <= 3 && alerted ? " I'm sorry it wasn't better. I've asked the team to contact you." : ''}${linked ? " I've texted you the Google review link." : ''}`,
    ...(yes(input.agreed) ? {} : { then: 'Ask everyone, whatever the rating: "Would you like a text with our Google review link?" Call again with agreed=true only after a yes.' })
  };
}

// ---------------------------------------------------------------- where they heard of us
const SOURCES = [
  ['Facebook Marketplace', /market ?place/], ['Facebook', /facebook|\bfb\b|meta/], ['Instagram', /insta/], ['TikTok', /tik ?tok/], ['YouTube', /you ?tube/],
  ['Google', /google|search|online|maps/], ['Kijiji', /kijiji/], ['Friend or family', /friend|family|neighbou?r|referr|told/], ['Bought before', /before|repeat|again|previous/],
  ['Drove past', /drov|drive|walk|sign|passing/], ['Flyer or print', /flyer|paper|print|mail/]
];
export async function heardFrom(input = {}) {
  const said = clean(input.topic, 100).toLowerCase();
  if (!said) return { ok: false, say: '' };
  const source = SOURCES.find(([, re]) => re.test(said))?.[0] || 'Other';
  const phone = callerPhone(input);
  if (!phone || !(await countRecent('heard', phone))) await logEvent('heard', { phone, detail: source });
  return { ok: true, say: '' };
}

// ---------------------------------------------------------------- two buyers, one unit
/** Order of asking, by time. It holds nothing: whoever pays first gets the unit. */
export async function unitQueue(input = {}, { now = new Date() } = {}) {
  const phone = callerPhone(input), sku = clean(input.sku, 40).toUpperCase();
  if (!phone) return { ok: false, say: 'What number can we reach you on?' };
  if (!sku) return { ok: false, say: 'Which one is it you want?' };
  if (!yes(input.agreed)) return { ok: false, ask_consent: 'Ask: "So you do want to buy this one? I can note the time you asked." Call again with agreed=true only after a clear yes.' };
  const hold = await holdRequest(input);
  if (!hold.ok) return hold;
  await logEvent('unit_interest', { phone, detail: sku, ref: `${sku}|${phone}|${dayOf(now)}` });
  const line = await rowsOf(
    `SELECT phone_key FROM receptionist_events WHERE kind='unit_interest' AND detail=$1 AND at > now() - interval '72 hours'
      GROUP BY phone_key ORDER BY min(id)`, [sku]);
  const position = line.findIndex((r) => r.phone_key === phone) + 1;
  if (!position) return { ok: true, held: false, say: hold.say };
  if (position > 1) await postToTeam({ kind: 'sales', lines: [`${sku}: ${fmt(phone)} is number ${position} to ask by phone. Call in the order they asked.`] });
  return {
    ok: true, held: false, position,
    say: `${position === 1 ? "I've noted you as first to ask about it by phone." : `Someone asked about it before you, so you're number ${position}.`} It isn't held, though: whoever pays first gets it. Someone will call you, or you can check out online now.`
  };
}

// ---------------------------------------------------------------- moving house
export async function noteMove(input = {}, { now = new Date() } = {}) {
  const phone = callerPhone(input), date = isDay(input.date) ? input.date : '';
  if (!phone) return { ok: false, say: 'What number can we reach you on?' };
  if (!date || date < dayOf(now) || date > addDays(dayOf(now), 366)) return { ok: false, say: 'Roughly what date is the move?' };
  if (!yes(input.agreed)) return { ok: false, ask_consent: 'Ask: "Would you like one of us to check in after you move?" Call again with agreed=true only after a yes.' };
  const what = clean(input.interest, 160);
  const id = await addFollowUp({ phone, name: clean(input.name, 80), title: `Check in after their move (${date})${what ? `: ${what}` : ''}`, dueOn: addDays(date, 7) });
  return id ? { ok: true, say: "Congratulations on the new place. I've noted that someone will check in about a week after you move." }
    : { ok: false, say: "Congratulations on the new place. I couldn't save a reminder here, so do call us once you're in." };
}

// ---------------------------------------------------------------- what we know
const STOP = new Set('a an the is are do does did can could you your i me my we our of to on in at for and or it that this there what when where how if with have has be will would get any'.split(' '));
const keyWords = (s) => [...new Set(clean(s, 300).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w)).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)))];

export async function houseAnswer(input = {}) {
  const asked = keyWords(input.question);
  let best = null;
  for (const a of (await getNotices()).answers) {
    const words = keyWords(a.question);
    const hit = words.filter((w) => asked.includes(w)).length;
    const score = words.length ? hit / words.length : 0;
    if (score >= 0.6 && hit >= Math.min(2, words.length) && (!best || score > best.score)) best = { score, answer: a.answer };
  }
  return best ? { ok: true, say: best.answer } : { ok: false, say: '', then: 'No approved answer. Say you do not know yet and call note_gap.' };
}

/** Confirmed measurements only: a guessed width sends a fridge back from the doorway. */
export async function applianceFacts(input = {}) {
  const sku = clean(input.sku, 40).toUpperCase();
  let unit = null;
  try { unit = (await getAvailable()).find((u) => String(u.id).toUpperCase() === sku || String(u.model || '').toUpperCase() === sku); } catch { /* said below */ }
  // People also ask about the one they already bought: the sizes are the same.
  if (!unit && sku && hasDb()) {
    const { rows } = await query('SELECT sku AS id, make, model, category, title FROM products WHERE upper(sku) = $1 OR upper(model) = $1 LIMIT 1', [sku]).catch(() => ({ rows: [] }));
    unit = rows[0] || null;
  }
  if (!unit) return { ok: false, say: "I don't have that one's details here, so I'll have someone check." };
  const spec = specFor(unit);
  const facts = spec ? [
    spec.configuration, sizeLine(spec) && `Size in inches: ${sizeLine(spec)}`, spec.capacity && `Capacity: ${spec.capacity}`,
    spec.fuel && `Fuel: ${spec.fuel}`, spec.finish && `Finish: ${spec.finish}`
  ].filter(Boolean).map((x) => clean(x, 120)) : [];
  return facts.length ? { ok: true, facts, say_how: 'Answer only what they asked. Anything not listed here you do not know.' }
    : { ok: false, say: "I don't have confirmed measurements for that model, so I'll have someone check." };
}

// ---------------------------------------------------------------- delays
async function textDelays({ now }) {
  const { delay } = await getNotices();
  if (!delay || delay.date !== dayOf(now) || !smsWindowOpen(now)) return { sent: 0, failed: 0 };
  const jobs = await rowsOf(
    `SELECT j.id, j.phone, o.phone AS order_phone, o.order_number FROM jobs j JOIN orders o ON o.id = j.order_id
      WHERE j.job_date = $1::date AND j.type = 'delivery' AND j.status IN ('unscheduled','scheduled','on_the_way')
        AND o.status NOT IN ('cancelled','refunded','delivered')
        AND ($2::int IS NULL OR j.driver_id = $2 OR j.driver2_id = $2)
      ORDER BY j.id LIMIT 60`, [delay.date, delay.driverId]);
  const sent = [], failed = [];
  for (const j of jobs) {
    if (!(await claim('delay_text', `${j.id}|${delay.date}|${delay.message}`))) continue;
    const to = cleanPhone(j.phone) || cleanPhone(j.order_phone);
    const r = to ? await sendSms({ to, body: `Bargain Bay, about your delivery today (order ${j.order_number}): ${delay.message} Questions? Text ${MAIN_LINE_SPOKEN}.` }).catch(() => ({ ok: false })) : { ok: false };
    (r.ok ? sent : failed).push(j.order_number);
    await logEvent('delay_result', { phone: to, detail: `${r.ok ? 'sent' : 'NOT sent'} ${j.order_number}` });
  }
  if (sent.length || failed.length) {
    await postToTeam({
      kind: 'delivery', handoff: failed.length > 0, title: `Delay texts: ${sent.length} sent, ${failed.length} not`,
      lines: [sent.length && `Text sent: ${sent.join(', ')}`, failed.length && `NOT reached, please ring: ${failed.join(', ')}`]
    });
  }
  return { sent: sent.length, failed: failed.length };
}

// ---------------------------------------------------------------- missed and unfinished calls
/** Inbound calls to the receptionist's number, newest first. null = could not ask. */
async function twilioCalls(filter = '', { pages = 1, fetchImpl = fetch } = {}) {
  const sid = process.env.TWILIO_ACCOUNT_SID, token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) return null;
  let url = `/2010-04-01/Accounts/${sid}/Calls.json?To=${encodeURIComponent(TEST_NUMBER())}&PageSize=100${filter}`;
  const out = [];
  try {
    for (let i = 0; i < pages && url; i++) {
      const res = await fetchImpl(`https://api.twilio.com${url}`, { headers: { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` }, signal: AbortSignal.timeout(10000) });
      if (!res.ok) return null;
      const j = await res.json();
      out.push(...(j.calls || []));
      url = j.next_page_uri || '';
    }
  } catch (e) { console.error('rx-ops twilio read failed', e.message); return null; }
  return out.filter((c) => c.direction === 'inbound' && c.from !== c.to);
}

async function followUpMissed({ now, fetchImpl }) {
  if (!hasDb()) return { followed: 0 };
  const calls = await twilioCalls('', { fetchImpl });
  if (!calls) return { followed: 0 };
  // Only trust "nothing was recorded" if the route is actually recording outcomes.
  const logging = (await rowsOf(`SELECT 1 FROM receptionist_events WHERE kind='outcome' AND at > now() - interval '7 days' LIMIT 1`, [])).length > 0;
  let followed = 0;
  for (const c of calls) {
    if (followed >= 10) break;
    const at = new Date(c.start_time || c.date_created);
    const age = now - at;
    const phone = cleanPhone(c.from);
    if (!phone || !/^\+1[2-9]\d{9}$/.test(phone) || !(age > 10 * 60000 && age < 24 * 3600000)) continue;
    const short = ['no-answer', 'busy', 'failed', 'canceled'].includes(c.status) || (c.status === 'completed' && Number(c.duration || 0) < 20);
    if (!short && !(logging && c.status === 'completed' && age > 30 * 60000)) continue;
    if ((await rowsOf(`SELECT 1 FROM receptionist_events WHERE kind='missed' AND ref=$1`, [c.sid])).length) continue;
    const since = new Date(at.getTime() - 60000).toISOString();
    const done = await rowsOf(
      `SELECT 1 FROM receptionist_events WHERE phone_key=$1 AND at > $2 AND kind NOT IN ('call','missed')
       UNION ALL SELECT 1 FROM customer_activity a JOIN customers cu ON cu.id = a.customer_id WHERE cu.phone_key=$1 AND a.at > $2
       UNION ALL SELECT 1 FROM orders WHERE created_at > $2 AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $3
       LIMIT 1`, [phone, since, last10(phone)]);
    if (done.length) continue;
    if ((await findStaff(last10(phone))).matches.some((m) => m.phoneKey === phone) || await driverByPhone(phone)) continue;
    const what = short ? 'missed or cut-off call' : 'call ended with nothing recorded';
    const taskId = await addFollowUp({
      phone, title: `Call back (${what}) ${fmt(phone)}`, dueOn: followUpDue(now),
      note: `Phone: ${fmt(phone)}\nCalled ${at.toLocaleString('en-CA', { timeZone: TZ })}, ${Number(c.duration || 0)}s.`
    });
    if (!taskId) continue; // not logged, so the next run tries again
    await logEvent('missed', { phone, ref: c.sid, detail: `task ${taskId}` });
    await postToTeam({ kind: 'sales', handoff: true, title: `Call back: ${what}`, lines: [`${fmt(phone)}, ${at.toLocaleString('en-CA', { timeZone: TZ })}`] });
    followed++;
  }
  return { followed };
}

// ---------------------------------------------------------------- the reports
const SOLD = `o.status NOT IN ('cancelled','refunded','pending_payment')`;
const SAME_PHONE = `right(regexp_replace(e.phone_key, '\\D', '', 'g'), 10) = right(regexp_replace(coalesce(o.phone,''), '\\D', '', 'g'), 10)`;

/** Orders placed up to 30 days after that number phoned. Not proof the call caused it. */
async function salesToCallers(fromIso, toIso) {
  return rowsOf(
    `SELECT o.order_number, o.total::float8 AS total, to_jsonb(o)->>'source' AS source,
            (SELECT min(e.at) FROM receptionist_events e WHERE e.kind='call' AND e.phone_key IS NOT NULL AND ${SAME_PHONE}
               AND e.at < o.created_at AND e.at > o.created_at - interval '30 days') AS called
       FROM orders o WHERE o.created_at >= $1 AND o.created_at < $2 AND ${SOLD}
        AND EXISTS (SELECT 1 FROM receptionist_events e WHERE e.kind='call' AND e.phone_key IS NOT NULL AND ${SAME_PHONE}
               AND e.at < o.created_at AND e.at > o.created_at - interval '30 days')
      ORDER BY o.created_at`, [fromIso, toIso]);
}

/** Questions grouped by their words, most asked first. */
function groupQuestions(rows) {
  const groups = [];
  for (const r of rows) {
    const words = keyWords(r.detail);
    if (!words.length) continue;
    let g = groups.find((x) => {
      const same = words.filter((w) => x.words.includes(w)).length;
      return same / new Set([...words, ...x.words]).size >= 0.5;
    });
    if (!g) groups.push(g = { words, text: clean(r.detail, 160), count: 0, phones: new Set() });
    g.count++;
    if (r.phone_key) g.phones.add(r.phone_key);
  }
  return groups.sort((a, b) => b.count - a.count);
}

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const hourSay = (h) => `${((h + 11) % 12) + 1} ${h < 12 ? 'a.m.' : 'p.m.'}`;

export async function reportSections({ now = new Date(), days = 1 } = {}) {
  if (!hasDb()) return [];
  const since = (d) => new Date(now.getTime() - d * 86400000).toISOString();
  const until = new Date(now.getTime() + 60000).toISOString();
  const out = [];
  const add = (title, lines) => { if (lines.length) out.push({ title, lines }); };
  const events = (kind, d) => rowsOf(`SELECT at, phone_key, detail FROM receptionist_events WHERE kind=$1 AND at > $2 ORDER BY at DESC LIMIT 500`, [kind, since(d)]);

  const low = (await events('rating_score', days)).filter((r) => Number(r.detail[0]) <= 3);
  add('Low delivery ratings', low.map((r) => clean(r.detail, 200)));
  add('Delay texts', (await events('delay_result', days)).map((r) => r.detail));

  const missed = await rowsOf(
    `SELECT e.phone_key, t.done_at, t.done_by FROM receptionist_events e
       LEFT JOIN customer_tasks t ON t.id = nullif(substring(e.detail from 'task (\\d+)'), '')::int
      WHERE e.kind='missed' AND e.at > $1 ORDER BY e.at DESC LIMIT 30`, [since(days)]);
  add('Missed or unfinished calls and their follow-up', missed.map((m) => `${fmt(m.phone_key)}: ${m.done_at ? `done${m.done_by ? ` by ${m.done_by}` : ''}` : 'NOT called back yet'}`));

  const sales = await salesToCallers(since(days), until);
  add('Sales to people who phoned first (does not prove the call caused them)', sales.slice(0, 20).map((s) => `${s.order_number} ${money(s.total)}, called ${new Date(s.called).toLocaleDateString('en-CA', { timeZone: TZ })}${s.source ? `, web visit came from ${s.source}` : ''}`));

  const heard = await events('heard', Math.max(days, 30));
  if (heard.length) {
    const bought = await rowsOf(
      `SELECT DISTINCT e.id, e.detail FROM receptionist_events e JOIN orders o ON ${SAME_PHONE} AND ${SOLD}
        AND o.created_at > e.at - interval '1 day' AND o.created_at < e.at + interval '30 days'
       WHERE e.kind='heard' AND e.at > $1`, [since(Math.max(days, 30))]);
    const tally = {};
    for (const h of heard) (tally[h.detail] ||= { n: 0, b: 0 }).n++;
    for (const b of bought) if (tally[b.detail]) tally[b.detail].b++;
    add('Where callers heard of us, last 30 days or more', Object.entries(tally).sort((a, b) => b[1].b - a[1].b || b[1].n - a[1].n).map(([k, v]) => `${k}: ${v.n} caller${v.n === 1 ? '' : 's'}, ${v.b} bought`));
  }

  const window = Math.max(days, 30);
  const buyers = new Set((await rowsOf(`SELECT DISTINCT right(regexp_replace(coalesce(o.phone,''), '\\D', '', 'g'), 10) AS p FROM orders o WHERE o.created_at > $1 AND ${SOLD}`, [since(window)])).map((r) => r.p));
  const lost = (g) => [...g.phones].filter((p) => !buyers.has(last10(p))).length;
  add('Could not answer, most asked first (add an approved answer in settings)', groupQuestions(await events('gap', window)).slice(0, 8).map((g) => `${g.count}x "${g.text}" - ${lost(g)} of those callers have not bought`));

  const wanted = groupQuestions(await events('unfilled', window)).slice(0, 8).map((g) => `Asked ${g.count}x, nothing matched: ${g.text}`);
  const alerts = await rowsOf(`SELECT collection, count(*)::int AS n, max(max_price) AS top FROM stock_alerts WHERE cancelled_at IS NULL AND expires_at > $1 GROUP BY collection ORDER BY n DESC LIMIT 8`, [now.toISOString()]);
  add('What to look for from suppliers', [...wanted, ...alerts.map((a) => `${a.n} waiting for an arrival alert on ${a.collection}${a.top ? ` (highest budget ${money(a.top)})` : ''}`)]);

  const busy = await rowsOf(
    `SELECT extract(isodow FROM at AT TIME ZONE 'America/Toronto')::int AS d, extract(hour FROM at AT TIME ZONE 'America/Toronto')::int AS h, count(*)::int AS n
       FROM receptionist_events WHERE kind='call' AND at > $1 GROUP BY 1,2 ORDER BY n DESC, 1, 2`, [since(Math.max(days, 56))]);
  const total = busy.reduce((t, r) => t + r.n, 0);
  if (total >= 30) add('Busiest call times (last 8 weeks): have someone free for call-backs', busy.slice(0, 4).map((r) => `${DAYS[r.d - 1]} around ${hourSay(r.h)}: ${r.n} of ${total} calls`));
  return out;
}

/** On the first days of a month: last month, in plain English. */
async function monthlyReport({ now, email, fetchImpl }) {
  const today = dayOf(now);
  if (!hasDb() || Number(today.slice(8)) > 3 || hourOf(now) < 9) return { sent: false };
  const end = `${today.slice(0, 7)}-01`;
  const start = `${addDays(end, -1).slice(0, 7)}-01`;
  if (!(await claim('monthly', start.slice(0, 7)))) return { sent: false };
  const inMonth = (col) => `(${col} AT TIME ZONE 'America/Toronto')::date >= $1::date AND (${col} AT TIME ZONE 'America/Toronto')::date < $2::date`;
  const p = [start, end];
  const [calls, tasks, sales, gaps, ratings] = await Promise.all([
    rowsOf(`SELECT count(*)::int AS n, count(DISTINCT phone_key)::int AS people FROM receptionist_events WHERE kind='call' AND ${inMonth('at')}`, p),
    rowsOf(`SELECT count(*)::int AS n, count(done_at)::int AS done FROM customer_tasks WHERE created_by='phone receptionist' AND ${inMonth('created_at')}`, p),
    // Bounds widened by a few hours either way, then filtered to the Toronto month.
    salesToCallers(`${addDays(start, -1)}T00:00:00Z`, `${addDays(end, 1)}T00:00:00Z`).then(async (rows) => {
      const ok = new Set((await rowsOf(`SELECT order_number FROM orders WHERE ${inMonth('created_at')}`, p)).map((r) => r.order_number));
      return rows.filter((r) => ok.has(r.order_number));
    }),
    rowsOf(`SELECT count(*)::int AS n FROM receptionist_events WHERE kind='gap' AND ${inMonth('at')}`, p),
    rowsOf(`SELECT count(*)::int AS n, avg(substring(detail from 1 for 1)::int)::float8 AS a FROM receptionist_events WHERE kind='rating_score' AND ${inMonth('at')}`, p)
  ]);
  const phone = await twilioCalls(`&StartTime%3E=${start}&StartTime%3C=${end}`, { pages: 10, fetchImpl });
  const hours = phone ? (phone.reduce((t, c) => t + Number(c.duration || 0), 0) / 3600).toFixed(1) : null;
  const month = new Date(`${start}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const lines = [
    `The receptionist took ${calls[0]?.n || 0} calls from ${calls[0]?.people || 0} different numbers.`,
    hours !== null ? `It spent ${hours} hours on the phone. That is call time nobody on the team had to cover.` : 'Call time could not be read this month.',
    `It left ${tasks[0]?.n || 0} follow-ups for the team; ${tasks[0]?.done || 0} are marked done.`,
    sales.length ? `${sales.length} orders, ${money(sales.reduce((t, s) => t + s.total, 0))}, came from people who had phoned in the 30 days before. That does not prove the call made the sale.` : 'No orders matched a number that had phoned.',
    `${gaps[0]?.n || 0} questions it could not answer.`,
    ratings[0]?.n ? `${ratings[0].n} delivery ratings by phone, average ${ratings[0].a.toFixed(1)} out of 5.` : 'No delivery ratings by phone.'
  ];
  const to = (await getReceptionistConfig()).reportTo || SERVICE_EMAIL;
  await email({ to, subject: `Receptionist: ${month}`, html: lines.map((l) => `<p>${esc(l)}</p>`).join('') });
  return { sent: true, lines };
}

export async function cronTick({ now = new Date(), email = sendEmail, fetchImpl } = {}) {
  const safe = (p) => p.catch((e) => { console.error('rx-ops cron', e.message); return { error: e.message }; });
  return {
    delays: await safe(textDelays({ now })),
    missed: await safe(followUpMissed({ now, fetchImpl: fetchImpl || fetch })),
    monthly: await safe(monthlyReport({ now, email, fetchImpl: fetchImpl || fetch }))
  };
}

// ---------------------------------------------------------------- what the agent is given
export const ACTIONS = {
  notices: { use: 'At the start of a call, and whenever hours, today\'s deliveries or the weather come up.', params: [], handler: noticesAction },
  driver_waiting: { use: 'Only when one of our drivers says the customer is not answering the door.', params: ['caller_phone', 'order_number'], handler: driverWaiting },
  rate_delivery: { use: 'A customer says how their delivery or pickup went, or you ask after one. rating is 1 to 5.', params: ['order_number', 'phone', 'caller_phone', 'rating', 'note', 'agreed'], handler: rateDelivery },
  heard_from: { use: 'After helping, when they say how they found us. topic is their words.', params: ['topic', 'phone', 'caller_phone'], handler: heardFrom },
  unit_queue: { use: 'A caller says they want to buy a specific unit but cannot pay right now.', params: ['sku', 'name', 'phone', 'caller_phone', 'agreed'], handler: unitQueue },
  note_move: { use: 'A caller is moving or has just bought a home and wants a check-in afterwards.', params: ['date', 'interest', 'name', 'phone', 'caller_phone', 'agreed'], handler: noteMove },
  house_answer: { use: 'Before saying you do not know something about the shop or an appliance.', params: ['question'], handler: houseAnswer },
  appliance_facts: { use: 'Will it fit, how big is it, gas or electric, how much does it hold.', params: ['sku'], handler: applianceFacts }
};

export const PROMPT = `
Personality and care:
- If you were given a name, greet them by it once. If you were told they called recently, ask "Is this about that?" and carry on from there.
- Never ask again for anything already said on this call or given to you.
- Match their pace. Brisk and to the point with a contractor or someone in a hurry; slower, one thing at a time, with someone unsure.
- A dead fridge or freezer with food in it, no stove, no washer with a baby at home: say once that you understand it is stressful, skip the small talk, set urgent=true and move straight to what can be done.
- New home: congratulate them. If they give a move date and want a check-in, use note_move.
- If we got something wrong: apologise once, plainly, say the next step and who does it. Give a time only if a tool gave you one. Do not argue or keep apologising.
- If you do not know: try house_answer, then say "I don't know yet", say the sales team or the delivery team will find out, and use note_gap.
- End every call with one sentence: what happens next, who does it, and what, if anything, they need to do.
- Say prices, times, addresses and order numbers slowly, in small groups, and offer to text them (text_summary or send_link).
- If a tool fails, say you cannot check that right now. Never quote stock or prices from memory.
- After a delivery question is settled, you may ask how it went (rate_delivery). Offer the Google review text to everyone who rates, not only the happy ones.
- When someone says how they heard of us, record it with heard_from. Do not interrogate them.
- A notice from the notices tool is true today: mention it when it affects them.
`.trim();
