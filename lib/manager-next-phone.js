// The phone itself: ring back a call that broke, remember past calls, text him
// what was just read, his language and driving preferences, dictated notes after
// a call, and the permission model for staff callers (OFF unless switched on).
//
// manager-call and realtime are imported DYNAMICALLY: manager-call imports
// manager-tools, which will import this file, and a static import back would
// close a loop that reads TOOLS_PH before it exists.
//
// NOT BUILT, ON PURPOSE: notes on a three-way call, and whispering facts during a
// customer call. Both mean transcribing a customer who has not been told, and the
// voice agent cannot sit silently on a line anyway.
import { query, hasDb } from './db';
import { getSetting, setSetting } from './settings';
import { sendSms } from './sms';
import { outbound } from './environment';
import { callers, callerFor } from './manager-policy';
import { toE164, torontoHour } from './manager-rules';
import { unverifiedFigures } from './figure-check';

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description) => ({ type: 'string', description });

export const TOOLS_PH = [
  {
    name: 'call_history',
    description: 'What was said and done on your recent calls and texts with THIS person. Use for "what did we talk about" or "did you do that yesterday". Read only.',
    input_schema: S({ about: str('Words to look for. Leave out for the latest.'), days: { type: 'integer', description: 'How far back, default 14.' } })
  },
  {
    name: 'phone_option',
    description: 'text_me: text HIM the list you just read (his own phone only). language: value en or ta. driving: value on or off. call_note: save notes he dictates after a call with somebody. Done at once.',
    input_schema: S({
      action: { type: 'string', enum: ['text_me', 'language', 'driving', 'call_note'] },
      text: str('text_me: the list, one line each, only what you read; leave out to send your last answer. call_note: his words.'),
      value: str('en, ta, on or off.'),
      with_whom: str('call_note: who the call was with.')
    }, ['action'])
  }
];
export const NAMES_PH = new Set(TOOLS_PH.map((t) => t.name));
// Nothing here moves money, changes a record of the business or reaches anyone
// but the caller himself, so nothing waits for a second yes.
export const GATED_PH = [];
export const READS_PH = ['call_history'];
export const DEPT_TOOLS_PH = ['call_history', 'phone_option'];

const text = (v) => String(v ?? '').trim();
const tail = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

// ── Storage ─────────────────────────────────────────────────────────────────
export async function ensurePhoneSchema() {
  if (!hasDb()) return;
  await (await import('./manager-call')).ensureManagerSchema();
  await query(`
    CREATE TABLE IF NOT EXISTS manager_call_drops (
      call_id int PRIMARY KEY, fault text, claimed_at timestamptz, callback_call_id int,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
}

const callRow = async (id) => (await query('SELECT * FROM manager_calls WHERE id = $1', [Number(id) || 0])).rows[0] || null;

// The number on this call, but only if it is one we have recorded: an entry in
// MANAGER_CALLERS, or the owner's number. Nothing else is ever rung or texted.
async function recordedNumber(call) {
  const t = tail(call?.to_number);
  if (t.length !== 10 || isStaffCallerPH(call.caller)) return null;
  if (callerFor(t)) return toE164(t);
  const owner = toE164(process.env.MANAGER_CALL_TO) || toE164(await getSetting('manager_call_to', ''));
  return owner && tail(owner) === t ? owner : null;
}

// ── What was said ───────────────────────────────────────────────────────────
const contentText = (c) => (Array.isArray(c) ? c.filter((p) => p.type === 'text').map((p) => p.text).join(' ') : String(c || '')).trim();
const hisWords = (m) => (m.role === 'user' && typeof m.content === 'string'
  ? m.content.replace(/\n\([\s\S]*\)\s*$/, '').replace(/^\(they said nothing\)$/, '').trim() : '');
const said_ = (log) => (log || []).map(hisWords).filter(Boolean);
const replies = (log) => (log || []).filter((m) => m.role === 'assistant').map((m) => contentText(m.content)).filter(Boolean);

// ── 1. A call that broke ────────────────────────────────────────────────────
export const CALLBACK_HOURS = { from: 8, to: 21 };
export const MAX_CALLBACKS_PER_DAY = 3;

// How ElevenLabs says a conversation ended. 'failure' | 'normal' | 'blocked' | 'unknown'.
// Anything not recognised is unknown, and unknown never rings anybody.
export function terminationPH(conversation) {
  if (!conversation) return 'unknown';
  const reason = text(conversation.metadata?.termination_reason);
  const error = conversation.metadata?.error;
  const all = `${reason} ${error ? JSON.stringify(error) : ''}`;
  // Out of money or allowance: ringing again would only fail again.
  if (/quota|insufficient|billing|payment|credits?\b/i.test(all)) return 'blocked';
  if (error || /generation failed|internal|server error|\berror\b|\bfailed\b|\b(1006|1011|1012|1013)\b|connection lost/i.test(reason)) return 'failure';
  if (/end_call|remote party|ended by (the )?(user|caller|client)|\b100[01]\b|voice ?mail|silence|max(imum)?[ _]?(call )?duration/i.test(reason)) return 'normal';
  return conversation.status === 'failed' ? 'failure' : 'unknown';
}

// Did this call break, or did it simply end? A phone that loses signal looks
// exactly like somebody hanging up, so that is NOT counted.
export function classifyDropPH({ call, params = {}, fault = null, conversation = null } = {}) {
  const no = (why) => ({ dropped: false, why });
  const status = text(params.CallStatus).toLowerCase();
  if (!call) return no('no such call');
  if (status && !['completed', 'failed'].includes(status)) return no('never connected');
  if (['text', 'rehearsal'].includes(call.trigger)) return no('not a phone call');
  if (!call.answered_at || call.status === 'voicemail') return no('not answered by him');
  if (fault) return { dropped: true, why: fault };
  if (call.ended_at && call.status === 'done') return no('ended normally');
  if (status === 'failed') return { dropped: true, why: 'the phone company says the call failed' };
  const t = terminationPH(conversation);
  if (t === 'failure') return { dropped: true, why: text(conversation.metadata?.termination_reason) || 'the voice service failed' };
  return no(t === 'unknown' ? 'no sign of a failure' : `ended: ${t}`);
}

// Call this where OUR side ends a call because something broke.
export async function noteCallFaultPH(callId, why) {
  try {
    await ensurePhoneSchema();
    await query(`INSERT INTO manager_call_drops (call_id, fault) VALUES ($1, $2)
                 ON CONFLICT (call_id) DO UPDATE SET fault = COALESCE(manager_call_drops.fault, $2)`,
    [Number(callId), clip(text(why) || 'something broke', 200)]);
  } catch (e) { console.error('manager fault note failed', e?.message || e); }
}

async function conversationFor(callId, fetchImpl) {
  const { realtimeConfig } = await import('./realtime');
  const c = await realtimeConfig();
  if (!c.agentId || !process.env.ELEVENLABS_API_KEY) return null;
  const get = async (path) => {
    const res = await fetchImpl(`https://api.elevenlabs.io/v1/convai${path}`, { headers: { 'xi-api-key': process.env.ELEVENLABS_API_KEY }, signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error(`ElevenLabs ${res.status}`);
    return res.json();
  };
  const list = (await get(`/conversations?agent_id=${encodeURIComponent(c.agentId)}&page_size=3`)).conversations || [];
  for (const x of list) {
    const d = await get(`/conversations/${encodeURIComponent(x.conversation_id)}`);
    if (Number(d.conversation_initiation_client_data?.custom_llm_extra_body?.call_id) === Number(callId)) return d;
  }
  return null;
}

export function resumeFromPH(call) {
  // The latest thing he said that carries a subject ("yes" does not).
  const heard = [text(call?.realtime_text), ...said_(call?.log).reverse()].find((s) => s && s.split(/\s+/).length >= 3);
  const on = heard ? ` We were on "${clip(heard.replace(/["\s]+/g, ' ').trim(), 90).replace(/[.?!]+$/, '')}".` : '';
  const waiting = call?.pending ? ' I was still waiting for your yes, so that was not done.' : '';
  return `Sorry, we got cut off.${on}${waiting} Want to carry on?`;
}

/**
 * Hook for Twilio's status callback. Rings back ONCE when the call broke.
 * Never throws.
 */
export async function onCallStatusPH(callId, params = {}, { fetchImpl = fetch, now = new Date(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const out = (called, why, extra = {}) => ({ called, why, ...extra });
  try {
    if (!hasDb()) return out(false, 'no database');
    await ensurePhoneSchema();
    const call = await callRow(callId);
    const { rows: [drop] } = await query('SELECT fault FROM manager_call_drops WHERE call_id = $1', [Number(callId) || 0]);
    const facts = { call, params, fault: drop?.fault || null };
    let verdict = classifyDropPH(facts);
    // Only the voice service knows why a realtime call ended.
    if (!verdict.dropped && verdict.why === 'no sign of a failure' && call.realtime_seconds != null) {
      for (let i = 0; i < 2 && !facts.conversation; i++) {
        if (i) await sleep(2000);
        facts.conversation = await conversationFor(callId, fetchImpl).catch(() => null);
        if (facts.conversation && terminationPH(facts.conversation) === 'unknown' && !facts.conversation.metadata?.termination_reason) facts.conversation = null;
      }
      verdict = classifyDropPH(facts);
    }
    if (!verdict.dropped) return out(false, verdict.why);
    if (call.trigger === 'callback') return out(false, 'that was already the call back');
    const hour = torontoHour(now);
    if (hour < CALLBACK_HOURS.from || hour >= CALLBACK_HOURS.to) return out(false, 'quiet hours');
    const to = await recordedNumber(call);
    if (!to) return out(false, 'not a recorded caller');
    const { callConfigured, callToken, callBaseUrl, markEnded } = await import('./manager-call');
    if (!callConfigured()) return out(false, 'calling is not set up');
    const gate = outbound('voice');
    if (!gate.allowed) return out(false, gate.reason);
    const { rows: [n] } = await query(`SELECT count(*)::int AS k FROM manager_call_drops
       WHERE callback_call_id IS NOT NULL AND claimed_at > now() - interval '24 hours'`);
    if (n.k >= MAX_CALLBACKS_PER_DAY) return out(false, 'rang back enough today');

    // Claimed before ringing: a repeated status callback can never ring twice.
    const claim = await query(
      `INSERT INTO manager_call_drops (call_id, fault, claimed_at) VALUES ($1, $2, now())
       ON CONFLICT (call_id) DO UPDATE SET claimed_at = now() WHERE manager_call_drops.claimed_at IS NULL RETURNING call_id`,
      [Number(callId), verdict.why]);
    if (!claim.rows.length) return out(false, 'already rang back for that call');
    // Its status is left alone (the scheduled call reads it); only an open end is closed.
    await query('UPDATE manager_calls SET ended_at = COALESCE(ended_at, now()) WHERE id = $1', [Number(callId)]);

    const issues = { list: call.issues?.list || [], hidden: call.issues?.hidden || 0, skipped: call.issues?.skipped || [], resume: resumeFromPH(call), from_call: call.id };
    // The conversation carries over; a proposal waiting for a yes does NOT.
    const { rows: [row] } = await query(
      `INSERT INTO manager_calls (to_number, trigger, issues, caller, dept, log)
       VALUES ($1, 'callback', $2::jsonb, $3, $4, $5::jsonb) RETURNING id`,
      [to, JSON.stringify(issues), call.caller || 'Owner', call.dept || 'gm', JSON.stringify(call.log || [])]);
    await query('UPDATE manager_call_drops SET callback_call_id = $2 WHERE call_id = $1', [Number(callId), row.id]);

    const sid = process.env.TWILIO_ACCOUNT_SID;
    const url = `${callBaseUrl()}/api/manager/call?callId=${row.id}&t=${callToken(row.id)}`;
    const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: to, From: process.env.TWILIO_FROM, Url: url, Method: 'POST', MachineDetection: 'Enable', Timeout: '25', StatusCallback: `${url}&status=1`, StatusCallbackMethod: 'POST' }).toString()
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      await markEnded(row.id, 'failed');
      return out(false, data?.message || `could not place the call (${res.status})`);
    }
    await query('UPDATE manager_calls SET call_sid = $2 WHERE id = $1', [row.id, data.sid]);
    return out(true, verdict.why, { callId: row.id });
  } catch (e) {
    console.error('manager call back failed', e?.message || e);
    return out(false, e?.message || 'failed');
  }
}

// For greeting(): the opening words of a call back, or null for any other call.
export async function resumeGreetingPH(call) {
  const line = call?.trigger === 'callback' ? call.issues?.resume : null;
  if (!line) return null;
  await query(`UPDATE manager_calls SET issues = COALESCE(issues, '{}'::jsonb) || jsonb_build_object('greeted', $2::text) WHERE id = $1`, [Number(call.id), line]).catch(() => {});
  return line;
}

// For a status callback on the inbound number, which knows only Twilio's call id.
export async function callIdForSidPH(callSid) {
  if (!hasDb() || !callSid) return null;
  const { rows } = await query('SELECT id FROM manager_calls WHERE call_sid = $1 ORDER BY id DESC LIMIT 1', [String(callSid)]);
  return rows[0]?.id || null;
}

// ── 2. Past calls ───────────────────────────────────────────────────────────
async function history(input, ctx) {
  const days = Math.min(90, Math.max(1, Number(input.days) || 14));
  await ensurePhoneSchema();
  const { rows } = await query(
    `SELECT c.id, c.trigger, c.started_at, c.ended_at, c.log, c.actions, d.fault
       FROM manager_calls c LEFT JOIN manager_call_drops d ON d.call_id = c.id
      WHERE c.id <> $1 AND c.turns > 0 AND c.trigger <> 'rehearsal' AND COALESCE(c.caller,'Owner') = $2
        AND c.started_at > now() - ($3::int * interval '1 day')
      ORDER BY c.id DESC LIMIT 40`, [Number(ctx.callId) || 0, ctx.caller || 'Owner', days]);
  const want = text(input.about).toLowerCase().split(/\s+/).filter(Boolean);
  const calls = [];
  for (const r of rows) {
    // Most actions are logged apart from the call, so they are matched by time.
    const logged = await query(
      `SELECT summary FROM manager_actions WHERE via = 'voice' AND at >= $1 AND at <= COALESCE($2::timestamptz, $1::timestamptz + interval '15 minutes') ORDER BY id LIMIT 12`,
      [r.started_at, r.ended_at]).then((x) => x.rows.map((a) => a.summary)).catch(() => []);
    const did = [...(r.actions || []).map((a) => [a.tool, a.key, a.number, a.job, a.driver, a.outcome, a.sku, a.text].filter(Boolean).join(' ')), ...logged];
    const c = {
      when: new Date(r.started_at).toLocaleString('en-CA', { timeZone: 'America/Toronto', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
      by: r.trigger === 'text' ? 'text' : 'phone',
      he_said: said_(r.log).slice(-5).map((s) => clip(s, 140)),
      you_said: replies(r.log).slice(-3).map((s) => clip(s, 200)),
      done: did.slice(-10).map((s) => clip(s, 140)),
      ...(r.fault ? { cut_off: true } : {})
    };
    if (want.length && !want.every((w) => JSON.stringify(c).toLowerCase().includes(w))) continue;
    calls.push(c);
    if (calls.length >= 5) break;
  }
  return { calls, note: calls.length ? 'Only the end of each conversation is kept. It is history: do not redo any of it.' : `Nothing found in the last ${days} days${want.length ? ' about that' : ''}.` };
}

// ── 4 and 5. His preferences ────────────────────────────────────────────────
const PREFS = 'manager_phone_prefs';
export async function phonePrefsPH(caller = 'Owner') {
  return (await getSetting(PREFS, {}))?.[caller] || {};
}
async function setPref(caller, patch) {
  const all = (await getSetting(PREFS, {})) || {};
  await setSetting(PREFS, { ...all, [caller]: { ...all[caller], ...patch } });
}

export const DRIVING_PROMPT = `DRIVING MODE IS ON. He is at the wheel.
- Answer in ONE sentence, under fifteen words. At most one yes-or-no question.
- No lists. One rounded number at most. No codes, SKUs or phone numbers unless he asks.
- Never ask him to look at, read, type or open anything.
- Anything longer: offer to text it for when he is parked.
- A read-back before an action is still said in full, once. If it is long or about money, offer to do it when he has stopped.`;

export const TAMIL_PROMPT = `HE ASKED FOR TAMIL. Answer in plain spoken Tamil, keeping names, numbers and product words in English.
The phone may write his words in Tamil script. If what you hear is nonsense, ask him in one short Tamil line to say it again. Never guess at it, and never act on it. If he asks for English, save it with phone_option language en.`;

// What the phone listens and speaks in. Empty for English, so English calls are unchanged.
// Twilio's default speech model takes ta-IN; its enhanced and phone_call models do not,
// so no speechModel is ever set with it.
export async function speechForPH(caller = 'Owner') {
  const p = await phonePrefsPH(caller).catch(() => ({}));
  return p.language === 'ta' ? { language: 'ta-IN', speak: 'ta' } : {};
}

export function promptForPrefsPH(prefs = {}) {
  return [prefs.language === 'ta' ? TAMIL_PROMPT : '', prefs.driving ? DRIVING_PROMPT : ''].filter(Boolean).join('\n\n');
}
// For managerTurn's system text. Empty when he has asked for nothing.
export async function phonePromptPH(caller = 'Owner') {
  const p = promptForPrefsPH(await phonePrefsPH(caller).catch(() => ({})));
  return p ? `\n\n${p}` : '';
}

// ── 3 and notes: the write tool ─────────────────────────────────────────────
export const MAX_TEXTS_PER_CALL = 5;
const noteOnCall = (callId, entry) => query('UPDATE manager_calls SET actions = actions || $2::jsonb WHERE id = $1',
  [Number(callId), JSON.stringify([{ at: new Date().toISOString(), ...entry }])]);

async function plan(input, ctx) {
  const no = (error) => ({ error });
  const caller = ctx.caller || 'Owner';
  if (input.action === 'language') {
    const v = text(input.value).toLowerCase();
    const lang = ['ta', 'tamil'].includes(v) ? 'ta' : ['en', 'english'].includes(v) ? 'en' : null;
    if (!lang) return no('I can only save English or Tamil.');
    const line = lang === 'ta'
      ? 'saved: I will answer in Tamil, and the phone will listen in Tamil. If this is the live voice, that starts on the next call. It has not been tried on a real call yet. Say English to switch back'
      : 'saved: I will answer in English';
    return { line, run: () => setPref(caller, { language: lang }) };
  }
  if (input.action === 'driving') {
    const v = text(input.value).toLowerCase();
    if (!['on', 'off'].includes(v)) return no('Driving mode on or off?');
    return { line: v === 'on' ? 'driving mode is on until you say otherwise' : 'driving mode is off', run: () => setPref(caller, { driving: v === 'on' }) };
  }
  if (input.action === 'call_note') {
    const body = text(input.text);
    if (body.length < 3) return no('What should the note say?');
    const who = text(input.with_whom).slice(0, 80);
    const note = clip(`${who ? `After the call with ${who}: ` : 'After a call: '}${body}`, 800);
    return {
      line: `written down${who ? `, under your call with ${who}` : ''}`,
      run: () => query('INSERT INTO manager_notes (body, call_id) VALUES ($1, $2)', [note, Number(ctx.callId) || null])
    };
  }
  if (input.action === 'text_me') {
    const call = await callRow(ctx.callId);
    const to = call && await recordedNumber(call);
    if (!to) return no('I do not have your number on this line, so I have sent nothing.');
    if ((call.actions || []).filter((a) => a.tool === 'text_me').length >= MAX_TEXTS_PER_CALL) return no('I have sent enough texts on this call.');
    const given = text(input.text);
    let body = given || replies(call.log).slice(-1)[0] || '';
    if (!body) return no('There is nothing to send yet. Tell me what to put in it.');
    // What the model composed is checked against what it was actually given.
    if (given && unverifiedFigures(given, [JSON.stringify(call.log || []), JSON.stringify(call.issues || {})]).length) {
      body = `${clip(body, 1300)}\n(I could not match every figure here to the records. Check before acting.)`;
    }
    body = clip(body, 1400);
    return {
      line: 'texted it to your phone',
      body,
      run: async () => {
        const r = await (ctx.send || sendSms)({ to, body });
        if (!r?.ok) throw new Error(`The text did not go (${r?.reason || r?.error || 'send failed'}).`);
        await noteOnCall(ctx.callId, { tool: 'text_me' });
      }
    };
  }
  return no('Unknown option.');
}

export async function readBackPH(name, input = {}) {
  if (name === 'call_history') return 'look through our recent calls';
  const a = input.action;
  if (a === 'text_me') return 'text the list to your own phone';
  if (a === 'language') return `answer you in ${/^ta/i.test(text(input.value)) ? 'Tamil' : 'English'} from now on`;
  if (a === 'driving') return `switch driving mode ${text(input.value).toLowerCase() === 'off' ? 'off' : 'on'}`;
  return `write down your note${input.with_whom ? ` about ${text(input.with_whom)}` : ''}`;
}

export async function runToolPH(name, input = {}, ctx = {}, said = async () => {}) {
  if (isStaffCallerPH(ctx.caller)) return { error: 'That is only for the owner\'s line.' };
  if (!hasDb()) return { error: 'There is no database here.' };
  try {
    if (name === 'call_history') return await history(input, ctx);
    if (name !== 'phone_option') return { error: 'Unknown tool.' };
    const p = await plan(input, ctx);
    if (p.error) return { error: p.error };
    if (ctx.dry) return { ok: true, said: `practice only, nothing sent or saved: ${p.line}` };
    await p.run();
    await said(ctx.callId, ctx.dept, name, p.line, { option: input.action });
    return { ok: true, said: p.line };
  } catch (e) {
    return { error: e?.message || 'That did not work.' };
  }
}

// ── 6. Staff callers: read only, and OFF unless switched on ─────────────────
// Caller ID can be faked, so even switched on a staff line can only READ a short
// list, with money removed. A number in MANAGER_CALLERS is never "staff".
// MANAGER_STAFF_VOICE=on  MANAGER_STAFF_CALLERS="Name:4165550102:delivery"
export const STAFF_ROLES = {
  delivery: ['delivery_board', 'stop_details', 'late_stops', 'list_drivers', 'unit_location'],
  floor: ['unit_location']
};
export const staffVoiceOn = (env = process.env) => env.MANAGER_STAFF_VOICE === 'on';
export const isStaffCallerPH = (caller) => String(caller || '').startsWith('staff:');

function staffList(env) {
  return String(env.MANAGER_STAFF_CALLERS || '').split(',').map((part) => {
    const [name, number, role] = part.split(':').map(text);
    return name && tail(number).length === 10 && Object.hasOwn(STAFF_ROLES, role) ? { name, number: tail(number), role, caller: `staff:${name}` } : null;
  }).filter(Boolean);
}
export function staffCallerFor(from, env = process.env) {
  if (!staffVoiceOn(env)) return null;
  const t = tail(from);
  if (t.length !== 10 || callers(env).some((c) => c.number === t)) return null;
  return staffList(env).find((s) => s.number === t) || null;
}
// null = allowed (or not a staff call); otherwise why not. Fails closed.
export function staffRefusalPH(caller, tool, env = process.env) {
  if (!isStaffCallerPH(caller)) return null;
  const who = staffVoiceOn(env) && staffList(env).find((s) => s.caller === caller);
  if (!who) return 'Staff calling is switched off.';
  return tool === 'end_call' || STAFF_ROLES[who.role].includes(tool) ? null : 'I cannot do that on a staff line. Ask the office.';
}
export const staffToolsPH = (caller, allTools = [], env = process.env) =>
  (isStaffCallerPH(caller) ? allTools.filter((t) => !staffRefusalPH(caller, t.name, env)) : []);

const MONEY_KEY = /charge|pay|cost|price|amount|balance|owing|total|revenue|margin|profit/i;
export function scrubForStaffPH(v) {
  if (Array.isArray(v)) return v.map(scrubForStaffPH);
  if (typeof v === 'string') return v.replace(/\$\s?\d[\d,]*(\.\d+)?/g, '(amount)');
  if (!v || typeof v !== 'object' || v instanceof Date) return v;
  return Object.fromEntries(Object.entries(v).filter(([k]) => !MONEY_KEY.test(k)).map(([k, x]) => [k, scrubForStaffPH(x)]));
}
