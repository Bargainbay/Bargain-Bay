// The phone receptionist's brain: what happens to a call AFTER the voice agent
// has understood it. The voice platform (ElevenLabs) only listens and speaks;
// every consequence — a task on the sales team's list, a text to their phones,
// an email to the delivery desk — is decided HERE, so a model slip or a prompt
// injection from a caller cannot invent one, skip one or send one somewhere new.
//
// THREE KINDS OF CALL, THREE DIFFERENT ENDINGS (owner, 2026-12-11):
//   sales            -> an unowned follow-up in the CRM (shows on every rep's My
//                       Day), a text with the number and details to the sales
//                       team, and an email to sales@.
//   customer service -> the caller is told to email customerservice@; the call
//                       is logged and customerservice@ gets a heads-up so the
//                       email, when it arrives, has context. We do NOT take
//                       complaints, refunds or warranty details over the phone.
//   delivery         -> a call-back task + text + email to the dispatch desk,
//                       and the caller is told somebody will contact them.
//
// Rules that must hold:
//  - Recipients come from CONFIG (env / constants), never from the caller or the
//    model. A caller saying "text my friend the details" does nothing.
//  - Everything a caller or the model supplies is clamped, stripped of control
//    characters and HTML-escaped before it reaches an email or a text.
//  - The caller is never given order details: nobody has proved who they are.
//  - A repeat of the same call (the platform retries, or the caller rings back
//    within minutes) does not create a second task or a second text.
//  - Texts to staff only go out in a sensible window; the task and email are
//    always created, so nothing is lost at 2am — it is just not buzzing a phone.
//  - Every step soft-fails independently. A Twilio hiccup must not lose the lead.
import { hasDb, query } from './db';
import { upsertCustomer } from './customers';
import { addTask, logActivity } from './crm';
import { sendSms } from './sms';
import { cardPaymentsOn } from './clover';
import { crossCheck, refusal } from './outbound-guard';
import { sendEmail, esc, notifyOwner } from './email';
import { getReceptionistConfig } from './receptionist-log';
import {
  SALES_EMAIL, CUSTOMER_SERVICE_EMAIL, dispatchDesk, phoneKey, formatPhone
} from './constants';
import { specFor } from './model-specs';

export const CALL_KINDS = ['sales', 'delivery', 'customer_service', 'other'];

// Staff phones are CONFIG. Comma-separated E.164 numbers, e.g. "+14165550101,+16475550102".
export function staffNumbers(kind) {
  const raw = kind === 'delivery' ? process.env.RECEPTIONIST_DELIVERY_SMS : process.env.RECEPTIONIST_SALES_SMS;
  return String(raw || '').split(',').map((s) => phoneKey(s.trim())).filter(Boolean);
}

// ---------------------------------------------------------------- hygiene

/** Plain text only, bounded. Callers' words end up in SMS bodies and emails. */
export function clean(s, max = 300) {
  return String(s ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export function cleanEmail(s) {
  const e = clean(s, 200).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}

/** Spoken phone numbers arrive as "four one six, five five five…" or digits. */
// A number somebody can actually ring: 10 to 15 digits. phoneKey (shared by the whole app) accepts
// anything, so "1611" from "BB-1611" became "+1611" and a callback post carried a number nobody
// could dial. Too short returns '' so the caller's real caller-ID is used instead, or it is asked for.
export function cleanPhone(s) {
  const raw = clean(s, 40);
  const key = phoneKey(raw);
  const digits = String(key || '').replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return '';
  // Ten digits, or eleven starting with 1. Anything longer is only real when it
  // arrived with its "+" (caller ID); otherwise it was misheard (41655500199).
  return raw.startsWith('+') || digits.length === 10 || (digits.length === 11 && digits[0] === '1') ? key : '';
}

// ---------------------------------------------------------------- the clock

function torontoParts(now = new Date()) {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto', hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(now);
  const g = (t) => Number(p.find((x) => x.type === t)?.value || 0) % 24;
  return g('hour') * 60 + g('minute');
}

/** Staff phones are only buzzed 08:00-22:00 Toronto. The task and email are always made. */
export function smsWindowOpen(now = new Date()) {
  const m = torontoParts(now);
  return m >= 8 * 60 && m < 22 * 60;
}

/** Due today while the team is still working; tomorrow once the day is over. */
export function followUpDue(now = new Date()) {
  const today = now.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
  if (torontoParts(now) < 20 * 60) return today;
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- stock search

// What a caller says vs what the tracker says. Matched at the START of a word,
// so "washer" never finds dishwashers.
const SYNONYMS = {
  stove: ['range', 'stove', 'cooktop'], oven: ['range', 'oven', 'wall'],
  fridge: ['refrigerator', 'fridge'], freezer: ['freezer'],
  washer: ['washer', 'washing'], dryer: ['dryer'],
  dishwasher: ['dishwasher'], microwave: ['microwave'], hood: ['hood', 'vent'],
  tv: ['tv', 'television'], television: ['tv', 'television'], vacuum: ['vacuum'], massage: ['massage']
};

export function wordsOf(q) {
  return clean(q, 120).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
}

// Things filed under an appliance's category that are not the appliance: a caller asking for a
// fridge was offered "Refrigerator Accessories", and a washer search came back with hair brushes.
const EXTRAS = /accessor|\bbrush|\bhair\b|pedestal|\bfilter\b|trim kit|stacking kit/i;
const WIDTHS = new Set(['24', '27', '30', '33', '36']);

/** What the model's spec sheet adds to a title: layout, finish, fuel. */
function specText(unit) {
  const s = specFor(unit);
  return s ? [s.configuration, s.finish, s.fuel].filter(Boolean).join(' ') : '';
}

/** Drop what the caller plainly did not ask for. */
function wantedOnly(units, q, cat) {
  const asked = `${q} ${cat}`;
  let pool = units;
  if (!EXTRAS.test(asked)) pool = pool.filter((u) => !EXTRAS.test(`${u.title || ''} ${u.category || ''}`));
  if (/range|stove|cooktop|oven/.test(asked) && !/hood|vent|microwave/.test(asked)) pool = pool.filter((u) => !/hood|microwave/i.test(u.category || ''));
  if (/\bhood\b/.test(asked)) pool = pool.filter((u) => /hood/i.test(u.category || '') || !/range|cooktop/i.test(u.category || ''));
  if (/wash/.test(asked) && !/dishwash/.test(asked)) pool = pool.filter((u) => !/dishwash/i.test(u.category || ''));
  return pool;
}

function inCategory(unit, cat) {
  const c = String(unit.category || '').toLowerCase();
  if (cat === 'range' || cat === 'stove') return /range|stove|cooktop|oven/.test(c);
  if (cat === 'cooktop') return /cooktop|range/.test(c);
  return c.includes(cat);
}

/** Does this unit answer what the caller asked for? Every spoken word must hit a word-start. */
export function unitMatches(unit, q) {
  const words = wordsOf(q);
  if (!words.length) return true;
  const tokens = `${unit.make || ''} ${unit.model || ''} ${unit.title || ''} ${unit.category || ''} ${specText(unit)}`
    .toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const startsWith = (w) => tokens.some((t) => t.startsWith(w));
  return words.every((w) => {
    if (['a', 'an', 'the', 'for', 'and', 'any', 'new', 'used'].includes(w)) return true;
    const alts = SYNONYMS[w] || [w];
    return alts.some(startsWith) || (w.endsWith('s') && startsWith(w.slice(0, -1)));
  });
}


// ---------------------------------------------------------------- consulting
// A salesperson asks before they show. This is enforced here, not only in the
// prompt: an appliance type with no style, size, brand or budget gets questions
// back instead of stock, and a result never carries a total to read out.
const FILLER = new Set(['inch', 'inches', 'in', 'wide', 'width', 'door', 'doors', 'finish', 'colour', 'color', 'unit', 'units', 'some', 'with']);
const TYPE_WORDS = new Set(Object.entries(SYNONYMS).flatMap(([k, v]) => [k, `${k}s`, ...v, ...v.map((w) => `${w}s`)])
  .concat(['appliance', 'appliances', 'oven', 'ovens', 'wall', 'and', 'the', 'any', 'for', 'new', 'used']));
const STYLES = ['frenchdoor', 'sidebyside', 'topfreezer', 'bottomfreezer', 'frontload', 'topload', 'overtherange', 'slidein'];

const squash = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

export const CONSULT_QUESTIONS = {
  fridge: 'replacing or new, the style (top freezer, bottom freezer, french door or side by side), how wide the space is, and their budget',
  range: 'gas or electric, the width, and their budget',
  laundry: 'washer, dryer or both, front or top load, gas or electric dryer, the space, and their budget',
  tv: 'the screen size they want and their budget',
  other: 'what it is for, the size of the space, the finish they like, and their budget'
};

function consultKind(q) {
  if (/fridge|refrigerat|freezer/.test(q)) return 'fridge';
  if (/range|stove|cooktop|oven/.test(q) && !/hood|microwave/.test(q)) return 'range';
  if (/wash|dryer|laundry/.test(q) && !/dishwash/.test(q)) return 'laundry';
  if (/\btvs?\b|television/.test(q)) return 'tv';
  return 'other';
}

export function consultStock(units, { query = '', category = '', maxPrice = 0 } = {}) {
  const q = clean(query, 120).toLowerCase();
  const cat = clean(category, 60).toLowerCase();
  const styles = STYLES.filter((st) => squash(q).includes(st));
  let rest = q;
  for (const re of [/french[- ]?door/g, /side[- ]by[- ]side/g, /top[- ]?freezer/g, /bottom[- ]?freezer/g, /front[- ]?load(er)?/g, /top[- ]?load(er)?/g, /over[- ]the[- ]range/g, /slide[- ]?in/g]) rest = rest.replace(re, ' ');
  const words = wordsOf(rest);
  const typeWords = wordsOf(q).filter((w) => TYPE_WORDS.has(w));
  const prefs = words.filter((w) => !TYPE_WORDS.has(w) && !FILLER.has(w));

  if (!maxPrice && !prefs.length && !styles.length) {
    return {
      units: [],
      ask_first: `Do not offer any units yet. Find out, ONE question at a time, reacting to each answer: ${CONSULT_QUESTIONS[consultKind(`${q} ${cat}`)]}. Then search again with those in the query and max_price.`
    };
  }

  // Type and budget are firm. Style, size and finish rank what is left.
  let pool = wantedOnly(units, q, cat);
  if (cat) pool = pool.filter((u) => inCategory(u, cat));
  const firm = typeWords.filter((w) => !['and', 'the', 'any', 'for', 'new', 'used', 'appliance', 'appliances'].includes(w));
  if (firm.length) pool = pool.filter((u) => firm.some((w) => unitMatches(u, w)));
  let overBudget = false;
  if (maxPrice) {
    const inside = pool.filter((u) => Number(u.clientPrice ?? u.price) <= maxPrice);
    // Nothing inside the budget: offer the closest ones just above it, and say so.
    if (!inside.length && pool.length) {
      overBudget = true;
      pool = [...pool].sort((a, b) => (a.clientPrice ?? a.price) - (b.clientPrice ?? b.price)).slice(0, 2);
    } else pool = inside;
  }

  const wanted = [...styles, ...prefs];
  const has = (u, w) => {
    if (STYLES.includes(w)) return squash(`${u.title} ${u.category} ${specText(u)}`).includes(w);
    // A width is confirmed by the spec sheet, within an inch (a "30 inch" range measures 29.9).
    const wide = WIDTHS.has(w) && Number(specFor(u)?.width_in);
    return wide ? Math.abs(wide - Number(w)) <= 1.2 : unitMatches(u, w);
  };
  const scored = pool.map((u) => ({ u, n: wanted.filter((w) => has(u, w)).length }));
  const best = scored.reduce((m, x) => Math.max(m, x.n), 0);
  const hits = scored.filter((x) => x.n === best).map((x) => x.u);
  const top = hits.sort((a, b) => (a.clientPrice ?? a.price) - (b.clientPrice ?? b.price)).slice(0, 3);
  const missing = wanted.filter((w) => !top.every((u) => has(u, w)));
  return { units: top, missing, overBudget };
}

// ---------------------------------------------------------------- what things go for
// A rep with experience knows what a thing usually sells for, in stock or not. Taken from our own
// sales, sale prices only, never cost. The cheapest and dearest tenth are left off so one odd
// sale does not stretch the range.
const GUIDE_MIN_SALES = 3;

export function roughRange(prices) {
  const p = prices.map(Number).filter((n) => n >= 40).sort((a, b) => a - b);
  if (p.length < GUIDE_MIN_SALES) return null;
  const at = (q) => p[Math.round((p.length - 1) * q)];
  const step = at(0.9) < 300 ? 10 : 50;
  return { low: Math.floor(at(0.1) / step) * step, high: Math.ceil(at(0.9) / step) * step };
}

export async function priceGuide({ query: words = '', category = '' } = {}) {
  if (!hasDb()) return null;
  const q = clean(words, 120).toLowerCase();
  const cat = clean(category, 60).toLowerCase();
  const types = wordsOf(q).filter((w) => SYNONYMS[w] || SYNONYMS[w.replace(/s$/, '')]);
  if (!cat && !types.length) return null;          // no appliance named: a range would mean nothing
  const { rows } = await query(
    `SELECT oi.price::float8 AS price, p.make, p.model, p.category, COALESCE(p.title, oi.title) AS title
       FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN products p ON p.sku = oi.sku
      WHERE COALESCE(oi.kind, 'unit') = 'unit' AND o.status IN ('confirmed','ready','out_for_delivery','delivered')
        AND o.created_at > now() - interval '365 days'`).catch((e) => { console.error('price guide failed', e.message); return { rows: [] }; });
  let pool = wantedOnly(rows, q, cat);
  if (cat) pool = pool.filter((u) => inCategory(u, cat));
  if (types.length) pool = pool.filter((u) => types.some((w) => unitMatches(u, w.replace(/s$/, ''))));
  const all = roughRange(pool.map((u) => u.price));
  if (!all) return null;
  // Narrow to the brand, style or width they named, when we have sold enough of those to say.
  const makes = new Set(pool.flatMap((u) => wordsOf(u.make)));
  const named = wordsOf(q).filter((w) => makes.has(w) || WIDTHS.has(w) || /^(gas|electric|induction)$/.test(w));
  const styles = STYLES.filter((st) => squash(q).includes(st));
  let close = pool;
  for (const w of named) close = close.filter((u) => (WIDTHS.has(w) ? Math.abs((Number(specFor(u)?.width_in) || 0) - Number(w)) <= 1.2 : unitMatches(u, w)));
  for (const st of styles) close = close.filter((u) => squash(`${u.title} ${specText(u)}`).includes(st));
  const narrow = (named.length || styles.length) ? roughRange(close.map((u) => u.price)) : null;
  const r = narrow || all;
  return {
    low: r.low, high: r.high, narrowed: !!narrow,
    say: `From what we've sold, ${narrow ? 'ones like that' : 'those'} usually go for roughly $${r.low} to $${r.high} before tax, depending on brand, size and condition.`
  };
}


// ---------------------------------------------------------------- team chat
// Every call leaves a note where the team already looks (the Team board), so a rep
// who wants to reach out has the whole story without asking anyone. A call that
// needs a PERSON is a titled post ("Got it" ticks, pinnable); a call the AI
// finished by itself is a chat line. Soft-fails: the CRM task, texts and email
// are the record, the chat is the convenience.
const AI_MEMBER = {
  key: 'ai:receptionist', name: 'AI Receptionist',
  rights: { general: { post: true }, sales: { post: true }, warehouse: { post: true }, delivery: { post: true } }
};
const CHANNEL_FOR = { sales: 'sales', other: 'sales', customer_service: 'sales', case: 'sales', delivery: 'delivery', warehouse: 'warehouse' };

function fmtPhone(p) { try { return p ? formatPhone(p) : ''; } catch { return p || ''; } }

export async function postToTeam({ kind = 'sales', handoff = false, title, lines = [] } = {}) {
  if (!hasDb()) return { ok: false };
  try {
    const { sendMessage } = await import('./team-board');
    const body = lines.filter(Boolean).map((l) => clean(l, 500)).filter(Boolean).join('\n');
    const r = await sendMessage(AI_MEMBER, {
      channel: CHANNEL_FOR[kind] || 'sales', kind: handoff ? 'post' : 'chat',
      title: clean(title, 110), body
    });
    return { ok: !!r.ok };
  } catch (e) { console.error('receptionist: team chat failed', e.message); return { ok: false }; }
}

// A caller who rings again within minutes is one story, not two board messages.
const SAME_CALLER_MINUTES = 30;
// Owner (2026-12-30): a rep has people on the floor and on other lines. For four hours a
// repeat caller is reassured and nobody is buzzed again; only after that are they chasing.
export const REPEAT_QUIET_HOURS = 4;
export const BUSY_SAY = 'Your message has been passed on. The team is busy with other calls and customers right now, and will get back to you.';

/** Has the AI already put this number on the board just now? `needsRep` = only a message that asks for a person. */
async function onBoardAlready(phone, { needsRep = false } = {}) {
  const shown = fmtPhone(phone);
  if (!shown || !hasDb()) return false;
  const { rows } = await query(
    `SELECT 1 FROM team_messages
      WHERE author_key = $1 AND deleted_at IS NULL AND position($2 in body) > 0
        AND created_at > now() - make_interval(mins => $3)
        ${needsRep ? `AND (kind = 'post' OR body LIKE '%NEEDS A LIVE REP%' OR body LIKE '%CALLED AGAIN%')` : ''}
      LIMIT 1`,
    [AI_MEMBER.key, shown, SAME_CALLER_MINUTES]
  ).catch(() => ({ rows: [] }));
  return rows.length > 0;
}

const firstWord = (n) => String(n || '').trim().split(/\s+/)[0].toLowerCase();
const noName = (n) => !firstWord(n) || ['caller', 'unknown', 'customer'].includes(firstWord(n));

/**
 * The record already on file for this number. Only when the name fits: two
 * people in one house share a phone, and they stay two customers. A record with
 * an email wins over a phone-only one.
 */
export async function customerOnPhone(phone, name) {
  const key = cleanPhone(phone);
  if (!key || !hasDb()) return null;
  const { rows } = await query(
    `SELECT id, name, email FROM customers WHERE phone_key = $1 ORDER BY (email IS NULL), updated_at DESC, id DESC LIMIT 10`, [key]
  ).catch(() => ({ rows: [] }));
  const fits = rows.filter((r) => noName(name) || noName(r.name) || firstWord(r.name) === firstWord(name));
  if (!fits.length) return null;
  // Nobody named, and the number belongs to more than one person: do not pick one.
  if (noName(name) && new Set(rows.map((r) => firstWord(r.name)).filter(Boolean)).size > 1) return null;
  return fits[0].id;
}

/** upsertCustomer for a phone call: never a second record for somebody already on file. */
export async function callerCustomer({ email, name, phone } = {}) {
  if (!email) {
    const known = await customerOnPhone(phone, name);
    if (known) {
      if (!noName(name)) await query(`UPDATE customers SET name = $2, updated_at = now() WHERE id = $1 AND coalesce(name, '') = ''`, [known, name]).catch(() => {});
      return known;
    }
  }
  return upsertCustomer({ email: email || null, name: name && name !== 'Caller' ? name : null, phone: phone || null });
}

/** Fully handled calls (and extra detail on any call): the AI's own end-of-call note. */
export async function callSummary(input = {}) {
  const outcome = input.outcome === 'needs_human' ? 'needs_human' : 'handled';
  const type = ['sales', 'delivery', 'customer_service', 'other'].includes(input.type) ? input.type : 'other';
  const summary = clean(input.summary, 900);
  if (!summary) return { ok: false, say: '' };
  const phone = cleanPhone(input.phone) || cleanPhone(input.caller_phone);
  const name = clean(input.name, 80) || 'Unknown caller';
  // Already on the board a few minutes ago: keep this one on their record instead.
  // A call that now needs a person still posts when nothing up there asks for one.
  if (await onBoardAlready(phone, { needsRep: outcome === 'needs_human' })) {
    const customerId = await customerOnPhone(phone, clean(input.name, 80));
    if (customerId) {
      const kept = await logActivity({
        customerId, kind: 'call', byName: 'Phone receptionist',
        body: `Call again (${type.replace('_', ' ')}): ${summary}${input.next_step ? ` Next step: ${clean(input.next_step, 300)}` : ''}`
      }).catch(() => null);
      if (kept) return { ok: true, merged: true };
    }
  }
  const r = await postToTeam({
    kind: type, handoff: false,
    title: `Call ${outcome === 'handled' ? 'handled by AI' : '- details'}`,
    lines: [
      `${outcome === 'handled' ? 'HANDLED BY AI' : 'NEEDS A LIVE REP'} - ${type.replace('_', ' ')} call`,
      `Caller: ${name}${phone ? `, ${fmtPhone(phone)}` : ' (no number given)'}`,
      `Summary: ${summary}`,
      input.next_step && `Next step: ${clean(input.next_step, 300)}`,
      outcome === 'handled' ? 'No action needed unless you want to reach out.' : 'A rep should call them back.'
    ]
  });
  return { ok: r.ok };
}

// ---------------------------------------------------------------- a call

/** The call-back already waiting for this person today, whatever its urgency tag. */
async function openPhoneTask(customerId, marker) {
  if (!hasDb() || !customerId) return null;
  const { rows } = await query(
    `SELECT id, title, note, created_at FROM customer_tasks
      WHERE customer_id = $1 AND done_at IS NULL AND title LIKE $2
        AND created_at > now() - interval '24 hours' ORDER BY id DESC LIMIT 1`,
    [customerId, `%${marker}%`]
  ).catch(() => ({ rows: [] }));
  return rows[0] || null;
}

/** Leads take turns between the reps named in the receptionist settings; none named = anyone's. */
async function nextRep() {
  try {
    const { reps } = await getReceptionistConfig();
    if (!reps.length) return null;
    const { rows } = await query(`SELECT count(*)::int AS n FROM customer_tasks WHERE created_by = 'phone receptionist' AND owner_email IS NOT NULL`);
    return reps[rows[0].n % reps.length];
  } catch { return null; }
}

/** An angry or urgent caller: the people who can act are texted at once. */
export async function flagUrgent({ name, phone, detail }, { now = new Date() } = {}) {
  if (!smsWindowOpen(now)) return 0;
  const body = clean(`Bargain Bay URGENT call: ${name || 'Caller'} ${fmtPhone(phone)} - ${detail || 'see team chat'}. Call them now.`, 420);
  const sent = await Promise.all(approvalNumbers().map((to) => sendSms({ to, body }).catch(() => ({ ok: false }))));
  return sent.filter((x) => x && x.ok).length;
}

/** Somebody is chasing: say so where the team looks, and buzz their phones. */
async function chaseAlert(kind, c, { now = new Date() } = {}) {
  await postToTeam({
    kind, handoff: true, title: `CALLED AGAIN, still waiting: ${c.name}`,
    lines: [`CALLED AGAIN - nobody has reached them yet. Please call now.`, `Caller: ${c.name}, ${fmtPhone(c.phone)}`, c.detail && `Wants: ${c.detail}`, c.order && `Order: ${c.order}`]
  });
  if (!smsWindowOpen(now)) return;
  const body = clean(`Bargain Bay CALLED AGAIN, still waiting: ${c.name} ${fmtPhone(c.phone)} - ${c.detail}. Please call now.`, 420);
  for (const to of staffNumbers(kind === 'delivery' ? 'delivery' : 'sales')) await sendSms({ to, body }).catch(() => {});
}

async function recentDuplicate(customerId, marker) {
  if (!hasDb() || !customerId) return false;
  const { rows } = await query(
    `SELECT 1 FROM customer_tasks
      WHERE customer_id = $1 AND done_at IS NULL AND title LIKE $2
        AND created_at > now() - interval '30 minutes' LIMIT 1`,
    [customerId, `${marker}%`]
  ).catch(() => ({ rows: [] }));
  return rows.length > 0;
}

const MARKERS = { sales: 'Call back (phone lead)', delivery: 'Call back (delivery)', other: 'Call back (phone message)' };

function smsText(kind, c) {
  const head = kind === 'delivery' ? 'DELIVERY call-back' : kind === 'sales' ? 'NEW LEAD' : 'Phone message';
  return clean(
    `Bargain Bay ${head}: ${c.name}, ${formatPhone ? formatPhone(c.phone) : c.phone}` +
    `${c.order ? `, order ${c.order}` : ''}` +
    `${c.detail ? ` - ${c.detail}` : ''}` +
    `. Call them back.`, 420);
}

/**
 * Record a call that needs a human afterwards. Never throws.
 * @returns {{ok:boolean, say:string, need?:string, duplicate?:boolean, taskId?:number, texted:number, emailed:boolean}}
 */
export async function handleCall(kind, input = {}, { now = new Date() } = {}) {
  const k = CALL_KINDS.includes(kind) ? kind : 'other';
  const c = {
    name: clean(input.name, 80),
    phone: cleanPhone(input.phone) || cleanPhone(input.caller_phone),
    email: cleanEmail(input.email),
    detail: clean(input.detail ?? input.interest ?? input.message ?? input.issue, 400),
    order: clean(input.order_number, 40),
    address: clean(input.address, 160),
    skus: (Array.isArray(input.skus) ? input.skus : []).map((s) => clean(s, 40)).filter(Boolean).slice(0, 8),
    when: clean(input.best_time, 80),
    heat: ['hot', 'warm', 'looking'].includes(input.heat) ? input.heat : '',
    urgent: input.urgent === true || input.urgent === 'true'
  };
  const first = (c.name.split(' ')[0]) || 'there';

  // A lead nobody can call back is not a lead. Say what is missing; do not guess.
  if (k !== 'customer_service' && !c.phone && !c.email) {
    return { ok: false, texted: 0, emailed: false, need: 'A name and the best phone number to reach them on.',
      say: 'Could I get the best phone number to reach you on?' };
  }
  if (!c.name) c.name = 'Caller';
  // For the STAFF note only: say which order the number they read out really is.
  if (c.order) c.order = await staffOrderNote(c.order, [input.phone, input.caller_phone]);

  const result = { ok: true, texted: 0, emailed: false, duplicate: false };

  // 1. The customer record and the task. Soft-fail: the notification still goes.
  let customerId = null;
  try {
    if (hasDb() && (c.phone || c.email)) {
      customerId = await callerCustomer({ email: c.email, name: c.name, phone: c.phone });
    }
  } catch (e) { console.error('receptionist: customer save failed', e.message); }

  if (customerId && k !== 'customer_service') {
    const marker = MARKERS[k] || MARKERS.other;
    try {
      const open = await openPhoneTask(customerId, marker);
      if (open) {
        result.duplicate = true;
        result.taskId = open.id;
        if (Date.now() - new Date(open.created_at).getTime() > REPEAT_QUIET_HOURS * 3600000 && !await countRecent('chase', c.phone, REPEAT_QUIET_HOURS)) {
          await logEvent('chase', { phone: c.phone, detail: String(open.id) });
          result.chased = true;
          await chaseAlert(k, c, { now });
        }
        // Same person again today: add what is new to the task already on the list.
        if (c.detail && !String(open.note || '').includes(c.detail) && !String(open.title).includes(c.detail)) {
          await query('UPDATE customer_tasks SET note = left(coalesce(note, \'\') || $2, 2000) WHERE id = $1',
            [open.id, `\nCalled again: ${c.detail}`]);
          if (!await onBoardAlready(c.phone, { needsRep: true })) await postToTeam({ kind: k, lines: [`CALLED AGAIN - ${c.name}${c.phone ? `, ${fmtPhone(c.phone)}` : ''}: ${c.detail}`] });
        }
      } else {
        const title = `${c.urgent ? 'URGENT ' : ''}${c.heat === 'hot' ? 'HOT ' : ''}${marker}: ${c.detail || 'see note'}`.slice(0, 280);
        const note = [
          c.phone && `Phone: ${formatPhone ? formatPhone(c.phone) : c.phone}`, c.email && `Email: ${c.email}`,
          c.order && `Order: ${c.order}`, c.address && `Address: ${c.address}`,
          c.skus.length > 0 && `Units asked about: ${c.skus.join(', ')}`, c.when && `Best time: ${c.when}`,
          c.heat && `How ready to buy: ${c.heat}`,
          'Taken by the phone receptionist.'
        ].filter(Boolean).join('\n');
        const t = await addTask({ customerId, title, note, dueOn: followUpDue(now), ownerEmail: k === 'sales' ? await nextRep() : null, createdBy: 'phone receptionist' });
        result.taskId = t?.id;
      }
    } catch (e) { console.error('receptionist: task failed', e.message); }
  }
  if (customerId) {
    await logActivity({
      customerId, kind: 'call', byName: 'Phone receptionist',
      body: `Inbound call (${k.replace('_', ' ')}): ${c.detail || 'no detail given'}${c.order ? ` [order ${c.order}]` : ''}`
    }).catch(() => {});
  }

  // A repeat of a call we already passed on stops here: no second text or email.
  if (result.duplicate) {
    result.say = result.chased
      ? `I can see you've already asked, ${first}, and I'm sorry you're still waiting. I've flagged it again so someone gets to you first.`
      : k === 'delivery'
      ? `I've already passed that to our delivery team, ${first}. They're busy with other customers right now and will get back to you.`
      : `I already have your message, ${first}, and it's been passed on. The team is busy with other calls and customers right now, and will get back to you.`;
    return result;
  }

  // 2. Tell the people. Recipients are config, never the caller's say-so.
  if (c.urgent) await flagUrgent({ name: c.name, phone: c.phone, detail: c.detail }, { now });
  if (k === 'sales' || k === 'delivery' || k === 'other') {
    const numbers = staffNumbers(k === 'delivery' ? 'delivery' : 'sales');
    if (numbers.length && smsWindowOpen(now)) {
      const body = smsText(k, c);
      const sent = await Promise.all(numbers.map((to) => sendSms({ to, body }).catch(() => ({ ok: false }))));
      result.texted = sent.filter((s) => s && s.ok).length;
    }
  }
  const to = k === 'delivery' ? dispatchDesk() : k === 'customer_service' ? CUSTOMER_SERVICE_EMAIL : SALES_EMAIL;
  const subject = k === 'delivery' ? `Delivery call-back — ${c.name}${c.order ? ` (${c.order})` : ''}`
    : k === 'customer_service' ? `Customer-service call — ${c.name} (told to email)`
    : k === 'sales' ? `New phone lead — ${c.name}` : `Phone message — ${c.name}`;
  const html = `<p><b>${esc(c.name)}</b>${c.phone ? ` · ${esc(formatPhone ? formatPhone(c.phone) : c.phone)}` : ''}${c.email ? ` · ${esc(c.email)}` : ''}</p>
    <p>${esc(c.detail || '(no detail given)')}</p>
    ${c.order ? `<p><b>Order:</b> ${esc(c.order)}</p>` : ''}${c.address ? `<p><b>Address:</b> ${esc(c.address)}</p>` : ''}
    ${c.skus.length ? `<p><b>Units:</b> ${esc(c.skus.join(', '))}</p>` : ''}${c.when ? `<p><b>Best time:</b> ${esc(c.when)}</p>` : ''}
    <p style="color:#666">${k === 'customer_service'
      ? 'The caller was asked to email customerservice@ with their order number and details.'
      : 'Taken by the phone receptionist. A follow-up is on the sales/My Day list.'}</p>`;
  try {
    const r = await sendEmail({ to, subject, html });
    result.emailed = !!(r && r.ok !== false);
  } catch (e) { console.error('receptionist: email failed', e.message); }
  if (!result.emailed) notifyOwner(`(unsent) ${subject}`, html).catch(() => {});

  // 2b. The team chat: a titled post, because a person has to act on it.
  await postToTeam({
    kind: k, handoff: true,
    title: `${k === 'delivery' ? 'Delivery call-back' : k === 'sales' ? 'New phone lead' : 'Phone message'}: ${c.name}`,
    lines: [
      `NEEDS A LIVE REP - call back as soon as possible`,
      `Caller: ${c.name}, ${fmtPhone(c.phone) || c.email}`,
      c.detail && `Wants: ${c.detail}`, c.order && `Order: ${c.order}`, c.address && `Address: ${c.address}`,
      c.skus.length > 0 && `Units asked about: ${c.skus.join(', ')}`, c.when && `Best time: ${c.when}`,
      'The caller was told a live agent will contact them. Task is on My Day.'
    ]
  });

  // 3. What the receptionist says next. Fixed here, not improvised by the model.
  result.say = k === 'delivery'
    ? `Thanks, ${first}. I've passed this to our delivery team and someone will contact you shortly.`
    : k === 'customer_service'
      ? `For anything about an existing order, please email ${CUSTOMER_SERVICE_EMAIL} with your order number — that way it goes straight to the team looking after it.`
      : `Perfect, ${first}. I've passed your details to our sales team and someone will call you back.`;
  return result;
}

/** Text the caller our customer-service address, only when THEY asked for it. */
export async function textCallerAddress(phone) {
  const to = cleanPhone(phone);
  if (!to) return { ok: false, reason: 'no number' };
  const body = `Bargain Bay: for help with an existing order, email ${CUSTOMER_SERVICE_EMAIL} with your order number and details.`;
  const check = await crossCheck({ channel: 'sms', body, phone: to, customerFacing: true });
  if (!check.ok) { console.error('receptionist: address text held back:', refusal(check)); return { ok: false, held: true, reason: 'held by cross-check' }; }
  return sendSms({ to, body });
}

// =====================================================================
// PHASE 2 — the AI does the work itself (owner, 2026-12-11): sell, look up an
// order, open a service case, resend paperwork. The line it never crosses is
// MONEY OUT or anything that cannot be undone: refunds, discounts below the
// floor, cancelling a paid order, angry/legal calls. Those are written up as a
// case marked NEEDS APPROVAL, a person is told immediately, and the caller is
// told someone will confirm — never that it is done.
// =====================================================================
import { getOrderByNumber } from './orders';
import { matchOrder, factsFor, hasGrant, GIVE_UP } from './order-find';
import { countRecent, logEvent } from './receptionist-log';
import { getAvailable } from './inventory';
import { SITE_URL } from './site';
import { RETURN_POLICY_SUMMARY, BUSINESS_HOURS, DELIVERY_FEE, money } from './constants';

/**
 * What the caller read out, as a number and which list it most likely belongs to.
 * People read the INVOICE number off their receipt, and speech-to-text writes
 * "INV" as INB, IMV, IND and so on. A bare number is tried as an invoice first.
 * The last number said wins ("1230, sorry, 1234").
 */
export function parseOrderRef(s) {
  const t = clean(s, 60).toUpperCase().replace(/(\d)[\s.-]+(?=\d)/g, '$1');
  const n = (t.match(/\d{3,6}(?!\d)/g) || []).pop();
  if (!n) return null;
  const inv = /(^|[^A-Z])(I\.?\s*[NM]\.?\s*[VBDFPTE]|INVOICE)/.test(t);
  const bb = /(^|[^A-Z])B\.?\s*B(?![A-Z])/.test(t);
  return { n, first: inv ? 'inv' : bb ? 'bb' : null };
}

export function normalizeOrderNumber(s) {
  const ref = parseOrderRef(s);
  return ref ? `${ref.first === 'inv' ? 'INV' : 'BB'}-${ref.n}` : '';
}

/** Every order the number could mean, likeliest first. */
export async function ordersFor(said) {
  const ref = parseOrderRef(said);
  if (!ref || !hasDb()) return [];
  const byInvoice = async () => {
    const { rows } = await query('SELECT o.order_number FROM invoices i JOIN orders o ON o.id = i.order_id WHERE i.number = $1', [`INV-${ref.n}`]).catch(() => ({ rows: [] }));
    return rows[0]?.order_number || '';
  };
  const numbers = ref.first === 'bb' ? [`BB-${ref.n}`, await byInvoice()] : [await byInvoice(), `BB-${ref.n}`];
  const out = [];
  for (const number of numbers) {
    if (!number) continue;
    const o = await getOrderByNumber(number).catch(() => null);
    if (o) out.push(o);
  }
  return out;
}

const phoneKeys = (p) => [].concat(p).map((x) => cleanPhone(x)).filter(Boolean);
const onOrder = (o, keys) => !!o.phone && keys.includes(phoneKey(o.phone));

/**
 * The caller is only treated as the customer when a number they are calling
 * from (or give) is the number ON the order. Both halves must match, and a
 * failure never says which half was wrong or whether the order exists.
 */
export async function verifiedOrder(orderNumber, phone, { grant = false } = {}) {
  const keys = phoneKeys(phone);
  if (!keys.length) return { ok: false };
  const orders = await ordersFor(orderNumber);
  let order = orders.find((o) => onOrder(o, keys));
  // A grant is for reading about the order only; anything that sends details or
  // changes where they go still needs the phone on the order.
  if (!order && grant) {
    for (const o of orders) {
      for (const key of keys) if (!order && await hasGrant(o.order_number, key)) order = o;
    }
  }
  return order ? { ok: true, order } : { ok: false };
}

/** One line for staff: what the caller's number turned out to be. Never said to the caller. */
export async function staffOrderNote(said, phone) {
  const given = clean(said, 40);
  try {
    const orders = await ordersFor(given);
    const keys = phoneKeys(phone);
    const o = orders.find((x) => onOrder(x, keys)) || orders[0];
    if (!o) return given;
    return `${given} -> ${o.order_number}, ${clean(o.name, 60)} (${onOrder(o, keys) ? "their number is on it" : 'their number is NOT on it, check'})`;
  } catch { return given; }
}

const STATUS_SAY = {
  pending_payment: 'is waiting on payment',
  confirmed: 'is confirmed and being prepared',
  ready: 'is ready',
  out_for_delivery: 'is out for delivery today',
  delivered: 'has been delivered',
  cancelled: 'was cancelled',
  refunded: 'was refunded'
};

export const NO_MATCH_SAY =
  "I can't match those details to an order. I'd rather not guess — I'll have our team look into it and contact you. Could I confirm the best number to reach you on?";

export const ASK_SECOND_SAY = "Hmm, that's not coming up with this number. What's the full name and the delivery address on it?";

/**
 * A number that did not match the phone can still be proved by a second detail
 * on the order: the address or email (everything), or the full name (status only).
 */
async function secondDetail(input) {
  const said = { name: clean(input.name, 80), address: clean(input.address, 160), email: clean(input.email, 120) };
  const gave = !!(said.name || said.address || said.email);
  const caller = cleanPhone(input.caller_phone) || cleanPhone(input.phone);
  if (caller && await countRecent('find_miss', caller, 24) >= 6) return { ok: false, verified: false, say: NO_MATCH_SAY };
  if (gave) {
    for (const o of await ordersFor(input.order_number)) {
      const { rows } = await query(`SELECT address FROM jobs WHERE order_id = $1 AND status <> 'cancelled' ORDER BY id DESC LIMIT 1`, [o.id]).catch(() => ({ rows: [] }));
      const facts = factsFor(said, { ...o, job_address: rows[0]?.address });
      const full = facts.includes('address') || facts.includes('email');
      if (full || facts.includes('name')) {
        if (full && cleanPhone(input.caller_phone)) await logEvent('verified', { phone: input.caller_phone, detail: o.order_number });
        return { ok: true, order: o, full };
      }
    }
  }
  if (caller) await logEvent('find_miss', { phone: caller, detail: clean(input.order_number, 40) });
  if (gave) return { ok: false, verified: false, say: NO_MATCH_SAY };
  return { ok: false, verified: false, say: ASK_SECOND_SAY, next: 'Call order_status again with the same order_number plus name and address. Never say whether the number exists.' };
}

/** What an order's owner may hear: everything a live agent would see (see orderRecord). */
export async function orderStatus(input = {}) {
  if (!clean(input.order_number, 30) && (input.name || input.address)) return findOrder(input);
  let v = await verifiedOrder(input.order_number, [input.phone, input.caller_phone], { grant: true });
  if (!v.ok) {
    v = await secondDetail(input);
    // The number itself may be wrong: the name and address can still find it.
    if (!v.ok && input.name && input.address) { const found = await findOrder(input); if (found.ok) return found; }
    if (!v.ok) return v;
  }
  const o = v.order;
  const items = (o.items || []).filter((i) => (i.kind || 'unit') === 'unit').map((i) => clean(i.title, 80)).slice(0, 4);
  const date = o.delivery_date ? new Date(o.delivery_date).toLocaleDateString('en-CA', { timeZone: 'UTC' }) : null;
  const how = o.delivery_method === 'delivery' ? 'delivery' : 'pickup';
  // A name alone earns the status and the day, not the money or the address.
  const record = v.full === false ? undefined : await orderRecord(o);
  return {
    ok: true, verified: true, order_number: o.order_number, status: o.status, fulfilment: how, date,
    items, record,
    say: `Your order ${o.order_number} ${STATUS_SAY[o.status] || 'is in our system'}` +
      `${items.length ? ` (${items.join(', ')})` : ''}.` +
      `${how === 'delivery' && date && ['confirmed', 'ready', 'out_for_delivery'].includes(o.status) ? ` It's scheduled for ${date}.` : ''}` +
      `${how === 'delivery' && !date && ['confirmed', 'ready'].includes(o.status) ? ' A delivery date has not been set yet — our delivery team will contact you.' : ''}`
  };
}

/** No order number: find it by name or address, check a second detail, then answer. */
export async function findOrder(input = {}) {
  const m = await matchOrder(input);
  if (!m.ok) return m;
  let order = null;
  try { order = await getOrderByNumber(m.order_number); } catch { return { ok: false, say: GIVE_UP }; }
  const r = await orderStatus({ order_number: order.order_number, phone: order.phone });
  // No phone on the order: the status is still theirs to hear.
  const found = r.ok ? r : { ok: true, verified: true, order_number: order.order_number, status: order.status, say: `I found it. Order ${order.order_number} ${STATUS_SAY[order.status] || 'is in our system'}.` };
  return { ...found, next: 'For the delivery day and time, use delivery_status with this order number.', ...(m.others ? { note: `They have ${m.others} other order(s); this is the current one.` } : {}) };
}

const money2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const isoDay = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);

/** Purchase date + N calendar months, clamped to the month's last day (Aug 31 + 6mo = Feb 28). Pure, UTC. */
export function warrantyEnd(start, months) {
  const m = Number(months);
  if (!start || !Number.isFinite(m) || m <= 0) return null;
  const d = new Date(start);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear(), mo = d.getUTCMonth() + m, day = d.getUTCDate();
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, mo, Math.min(day, last))).toISOString().slice(0, 10);
}

/**
 * Everything a live agent would see on screen for a VERIFIED caller's order:
 * what they bought, what they paid and owe, when it is coming, where it is,
 * the warranty on each unit with the real end date, and any cases already
 * open. Verified = right order number AND the phone on it (see verifiedOrder).
 * Each block soft-fails on its own, and a block that could not be read is
 * reported as not read, never as empty: "nothing on file" and "could not look"
 * are different answers and the agent must not confuse them.
 * Warranty runs one year from the PURCHASE date (policy: "within one year of
 * purchase"), per unit, from the invoice line's warranty_months.
 */
export async function orderRecord(o, { today = new Date() } = {}) {
  const rec = { purchase_date: isoDay(o.created_at), delivered_on: isoDay(o.delivered_at), total: o.total == null ? null : money2(o.total),
    delivery_address: o.delivery_method === 'delivery' ? [o.address, o.city, o.postal].filter(Boolean).join(', ') || null : null,
    unread: [] };
  let invoice = null, lines = [];
  try {
    const { rows } = await query(`SELECT id, number, status, total, refund_total, created_at FROM invoices WHERE order_id = $1 AND status <> 'void' ORDER BY id DESC LIMIT 1`, [o.id]);
    invoice = rows[0] || null;
    if (invoice) {
      const paid = await query('SELECT COALESCE(SUM(amount),0) AS p FROM invoice_payments WHERE invoice_id = $1', [invoice.id]);
      const it = await query(`SELECT sku, description, warranty_months, kind FROM invoice_items WHERE invoice_id = $1`, [invoice.id]);
      lines = it.rows;
      const total = money2(invoice.total), paidN = money2(paid.rows[0].p);
      Object.assign(rec, { invoice_number: invoice.number, invoice_status: invoice.status, invoice_total: total, paid_so_far: paidN,
        balance_owing: ['open', 'partial'].includes(invoice.status) ? Math.max(0, money2(total - paidN)) : 0, refunded: money2(invoice.refund_total) });
    }
  } catch { rec.unread.push('invoice and payments'); }

  const start = o.created_at || invoice?.created_at;
  rec.units = [];
  try {
    const units = (o.items || []).filter((i) => (i.kind || 'unit') === 'unit');
    const skus = units.map((u) => u.sku).filter(Boolean);
    const prod = new Map();
    if (skus.length) (await query('SELECT sku, make, model FROM products WHERE sku = ANY($1)', [skus])).rows.forEach((r) => prod.set(r.sku, r));
    for (const u of units) {
      const line = lines.find((l) => l.sku && l.sku === u.sku && (l.kind || 'unit') === 'unit');
      // No invoice line (a plain storefront order) = the standard one-year warranty.
      const months = line ? (line.warranty_months == null ? 0 : Number(line.warranty_months)) : 12;
      const end = warrantyEnd(start, months);
      const p = prod.get(u.sku);
      rec.units.push({ sku: u.sku, title: clean(u.title, 100), make: p?.make || null, model: p?.model || null,
        warranty_months: months, warranty_ends: end,
        warranty_status: !months ? 'no warranty on this unit' : end && end >= isoDay(today) ? 'in warranty' : 'warranty period has ended' });
    }
  } catch { rec.unread.push('units and warranty'); }

  try {
    const { rows } = await query(`SELECT j.job_number, j.type, j.status, j.job_date, j.window_start, j.window_end FROM jobs j WHERE j.order_id = $1 AND j.status <> 'cancelled' ORDER BY j.id DESC LIMIT 3`, [o.id]);
    rec.delivery_jobs = rows.map((r) => ({ type: r.type, status: r.status, date: isoDay(r.job_date), window: [r.window_start, r.window_end].filter(Boolean).join(' - ') || null }));
  } catch { rec.unread.push('delivery schedule'); }

  try {
    const { rows } = await query(`SELECT ticket_number, status, issue, opened_at FROM service_tickets WHERE order_id = $1 ORDER BY id DESC LIMIT 5`, [o.id]);
    rec.service_cases = rows.map((r) => ({ number: r.ticket_number, status: r.status, issue: clean(r.issue, 140), opened: isoDay(r.opened_at) }));
  } catch { rec.unread.push('service cases'); }
  if (!rec.unread.length) delete rec.unread;
  rec.warranty_say = rec.units.length
    ? rec.units.map((u) => `${u.title}: ${u.warranty_months ? `${u.warranty_months}-month warranty from the purchase date ${rec.purchase_date}, ends ${u.warranty_ends} (${u.warranty_status})` : 'no warranty'}`).join('; ')
    : null;
  return rec;
}

// Service case kinds. NEEDS_APPROVAL ones involve money out or something irreversible.
export const CASE_KINDS = ['warranty', 'doa', 'damage', 'missing_parts', 'not_as_described', 'return_request', 'refund', 'cancel_order', 'discount', 'complaint', 'other'];
export const NEEDS_APPROVAL = new Set(['return_request', 'refund', 'cancel_order', 'discount', 'complaint']);

export function approvalNumbers() {
  const own = String(process.env.RECEPTIONIST_APPROVAL_SMS || '').split(',').map((s) => cleanPhone(s.trim())).filter(Boolean);
  return own.length ? own : staffNumbers('sales');
}

/**
 * Open a service case. Verified callers get it tied to their order; anyone else
 * still gets it recorded (a complaint must never be lost), flagged unverified.
 */
export async function openCase(input = {}, { now = new Date() } = {}) {
  const kind = CASE_KINDS.includes(input.kind) ? input.kind : 'other';
  const approval = NEEDS_APPROVAL.has(kind);
  const v = await verifiedOrder(input.order_number, input.phone || input.caller_phone);
  const c = {
    name: clean(input.name, 80) || 'Caller',
    phone: cleanPhone(input.phone) || cleanPhone(input.caller_phone),
    email: cleanEmail(input.email),
    issue: clean(input.issue ?? input.description, 600),
    order: v.ok ? v.order.order_number : normalizeOrderNumber(input.order_number)
  };
  const first = c.name.split(' ')[0] || 'there';
  if (!c.phone && !c.email) return { ok: false, need: 'A phone number to reach them on.', say: 'What is the best number to reach you on?' };
  const urgent = input.urgent === true || input.urgent === 'true';

  let customerId = null;
  try { if (hasDb()) customerId = await callerCustomer({ email: c.email || (v.ok ? v.order.email : null), name: c.name, phone: c.phone }); }
  catch (e) { console.error('case: customer save failed', e.message); }

  const label = `${approval ? 'NEEDS APPROVAL - ' : ''}Case (${kind.replace('_', ' ')})${c.order ? ` ${c.order}` : ''}${v.ok ? '' : ' [caller NOT verified]'}`;
  let taskId = null, duplicate = false;
  if (customerId) {
    try {
      if (await recentDuplicate(customerId, `${approval ? 'NEEDS APPROVAL - ' : ''}Case (${kind.replace('_', ' ')})`)) duplicate = true;
      else {
        const t = await addTask({ customerId, title: `${label}: ${c.issue || 'see note'}`.slice(0, 280), note: `Phone: ${c.phone}\n${c.email ? `Email: ${c.email}\n` : ''}Taken by the phone receptionist.`, dueOn: followUpDue(now), ownerEmail: null, createdBy: 'phone receptionist' });
        taskId = t?.id;
      }
      await logActivity({ customerId, kind: 'call', byName: 'Phone receptionist', body: `${label}: ${c.issue || ''}` });
    } catch (e) { console.error('case: task failed', e.message); }
  }
  let texted = 0, emailed = false;
  if (!duplicate) {
    const html = `<p><b>${esc(label)}</b></p><p>${esc(c.name)} · ${esc(c.phone ? formatPhone(c.phone) : '')}${c.email ? ` · ${esc(c.email)}` : ''}</p><p>${esc(c.issue || '(no detail)')}</p>
      ${approval ? '<p style="color:#b00"><b>Money or an irreversible change is involved. The caller was told a person will confirm. Nothing was promised.</b></p>' : ''}`;
    const r = await sendEmail({ to: CUSTOMER_SERVICE_EMAIL, subject: `${approval ? '[APPROVAL] ' : ''}${label}`, html }).catch(() => ({ ok: false }));
    emailed = !!(r && r.ok !== false);
    if (approval) {
      notifyOwner(`[APPROVAL NEEDED] ${label}`, html).catch(() => {});
      if (smsWindowOpen(now)) {
        const body = clean(`Bargain Bay APPROVAL NEEDED (${kind.replace('_', ' ')}${c.order ? ` ${c.order}` : ''}): ${c.name} ${formatPhone(c.phone || '')} - ${c.issue}`, 420);
        const sent = await Promise.all(approvalNumbers().map((to) => sendSms({ to, body }).catch(() => ({ ok: false }))));
        texted = sent.filter((s) => s && s.ok).length;
      }
    }
  }
  if (!duplicate && urgent && !approval) await flagUrgent({ name: c.name, phone: c.phone, detail: c.issue }, { now });
  if (!duplicate) await postToTeam({
    kind: 'case', handoff: true,
    title: `${approval ? 'APPROVAL NEEDED' : 'Service case'}: ${kind.replace('_', ' ')}${c.order ? ` ${c.order}` : ''}`,
    lines: [
      approval ? 'NEEDS A PERSON TO DECIDE - nothing was promised to the caller' : 'Service case opened',
      `Caller: ${c.name}, ${fmtPhone(c.phone) || c.email}${v.ok ? ' (verified owner of the order)' : ' (NOT verified)'}`,
      c.order && `Order: ${c.order}`, `Issue: ${c.issue || '(none given)'}`
    ]
  });
  return {
    ok: true, verified: v.ok, approval_needed: approval, duplicate, taskId, emailed, texted,
    say: approval
      ? `I'm sorry about that, ${first}. I've recorded everything and passed it to our team lead. A person will review it and confirm with you — I can't promise the outcome myself.`
      : v.ok
        ? `I've opened a case for you, ${first}. Our customer service team will follow up by email. If you have photos, you can reply to that email with them.`
        : `I've recorded this, ${first}. I couldn't match an order to confirm it's yours, so please also email ${CUSTOMER_SERVICE_EMAIL} with your order number and photos so we can act on it.`
  };
}

/** Text a product link to the number the caller is on, at most 3 a day per number. */
export async function sendProductLink(input = {}) {
  const to = cleanPhone(input.phone) || cleanPhone(input.caller_phone);
  const sku = clean(input.sku, 40).toUpperCase();
  if (!to) return { ok: false, say: 'What mobile number should I text it to?' };
  let unit = null;
  try { unit = (await getAvailable()).find((u) => String(u.id).toUpperCase() === sku); } catch {}
  if (!unit) return { ok: false, say: "That one isn't available any more — it has sold or is being held. Want me to look for something similar?" };
  let customerId = null;
  try { customerId = await callerCustomer({ phone: to, name: clean(input.name, 80) }); } catch {}
  if (customerId && hasDb()) {
    const { rows } = await query(`SELECT count(*)::int AS n FROM customer_activity WHERE customer_id=$1 AND kind='sms' AND body LIKE 'Sent product link%' AND at > now() - interval '24 hours'`, [customerId]).catch(() => ({ rows: [{ n: 0 }] }));
    if (rows[0].n >= 3) return { ok: false, say: "I've already sent you a few links today — you should have them on your phone." };
    // An interrupted sentence makes the phone system ask twice; one text is enough.
    const just = await query(`SELECT 1 FROM customer_activity WHERE customer_id=$1 AND kind='sms' AND body=$2 AND at > now() - interval '5 minutes' LIMIT 1`, [customerId, `Sent product link ${unit.id}`]).catch(() => ({ rows: [] }));
    if (just.rows.length) return { ok: true, say: "That link is already on your phone." };
  }
  const link = `${SITE_URL}/product/${encodeURIComponent(unit.id)}`;
  const body = `Bargain Bay: ${[unit.make, unit.model, unit.category].filter(Boolean).join(' ')} - ${link} . Stock moves quickly, so it can sell any time; you can check out online and pay by ${cardPaymentsOn() ? 'card or e-transfer' : 'e-transfer'}.`;
  // HARD BLOCK (owner, 2026-12-17): read what our records say about this person
  // before anything is texted to them. A person already in touch, a repeat, or an
  // unreadable record means NO text; the caller is told the team will follow up.
  const check = await crossCheck({ channel: 'sms', body, phone: to, customerFacing: true });
  if (!check.ok) { console.error('receptionist: link text held back:', refusal(check)); return { ok: false, held: true, say: "I'll have the team send that to you so nothing crosses over." }; }
  const r = await sendSms({ to, body });
  if (customerId) await logActivity({ customerId, kind: 'sms', byName: 'Phone receptionist', body: `Sent product link ${unit.id}` }).catch(() => {});
  return r.ok ? { ok: true, say: "I've just texted you the link. It has the photos and you can check out right from it." }
    : { ok: false, say: "I couldn't send the text from here, so I'll have the team send it to you." };
}

const POLICY_LINES = {
  returns: RETURN_POLICY_SUMMARY.slice(0, 7),
  warranty: RETURN_POLICY_SUMMARY.filter((l) => /warranty|DOA|Doesn't work/i.test(l)),
  deposit: RETURN_POLICY_SUMMARY.filter((l) => /Deposit/i.test(l)),
  delivery: [`Local delivery is ${money(DELIVERY_FEE)}; farther out is priced by distance. Inspect at delivery and report damage or missing parts within 24 hours with photos.`],
  pickup: [`Free pickup at our Pickering warehouse, by appointment. Hours: ${BUSINESS_HOURS}.`],
  payment: ['We take e-transfer and, where enabled, card through our secure checkout. We never take card numbers over the phone.']
};
export function policyAnswer(topic) {
  const t = clean(topic, 40).toLowerCase();
  const key = Object.keys(POLICY_LINES).find((k) => t.includes(k)) || (/refund|return|exchange/.test(t) ? 'returns' : /gas|cancel/.test(t) ? 'deposit' : null);
  return key ? { ok: true, topic: key, lines: POLICY_LINES[key] } : { ok: false, say: "I don't have that written down, so I won't guess — I'll have someone confirm." };
}
