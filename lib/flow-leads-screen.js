// What the call screen shows and what its taps do (lib/flow-leads holds the queue and the clock).
import { query } from './db';
import { phoneKey, formatPhone, money, returnTermsFor, DELIVERY_FEE, PICKUP_ADDRESS, BUSINESS_HOURS, ETRANSFER_EMAIL, productPath } from './constants';
import { SITE_URL } from './site';
import {
  SWITCHES, nowDate, getConfig, saveConfig, repStates, repStats, runClock, change, event, noAnswer, textClient, claim,
  norm, firstName, clockText, CONFIG_KEY, MAX_WAITING
} from './flow-leads';
import { getSetting, setSetting } from './settings';
import { isOn } from './flow-switches';

const sw = (k) => SWITCHES.find((s) => s.key === `flow_leads_${k}`);
const fail = (error) => ({ ok: false, error });
const iso = (d) => new Date(d).toISOString();
const str = (v, n = 300) => String(v ?? '').trim().slice(0, n);
const minutesSince = (from, now) => (from ? Math.max(0, (now - new Date(from)) / 60000) : null);

// ── ready-made answers (232) ────────────────────────────────────────────────

function replies(now = new Date()) {
  const terms = returnTermsFor(now.toISOString()).summary;
  const line = (re) => terms.find((l) => re.test(l)) || '';
  return [
    ['hours', 'Hours', `We are at ${PICKUP_ADDRESS}. ${BUSINESS_HOURS}.`],
    ['stock', 'Is it still available?', `Stock is live on our website: ${SITE_URL}/shop`],
    ['pickup', 'Pickup', `Pickup is free at ${PICKUP_ADDRESS}, by appointment. ${BUSINESS_HOURS}.`],
    ['delivery', 'Delivery price', `Local delivery is ${money(DELIVERY_FEE)}. Farther out we quote it for you.`],
    ['warranty', 'Warranty', line(/warranty on covered/i)],
    ['returns', 'Returns', line(/change-of-mind/i)],
    ['final', 'Final sale', line(/^FINAL SALE/)],
    ['deposit', 'Deposit', line(/^Deposits/)],
    ['payment', 'How to pay', `You can pay by e-transfer to ${ETRANSFER_EMAIL}. We never take card numbers by phone.`],
    ['damage', 'Damage or not working', line(/^Dead on arrival/i)]
  ].filter(([, , text]) => text).map(([key, label, text]) => ({ key, label, text }));
}

// ── the card (209-212, 250) ──────────────────────────────────────────────────

async function threeUnits(wanted, skus) {
  const { getAvailable } = await import('./inventory');
  const { consultStock } = await import('./receptionist');
  let units = await getAvailable();
  try { const { decorate } = await import('./pricing'); units = await decorate(units, null); } catch { /* public list price */ }
  let picked = units.filter((u) => skus.includes(String(u.id).toUpperCase()));
  if (picked.length < 3 && wanted) {
    const more = consultStock(units, { query: wanted, maxPrice: 1e6 }).units || [];
    picked = [...picked, ...more.filter((u) => !picked.some((p) => p.id === u.id))];
  }
  return picked.slice(0, 3).map((u) => ({
    sku: u.id, title: [u.make, u.model, u.category].filter(Boolean).join(' ') || u.title,
    price: Number(u.clientPrice ?? u.price) || null, link: `${SITE_URL}${productPath(u)}`
  }));
}

/** Everything known about one phone number. Leads stay private to their owner. */
export async function historyFor(phone, actor) {
  const key = phoneKey(phone);
  if (!key) return { leads: [], notes: [], tasks: [], orders: [] };
  const soft = (sql, p) => query(sql, p).then((r) => r.rows).catch(() => []);
  const leads = await soft(
    `SELECT id, contact_name, company, stage, lower(owner_email) AS owner, (created_at AT TIME ZONE 'America/Toronto')::date::text AS day
       FROM leads WHERE phone_key = $1 ORDER BY id DESC LIMIT 5`, [key]);
  const mine = leads.filter((l) => actor.admin || l.owner === norm(actor.email));
  const notes = [
    ...(mine.length ? await soft(
      `SELECT kind, COALESCE(notes, outcome, '') AS text, by_name AS by, occurred_at AS at FROM lead_activities
        WHERE lead_id = ANY($1::int[]) ORDER BY id DESC LIMIT 8`, [mine.map((l) => l.id)]) : []),
    ...(await soft(
      `SELECT a.kind, a.body AS text, a.by_name AS by, a.at FROM customer_activity a JOIN customers c ON c.id = a.customer_id
        WHERE c.phone_key = $1 ORDER BY a.id DESC LIMIT 8`, [key]))
  ].sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 8);
  const tasks = await soft(
    `SELECT t.title FROM customer_tasks t JOIN customers c ON c.id = t.customer_id WHERE c.phone_key = $1 AND t.done_at IS NULL ORDER BY t.id DESC LIMIT 5`, [key]);
  const orders = await soft(
    `SELECT order_number, status, total::float AS total, (created_at AT TIME ZONE 'America/Toronto')::date::text AS day
       FROM orders WHERE right(regexp_replace(COALESCE(phone,''), '\\D', '', 'g'), 10) = $1 ORDER BY id DESC LIMIT 5`, [key.replace(/\D/g, '').slice(-10)]);
  return { leads: mine, othersLeads: leads.length - mine.length, notes, tasks: tasks.map((t) => t.title), orders };
}

async function card(item, actor, now, cfg) {
  if (!item) return null;
  let lead = null; let task = null;
  if (item.kind === 'lead') lead = (await query('SELECT * FROM leads WHERE id = $1', [item.ref])).rows[0];
  else task = (await query('SELECT title, note FROM customer_tasks WHERE id = $1', [item.ref])).rows[0];
  const text = `${task?.title || ''} ${task?.note || ''}`;
  const wanted = str(lead?.wanted || (lead?.wanted_category || '').replace(/_/g, ' ') || task?.title?.split(': ').slice(1).join(': ') || '', 120);
  const skus = (text.match(/[A-Z]{2,}[A-Z0-9-]*-\d+/g) || []).map((s) => s.toUpperCase());
  const name = firstName(item.name);
  const me = firstName(actor.name || actor.email);
  const openers = [
    `Hi ${name === 'there' ? '' : `${name}, `}it's ${me} from Bargain Bay, ${item.attempts ? 'trying you again' : item.kind === 'task' ? 'calling you back' : 'you just got in touch with us'}.`,
    wanted ? `You were asking about ${wanted}, is that still what you need?` : 'What appliance are you looking for, and how soon do you need it?'
  ];
  const [history, asks, sent, units] = await Promise.all([
    historyFor(item.phone_key, actor),
    query('SELECT id, kind, question, answer, done_at FROM flow_lead_asks WHERE item_id = $1 ORDER BY id DESC LIMIT 6', [item.id]).then((r) => r.rows),
    query(`SELECT kind, at FROM flow_lead_texts WHERE item_id = $1 AND status = 'sent' ORDER BY at`, [item.id]).then((r) => r.rows),
    threeUnits(wanted, skus).catch(() => [])
  ]);
  const age = minutesSince(item.lead_created_at, now);
  return {
    id: item.id, name: item.name || 'No name', phone: item.phone_key, phoneText: formatPhone(item.phone_key), source: item.source,
    wanted, note: str(task?.note || lead?.next_step, 500), state: item.state, attempts: item.attempts, hot: item.hot,
    red: age >= 60, ageMinutes: Math.round(age),
    minutesLeft: item.state === 'waiting' && item.clock_at && item.misses < 2 ? Math.max(0, Math.round(cfg.minutes - minutesSince(item.clock_at, now))) : null,
    promised: [
      item.promised_by && `We told them someone calls by ${clockText(item.promised_by)}.`,
      ...sent.map((s) => `Text sent: ${s.kind.split(':')[0].replace(/_/g, ' ')}.`),
      ...asks.map((a) => `${a.kind === 'photos' ? 'Photos promised' : `Asked: ${a.question}`} - ${a.done_at ? a.answer || 'done' : 'STILL OPEN'}`),
      ...history.tasks.slice(0, 3)
    ].filter(Boolean),
    openers, units, history, asks: asks.map((a) => ({ id: a.id, kind: a.kind, question: a.question, open: !a.done_at }))
  };
}

// ── the screen ──────────────────────────────────────────────────────────────

async function screen(body, actor) {
  const now = nowDate();
  await runClock({ now }).catch((e) => console.error('flow-leads clock failed', e?.message || e));
  const cfg = await getConfig();
  const me = norm(actor.email);
  // One card: the call in progress, else the live lead, else the dearest.
  const { rows: mine } = await query(
    `SELECT * FROM flow_lead_items WHERE closed_at IS NULL AND lower(assigned_to) = $1 AND state IN ('waiting','calling')
      ORDER BY (state = 'calling') DESC, hot DESC,
               (attempts = 0 AND (lead_created_at AT TIME ZONE 'America/Toronto')::date = ($2::timestamptz AT TIME ZONE 'America/Toronto')::date) DESC,
               value DESC NULLS LAST, lead_created_at, id`, [me, iso(now)]);
  const states = await repStates({ ...cfg, reps: [...new Set([...cfg.reps, me])] }, now);
  const stats = await repStats({ now });
  const out = {
    ok: true, me: states.find((s) => s.email === me), waiting: mine.length, minutes: cfg.minutes,
    card: await card(mine[0], actor, now, cfg),
    myAverage: stats.find((s) => s.rep === me)?.avgMinutes ?? null,
    league: stats, holder: cfg.holder, replies: replies(now),
    openAsks: (await query(
      `SELECT a.id, a.kind, a.question, a.asked_by, i.name FROM flow_lead_asks a JOIN flow_lead_items i ON i.id = a.item_id
        WHERE a.done_at IS NULL ORDER BY a.id LIMIT 30`)).rows,
    switches: { units: await isOn(sw('units')), replies: await isOn(sw('replies')), clock: await isOn(sw('clock')) }
  };
  if (actor.admin) {
    const { rows } = await query(
      `SELECT id, name, lower(assigned_to) AS rep, state, attempts, misses, hot,
              floor(extract(epoch FROM ($1::timestamptz - lead_created_at)) / 60)::int AS age, retry_at
         FROM flow_lead_items WHERE closed_at IS NULL ORDER BY lead_created_at LIMIT 200`, [iso(now)]);
    out.admin = { config: cfg, reps: states.filter((s) => cfg.reps.includes(s.email)), queue: rows };
  }
  return out;
}

async function mineOrAdmin(body, actor) {
  const item = (await query('SELECT * FROM flow_lead_items WHERE id = $1 AND closed_at IS NULL', [Number(body.id) || 0])).rows[0];
  if (!item) return { error: 'That lead is no longer in the queue.' };
  if (!actor.admin && norm(item.assigned_to) !== norm(actor.email)) return { error: 'That lead is with somebody else now.' };
  return { item };
}

/** The tap. The callback clock stops here, and this is the time that is measured. */
async function tap(item, actor, now) {
  if (item.state === 'calling') return { ok: true };
  const me = norm(actor.email);
  const busy = (await query(`SELECT name FROM flow_lead_items WHERE closed_at IS NULL AND state = 'calling' AND lower(assigned_to) = $1 AND id <> $2`, [me, item.id])).rows[0];
  if (busy) return fail(`Say how the call with ${busy.name || 'the last person'} went first.`);
  const took = minutesSince(item.clock_at || item.lead_created_at, now);
  if (!(await change(item, { state: 'calling', tapped_at: iso(now), assigned_to: item.assigned_to || me }))) return fail('That lead just moved. Refresh.');
  await event(item.id, me, 'tapped', { minutes: took, now });
  return { ok: true };
}

async function ringMe(body, actor) {
  const { item, error } = await mineOrAdmin(body, actor);
  if (error) return fail(error);
  const { ringCentralKeys, ringOut } = await import('./ringcentral');
  const { ringCentralNumber } = await import('./delivery-calls');
  const { outbound } = await import('./environment');
  const from = ringCentralKeys() ? await ringCentralNumber() : '';
  if (!from) return fail('Calling from the business number is not set up. Use the phone button.');
  const { staffByEmail } = await import('./staff-texts');
  const rep = await staffByEmail(actor.email);
  if (!rep?.phoneKey) return fail('The office has no mobile number for you.');
  const gate = outbound('voice');
  if (!gate.allowed) return fail(gate.reason);
  const t = await tap(item, actor, nowDate());
  if (!t.ok) return t;
  try { await ringOut({ from: rep.phoneKey, to: phoneKey(item.phone_key), callerId: from }); }
  catch (e) { console.error('flow-leads ring failed', e.message); return fail('The call could not be started. Use the phone button.'); }
  return { ok: true, message: 'Your phone is ringing. Press 1 to be connected.' };
}

const RESULTS = ['reached', 'no_answer', 'booked', 'bought', 'not_interested', 'later'];

async function result(body, actor) {
  const { item, error } = await mineOrAdmin(body, actor);
  if (error) return fail(error);
  const what = str(body.result, 20);
  if (!RESULTS.includes(what)) return fail('Pick a result.');
  const now = nowDate();
  if (item.state !== 'calling') { const t = await tap(item, actor, now); if (!t.ok) return t; }
  const me = norm(actor.email);
  const note = str(body.note, 1000);
  const at = body.callAt ? new Date(body.callAt) : null;
  if (what === 'later' && !(at && at > now && at < new Date(+now + 30 * 86400_000))) return fail('Pick a time to call them.');

  // Write it on the lead itself first, then tell the queue it has been seen.
  let seen = item.seen_activity_id;
  if (item.kind === 'lead') {
    const outcome = { reached: 'conversation', no_answer: 'no_answer', booked: 'meeting_booked', bought: 'conversation', not_interested: 'not_interested', later: 'conversation' }[what];
    const { logLeadActivity } = await import('./leads');
    await logLeadActivity(item.ref, {
      kind: 'call', outcome,
      notes: what === 'bought' ? `Says they are buying. Record the payment. ${note}` : note,
      nextStepAt: at ? at.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' }) : null
    }, { email: actor.email, name: actor.name, admin: true });
    seen = (await query('SELECT COALESCE(max(id), 0)::int AS n FROM lead_activities WHERE lead_id = $1', [item.ref])).rows[0].n;
  }
  if (what === 'no_answer') {
    const r = await noAnswer(item, me, now, { seen });
    return r ? { ok: true, ...r } : fail('That lead just moved. Refresh.');
  }
  if (what === 'later') {
    if (!(await change(item, { state: 'retry', retry_at: iso(at), clock_at: null, promised_by: iso(at), result: 'call booked', seen_activity_id: seen }))) return fail('That lead just moved. Refresh.');
    await event(item.id, me, 'result', { detail: 'reached', now });
    return { ok: true, retryAt: iso(at) };
  }
  if (!(await change(item, { state: 'done', closed_at: iso(now), result: what, result_at: iso(now), seen_activity_id: seen }))) return fail('That lead just moved. Refresh.');
  if (item.kind === 'lead' && what === 'not_interested') {
    const { LOST_REASONS } = await import('./lead-rules');
    const reason = LOST_REASONS.some(([k]) => k === body.lostReason) ? body.lostReason : 'other';
    await query(`UPDATE leads SET stage = 'lost', lost_reason = $2, updated_at = now() WHERE id = $1 AND stage NOT IN ('won','lost')`, [item.ref, reason]);
  }
  if (item.kind === 'task') {
    const { completeTask } = await import('./crm');
    await completeTask(item.ref, { by: actor.email, outcome: what.replace('_', ' '), note: note || null });
  }
  await event(item.id, me, 'result', { detail: what, now });
  return { ok: true };
}

/** Break, lunch, or a customer in front of them: nothing new lands on them, and what waits moves on. */
async function setStatus(body, actor) {
  const status = ['available', 'break', 'lunch', 'with_customer'].includes(body.status) ? body.status : null;
  if (!status) return fail('Pick a status.');
  const now = nowDate();
  await query(
    `INSERT INTO flow_lead_reps (email, status, status_at) VALUES ($1,$2,$3)
     ON CONFLICT (email) DO UPDATE SET status = $2, status_at = $3`, [norm(actor.email), status, iso(now)]);
  await runClock({ now });
  return { ok: true };
}

async function takePhone(body, actor) {
  const cur = (await getSetting(CONFIG_KEY, null)) || {};
  await setSetting(CONFIG_KEY, { ...cur, holder: { email: norm(actor.email), name: str(actor.name, 60), at: iso(nowDate()) } });
  return { ok: true };
}

async function sendUnits(body, actor) {
  const { item, error } = await mineOrAdmin(body, actor);
  if (error) return fail(error);
  const now = nowDate();
  const c = await card(item, actor, now, await getConfig());
  if (!c.units.length) return fail('No matching units to send.');
  const lines = c.units.map((u) => `${u.title}${u.price ? ` ${money(u.price)} + HST` : ''}: ${u.link}`);
  const r = await textClient(item, sw('units'), `units:${iso(now).slice(0, 10)}`, `Bargain Bay: here are the ones we talked about.\n${lines.join('\n')}\nStock moves quickly. Reply STOP to opt out.`, { now });
  return r.ok ? { ok: true, message: 'Sent.' } : fail(r.reason);
}

async function sendReply(body, actor) {
  const { item, error } = await mineOrAdmin(body, actor);
  if (error) return fail(error);
  const now = nowDate();
  const reply = replies(now).find((r) => r.key === body.key);
  if (!reply) return fail('Pick an answer.');
  const r = await textClient(item, sw('replies'), `reply:${reply.key}`, `Bargain Bay: ${reply.text} Reply STOP to opt out.`, { now });
  return r.ok ? { ok: true, message: 'Sent.' } : fail(r.reason);
}

/** "I'll send photos" / a question only the floor can answer. It stays open until somebody does it. */
async function ask(body, actor) {
  const { item, error } = await mineOrAdmin(body, actor);
  if (error) return fail(error);
  const kind = body.kind === 'photos' ? 'photos' : 'question';
  const question = str(body.question, 300);
  if (kind === 'question' && !question) return fail('Type the question.');
  await query('INSERT INTO flow_lead_asks (item_id, kind, question, asked_by) VALUES ($1,$2,$3,$4)', [item.id, kind, question || null, norm(actor.email)]);
  const { postToTeam } = await import('./receptionist');
  await postToTeam({ kind: 'warehouse', handoff: true, title: kind === 'photos' ? `Photos wanted for ${item.name || 'a client'}` : 'Question from a client',
    lines: [question || 'Please photograph the unit(s) they asked about.', `Answer it at ${SITE_URL}/admin/flow-leads`] }).catch(() => {});
  return { ok: true };
}

async function answer(body, actor) {
  const text = str(body.answer, 400);
  const { rows } = await query(
    `UPDATE flow_lead_asks SET done_at = now(), done_by = $2, answer = $3 WHERE id = $1 AND done_at IS NULL AND (kind = 'photos' OR $3 <> '')
     RETURNING id, item_id, kind, question`, [Number(body.askId) || 0, norm(actor.email), text]);
  if (!rows[0]) return fail('Type the answer (or it is already done).');
  const a = rows[0];
  if (a.kind !== 'question') return { ok: true };
  const item = (await query('SELECT * FROM flow_lead_items WHERE id = $1', [a.item_id])).rows[0];
  const r = await textClient(item, sw('answer_relay'), `answer:${a.id}`, `Bargain Bay: you asked "${a.question.slice(0, 120)}". ${text} Reply STOP to opt out.`);
  return { ok: true, message: r.ok ? 'Sent to the client.' : 'Saved. Tell the client yourself.' };
}

/** A client rings back: type their number and see what was said before answering. */
async function lookup(body, actor) {
  if (!phoneKey(body.phone)) return fail('Type the phone number.');
  return { ok: true, phoneText: formatPhone(body.phone), history: await historyFor(body.phone, actor) };
}

/** Untouched leads a rep must call, or explain, before clocking out (235). Empty once a reason is given today. */
export async function clockoutBlockers(email) {
  const now = iso(nowDate());
  try {
    const { rows } = await query(
      `SELECT name FROM flow_lead_items i WHERE closed_at IS NULL AND state IN ('waiting','calling') AND lower(assigned_to) = $1
          AND NOT EXISTS (SELECT 1 FROM flow_lead_events e WHERE e.type = 'clockout_reason' AND e.rep = $1
                 AND (e.at AT TIME ZONE 'America/Toronto')::date = ($2::timestamptz AT TIME ZONE 'America/Toronto')::date)`, [norm(email), now]);
    return rows.map((r) => r.name || 'No name');
  } catch { return []; }   // never trap somebody at work because of this
}

async function clockOutReason(body, actor) {
  const reason = str(body.reason, 300);
  if (reason.length < 5) return fail('Say why they are not called.');
  const names = await clockoutBlockers(actor.email);
  await event(null, norm(actor.email), 'clockout_reason', { detail: `${names.length} left: ${reason}` });
  return { ok: true };
}

async function config(body) {
  return { ok: true, config: await saveConfig({ reps: body.reps, minutes: body.minutes, backups: body.backups }) };
}

const staff = (handler) => ({ who: 'staff', handler: async (body, actor) => {
  if (!actor?.email) return fail('Sign in first.');
  return handler(body || {}, actor);
} });

export const ACTIONS = {
  leadsScreen: staff(screen),
  leadsCall: staff(async (body, actor) => {
    const { item, error } = await mineOrAdmin(body, actor);
    return error ? fail(error) : tap(item, actor, nowDate());
  }),
  leadsRing: staff(ringMe),
  leadsResult: staff(result),
  leadsStatus: staff(setStatus),
  leadsTakePhone: staff(takePhone),
  leadsSendUnits: staff(sendUnits),
  leadsSendReply: staff(sendReply),
  leadsAsk: staff(ask),
  leadsAnswer: staff(answer),
  leadsLookup: staff(lookup),
  leadsClockOutReason: staff(clockOutReason),
  leadsConfig: { who: 'admin', handler: async (body, actor) => (actor?.admin ? config(body || {}) : fail('Admins only.')) }
};
