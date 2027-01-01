// Solving it on the call: ask the owner by text, walk the caller through safe
// checks, put a service request in the technician's feed, take a texted photo,
// and keep the "we'll call you within 24 hours" promise.
import { put } from '@vercel/blob';
import { hasDb, query } from './db';
import { sendSms } from './sms';
import { sendEmail, esc } from './email';
import { getSetting } from './settings';
import { addTask, logActivity } from './crm';
import { createJob } from './jobs';
import { addJobPhoto } from './driver-jobs';
import { formatPhone, phoneKey, CUSTOMER_SERVICE_EMAIL } from './constants';
import {
  clean, cleanPhone, smsWindowOpen, followUpDue, callerCustomer, verifiedOrder, postToTeam, staffNumbers, approvalNumbers
} from './receptionist';
import { logEvent, claim, countRecent } from './receptionist-log';
import { troubleshootSteps } from './troubleshoot';

const BY = 'phone receptionist';
const LIVE_MINUTES = 5;   // an answer after this probably missed the call
const OPEN_MINUTES = 30;
const ASKS_PER_DAY = 3;
const REQUESTS_PER_DAY = 2;
const PROMISE = 'Someone will call you back within 24 hours.';

const callerPhone = (i) => cleanPhone(i.caller_phone) || cleanPhone(i.phone);
const fmt = (p) => { try { return p ? formatPhone(p) : ''; } catch { return p || ''; } };
const rowsOf = async (sql, params) => (await query(sql, params).catch((e) => { console.error('rx-solve', e.message); return { rows: [] }; })).rows;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ownerNumbers() {
  const target = await import('./manager-call').then((m) => m.managerTarget()).catch(() => '');
  return target ? [target] : approvalNumbers();
}

// ---------------------------------------------------------------- ask the owner

async function askTeam(input = {}, { now = new Date(), sms = sendSms } = {}) {
  const phone = callerPhone(input);
  const question = clean(input.question || input.note || input.message, 240);
  const no = { ok: false, asked: false, say: `I can't reach them right now. ${PROMISE}` };
  if (!question) return { ok: false, asked: false, say: 'What would you like me to check?' };
  if (!hasDb() || !phone || !smsWindowOpen(now)) return no;
  if (await countRecent('ask', phone) >= ASKS_PER_DAY) return no;
  const [{ n } = { n: 0 }] = await rowsOf(`SELECT count(*)::int AS n FROM receptionist_events WHERE kind='ask' AND at > now() - interval '1 hour'`, []);
  if (n >= 10) return no;
  const rows = await rowsOf(`INSERT INTO receptionist_events (kind, phone_key, detail) VALUES ('ask', $1, $2) RETURNING id`, [phoneKey(phone), question]);
  const id = rows[0]?.id;
  if (!id) return no;
  const name = clean(input.name, 60) || 'A caller';
  const body = clean(`Christina asks #${id} (${name}, ${fmt(phone)}, on the line now): ${question} - Reply to this text with your answer.`, 420);
  const sent = await Promise.all((await ownerNumbers()).map((to) => sms({ to, body }).catch(() => ({ ok: false }))));
  if (!sent.some((s) => s && s.ok)) return no;
  return { ok: true, asked: true, ask_id: id, say: "I've asked the team. Give me a minute, and we can keep going while I wait." };
}

async function teamAnswer(input = {}, { waitMs = 9000, stepMs = 1500 } = {}) {
  const phone = callerPhone(input);
  if (!hasDb() || !phone) return { ok: false, answered: false, say: PROMISE };
  const [ask] = await rowsOf(
    `SELECT id, at FROM receptionist_events WHERE kind='ask' AND phone_key=$1 AND at > now() - interval '${OPEN_MINUTES} minutes' ORDER BY id DESC LIMIT 1`,
    [phoneKey(phone)]);
  if (!ask) return { ok: false, answered: false, say: PROMISE };
  for (const end = Date.now() + waitMs; ;) {
    const [reply] = await rowsOf(`SELECT detail FROM receptionist_events WHERE kind='ask_reply' AND ref=$1`, [String(ask.id)]);
    if (reply) return { ok: true, answered: true, answer: reply.detail, how: 'This is from the boss. Tell the caller naturally, in your own words, and add nothing to it. Leave out anything that reads like a note to staff.' };
    if (Date.now() >= end) break;
    await sleep(stepMs);
  }
  const waited = (Date.now() - new Date(ask.at).getTime()) / 1000;
  return waited > 110
    ? { ok: true, answered: false, waiting: false, say: `I haven't heard back yet. ${PROMISE}`, then: 'Take it down now with sales_lead or take_message so it gets the call back.' }
    : { ok: true, answered: false, waiting: true, say: 'Still checking, one moment.', then: 'Carry on with anything else, then check again.' };
}

/** The owner's text back. Returns what to reply to them, or null when it is not an answer. */
export async function ownerAnswer(from, body, { now = new Date() } = {}) {
  const text = String(body || '').trim();
  if (!hasDb() || !text || /^(stop|stopall|unsubscribe|cancel|end|quit)[.!]?$/i.test(text) || /^manager\b/i.test(text)) return null;
  const owners = (await ownerNumbers()).map((p) => phoneKey(p));
  if (!owners.includes(phoneKey(from))) return null;
  const open = await rowsOf(
    `SELECT a.id, a.phone_key, a.detail, a.at FROM receptionist_events a
      WHERE a.kind='ask' AND a.at > now() - interval '${OPEN_MINUTES} minutes'
        AND NOT EXISTS (SELECT 1 FROM receptionist_events r WHERE r.kind='ask_reply' AND r.ref = a.id::text)
      ORDER BY a.id DESC LIMIT 5`, []);
  const tagged = text.match(/^#\s?(\d+)[\s:,-]*/);
  let ask = tagged ? open.find((a) => String(a.id) === tagged[1]) : null;
  if (!ask) {
    if (tagged || !open.length) return null;
    if (open.length > 1) return `More than one question is open. Start your reply with the number: ${open.map((a) => `#${a.id} ${clean(a.detail, 40)}`).join('; ')}`;
    ask = open[0];
  }
  const answer = clean(tagged ? text.slice(tagged[0].length) : text, 400);
  if (!answer) return null;
  await logEvent('ask_reply', { detail: answer, ref: String(ask.id) });
  if (now.getTime() - new Date(ask.at).getTime() <= LIVE_MINUTES * 60000) return `Got it. Christina will tell the caller: "${clean(answer, 120)}"`;
  // The call is probably over: it becomes a call-back instead of a lost answer.
  try {
    const customerId = await callerCustomer({ phone: ask.phone_key, name: 'Caller' });
    if (customerId) await addTask({ customerId, title: `Call back (phone message): ${clean(ask.detail, 100)} - owner says: ${clean(answer, 120)}`, dueOn: followUpDue(now), createdBy: BY });
  } catch (e) { console.error('late answer task failed', e.message); }
  return `The call has likely ended, so I put your answer on a call-back for ${fmt(ask.phone_key)}.`;
}

// ---------------------------------------------------------------- troubleshooting

async function troubleshoot(input = {}) {
  const r = troubleshootSteps(clean(input.item || input.appliance || input.interest, 60), clean(input.issue || input.note || input.topic, 200));
  if (r.danger) return { ok: false, danger: true, say: 'Please stop using it. If you smell gas, leave and call the gas company or 911.', then: 'open_case urgent=true.' };
  if (!r.ok) return { ok: false, say: 'Let me get a technician to look at that.', then: 'service_request.' };
  return { ok: true, steps: r.steps, how: 'One step at a time: ask them to try it, wait for the answer, then the next. Stop as soon as it works. If it still fails after these, book service_request and say what was already tried. Never add steps of your own.' };
}

// ---------------------------------------------------------------- service request

async function technician() {
  const who = clean(await getSetting('receptionist_technician', 'Dhinesh').catch(() => 'Dhinesh'), 60) || 'Dhinesh';
  const [u] = await rowsOf(`SELECT id, name FROM users WHERE is_driver = true AND name ILIKE $1 ORDER BY id LIMIT 1`, [`${who}%`]);
  return u || null;
}

async function serviceRequest(input = {}, { now = new Date(), create = createJob } = {}) {
  const phone = callerPhone(input);
  const name = clean(input.name, 80);
  const appliance = clean(input.item || input.appliance || input.interest, 120);
  const issue = clean(input.issue || input.note, 500);
  if (!phone) return { ok: false, say: 'What is the best number to reach you on?' };
  if (!name) return { ok: false, say: 'What name should I put on it?' };
  if (!appliance || !issue) return { ok: false, say: 'Which appliance is it, and what is it doing?' };
  if (!hasDb()) return { ok: false, say: PROMISE, then: 'open_case instead.' };

  const v = await verifiedOrder(input.order_number, phone);
  const address = clean(input.address, 300) || (v.ok ? clean(v.order.address, 300) : '');
  if (!address) return { ok: false, say: 'What is the address where the appliance is?' };

  const [open] = await rowsOf(
    `SELECT job_number FROM jobs WHERE type='service_call' AND status NOT IN ('done','failed','cancelled')
        AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $1 AND created_at > now() - interval '14 days' LIMIT 1`,
    [phone.replace(/\D/g, '').slice(-10)]);
  if (open) return { ok: true, duplicate: true, say: 'You already have a service request in. The technician has it, and someone will call you.' };
  const [{ n } = { n: 0 }] = await rowsOf(`SELECT count(*)::int AS n FROM receptionist_events WHERE kind='service_request' AND at > now() - interval '24 hours'`, []);
  if (await countRecent('service_request', phone) >= REQUESTS_PER_DAY || n >= 15) return { ok: false, say: PROMISE, then: 'take_message instead.' };

  const tech = await technician();
  const tried = clean(input.message, 300);
  let job;
  try {
    job = await create({
      type: 'service_call', source: 'manual', orderId: v.ok ? v.order.id : undefined,
      customerName: name, phone, address, city: clean(input.city, 60), postal: clean(input.postal, 12),
      appliance, issue, driverId: tech?.id,
      notes: `Requested on the phone. No date yet: the office sets it.${v.ok ? ` Order ${v.order.order_number}.` : ' Caller not verified against an order.'}${tried ? ` Already tried: ${tried}` : ''}`,
      createdBy: { name: 'Phone receptionist' }
    });
  } catch (e) {
    console.error('service request failed', e.message);
    return { ok: false, say: PROMISE, then: 'open_case instead.' };
  }
  await logEvent('service_request', { phone, detail: String(job.id) });
  try {
    const customerId = await callerCustomer({ phone, name });
    if (customerId) {
      await addTask({ customerId, title: `Call back (service request ${job.job_number || ''}): ${appliance} - ${issue}`.slice(0, 280), note: `Phone: ${fmt(phone)}\nTaken by the phone receptionist.`, dueOn: followUpDue(now), createdBy: BY });
      await logActivity({ customerId, kind: 'call', byName: 'Phone receptionist', body: `Service request ${job.job_number || ''}: ${appliance} - ${issue}` });
    }
  } catch (e) { console.error('service request task failed', e.message); }
  await postToTeam({
    kind: 'delivery', handoff: true, title: `Service request ${job.job_number || ''}: ${appliance}`,
    lines: [`Needs a date. ${tech ? `In ${tech.name}'s feed.` : 'No technician found to assign it to.'}`, `Caller: ${name}, ${fmt(phone)}${v.ok ? ' (verified)' : ' (NOT verified)'}`, `Issue: ${issue}`]
  });
  return { ok: true, job: job.job_number, say: `I've put in your service request. ${PROMISE}`, then: 'Do not offer or agree to any day or time.' };
}

// ---------------------------------------------------------------- a texted photo

/** A photo texted by somebody we spoke with. Returns the reply text, or null when it is not ours. */
export async function callerPhoto(from, media = [], { fetchMedia, store = put } = {}) {
  const key = phoneKey(from);
  if (!hasDb() || !key || !media.length) return null;
  const digits = key.replace(/\D/g, '').slice(-10);
  const [job] = await rowsOf(
    `SELECT id, job_number FROM jobs WHERE type='service_call' AND status NOT IN ('done','failed','cancelled')
        AND right(regexp_replace(coalesce(phone,''), '\\D', '', 'g'), 10) = $1 AND created_at > now() - interval '30 days' ORDER BY id DESC LIMIT 1`, [digits]);
  const asked = await countRecent('photo_text', key, 72);
  if (!job && !asked) return null;
  if (await countRecent('photo_in', key) >= 12) return null;
  const get = fetchMedia || (await import('./manager-grow-gaps')).fetchTwilioMedia;
  const attachments = [];
  for (const [i, m] of media.slice(0, 4).entries()) {
    try {
      const p = await get(m.url);
      const ext = p.mediaType.split('/')[1].replace('jpeg', 'jpg');
      const bytes = Buffer.from(p.base64, 'base64');
      const name = `photo-${Date.now()}-${i + 1}.${ext}`;
      attachments.push({ filename: name, content: p.base64 });
      if (job) {
        const blob = await store(`receptionist/${digits}-${name}`, bytes, { access: 'private', contentType: p.mediaType, addRandomSuffix: true });
        await addJobPhoto(job.id, blob.url, blob.pathname);
      }
      await logEvent('photo_in', { phone: key, detail: job ? String(job.id) : '' });
    } catch (e) { console.error('caller photo failed', e.message); }
  }
  if (!attachments.length) return null;
  const label = `${fmt(key)}${job ? ` (${job.job_number})` : ''}`;
  await sendEmail({ to: CUSTOMER_SERVICE_EMAIL, subject: `Photo from caller ${label}`, html: `<p>${esc(label)} texted ${attachments.length} photo(s) after a call.</p>`, attachments }).catch(() => {});
  await postToTeam({ kind: 'delivery', handoff: false, title: `Photo from a caller ${job?.job_number || ''}`, lines: [`${label}: ${attachments.length} photo(s). ${job ? 'On the service request.' : `Emailed to ${CUSTOMER_SERVICE_EMAIL}.`}`] });
  return "Bargain Bay: thanks, we got your photo. It's with our team.";
}

// ---------------------------------------------------------------- the 24-hour promise

const hourOf = (now) => Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(now));

// Open receptionist call-backs nobody has reached, by age in hours.
const waiting = (now, from, to) => rowsOf(
  `SELECT t.id, t.title, c.name, c.phone FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
    WHERE t.created_by = '${BY}' AND t.done_at IS NULL
      AND (t.title ILIKE '%call back%' OR t.title LIKE '%Case (%')
      AND t.created_at <= $1::timestamptz - ($2 || ' hours')::interval
      AND t.created_at > $1::timestamptz - ($3 || ' hours')::interval
      AND NOT EXISTS (SELECT 1 FROM customer_activity a WHERE a.customer_id = t.customer_id
            AND a.by_email = 'ringcentral' AND a.body LIKE 'Called%' AND a.at > t.created_at)
    ORDER BY t.created_at LIMIT 12`, [now.toISOString(), String(from), String(to)]);

export async function keepPromise({ now = new Date(), sms = sendSms } = {}) {
  if (!hasDb() || hourOf(now) < 10 || hourOf(now) >= 20) return { due: 0, missed: 0 };
  const tell = async (kind, rows, numbers, head) => {
    const fresh = [];
    for (const r of rows) if (await claim(kind, r.id)) fresh.push(r);
    if (!fresh.length) return 0;
    const list = fresh.map((r) => `${r.name || 'Caller'} ${fmt(r.phone)}`).join(', ');
    for (const to of numbers) await sms({ to, body: clean(`${head} ${list}`, 420) }).catch(() => {});
    await postToTeam({ kind: 'sales', handoff: true, title: head, lines: fresh.map((r) => `${r.name || 'Caller'} - ${fmt(r.phone)} - ${clean(r.title, 120)}`) });
    return fresh.length;
  };
  const due = await tell('due24', await waiting(now, 20, 24), staffNumbers('sales'), 'Bargain Bay: promised a call within 24h, due in under 4h:');
  const missed = await tell('over24', await waiting(now, 24, 72), await ownerNumbers(), 'Bargain Bay: 24h call-back MISSED:');
  return { due, missed };
}

export async function cronTick({ now = new Date() } = {}) {
  await keepPromise({ now });
}

export const ACTIONS = {
  ask_team: { use: 'A yes-or-no or short question only the boss can answer, while the caller is on the line (can we hold it, will you take this price, can it go today). Pass question.', params: ['question', 'name', 'caller_phone'], handler: askTeam },
  team_answer: { use: 'Check whether the boss has answered your ask_team question.', params: ['caller_phone'], handler: teamAnswer },
  troubleshoot: { use: 'Safe checks for something not working, before booking anyone. Pass item (the appliance) and issue.', params: ['item', 'issue'], handler: troubleshoot },
  service_request: { use: 'Put a service visit request in the technician\'s feed. No day or time. Pass name, item, issue, address, order_number, message (what was already tried).', params: ['name', 'phone', 'caller_phone', 'item', 'issue', 'address', 'city', 'postal', 'order_number', 'message'], handler: serviceRequest }
};

export const _test = { askTeam, teamAnswer, serviceRequest, troubleshoot };
