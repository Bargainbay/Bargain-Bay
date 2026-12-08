// What lets him trust it: undo, a voice PIN for money, records vs judgement,
// stale data, last known figures, slow or broken calls, what it learned, what it
// keeps getting wrong, the day read back, and a test of its own phone line.
//
// Most of this is HOOKS around runTool and managerTurn, so it holds whatever the
// model says. Every hook fails quietly except the PIN, which fails closed.
//
// Only leaf modules are imported here. Everything that leads back to
// manager-tools or manager-auto-rules is imported when it is used.
import crypto from 'node:crypto';
import { query, hasDb } from './db';
import { getSetting, getSettingStrict, setSetting } from './settings';
import { outbound } from './environment';
import { torontoToday, SERVICE_EMAIL } from './constants';
import { callers } from './manager-policy';
import { toE164 } from './manager-rules';
import { REHEARSAL_READS } from './manager-rehearsal-rules';
import { RULES_DEPT, TEAM_RULES_DEPT } from './manager-charter-text';

const BY = 'Manager (AI)';
const BY_EMAIL = 'manager@bargainbay.ca';
const text = (v) => String(v ?? '').trim();
const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 3)}...` : String(s));
const tail = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const plural = (k, one, many) => `${k} ${k === 1 ? one : (many || `${one}s`)}`;
const words = (s) => String(s || '').replace(/_/g, ' ');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const isStaffLine = (caller) => String(caller || '').startsWith('staff:');
const live = (call) => !!call && call.trigger !== 'rehearsal' && !isStaffLine(call.caller) && hasDb();
const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`
    : JSON.stringify(v ?? null));
const quiet = async (label, fn, fallback = null) => {
  try { return await fn(); } catch (e) { console.error(`manager trust: ${label}`, e?.message || e); return fallback; }
};
const ago = (ms) => {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 90) return `${plural(Math.max(1, m), 'minute')} old`;
  const h = Math.round(m / 60);
  return h < 48 ? `${plural(h, 'hour')} old` : `${plural(Math.round(h / 24), 'day')} old`;
};

// ── Storage. Mirrors migration 0110. Not memoised. ──────────────────────────
export async function ensureTrustSchema() {
  if (!hasDb()) return;
  await query(`
    CREATE TABLE IF NOT EXISTS manager_undo (
      id serial PRIMARY KEY, call_id int, caller text NOT NULL DEFAULT 'Owner', tool text NOT NULL,
      summary text NOT NULL, undo jsonb, why_not text,
      at timestamptz NOT NULL DEFAULT now(), undone_at timestamptz);
    CREATE TABLE IF NOT EXISTS manager_turn_times (
      id serial PRIMARY KEY, call_id int, ms int NOT NULL DEFAULT 0, failed boolean NOT NULL DEFAULT false,
      at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_tool_misses (
      id serial PRIMARY KEY, call_id int, tool text NOT NULL, why text, at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_corrections (
      id serial PRIMARY KEY, call_id int, words text NOT NULL, saved boolean NOT NULL DEFAULT false,
      at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_pin_tries (
      id serial PRIMARY KEY, call_id int, ok boolean NOT NULL, at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_pin_calls (
      call_id int PRIMARY KEY, asked_at timestamptz, verified_at timestamptz);
    CREATE TABLE IF NOT EXISTS manager_last_known (
      key text PRIMARY KEY, tool text NOT NULL, result jsonb NOT NULL, at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_line_tests (
      day date PRIMARY KEY, call_sid text, status text NOT NULL, detail text, reached_at timestamptz,
      at timestamptz NOT NULL DEFAULT now());
  `);
}
// Creates the tables only when a statement finds one missing.
async function q(sql, params) {
  try { return await query(sql, params); } catch (e) {
    if (!/manager_(undo|turn_times|tool_misses|corrections|pin_tries|pin_calls|last_known|line_tests).*does not exist/i.test(e?.message || '')) throw e;
    await ensureTrustSchema();
    return query(sql, params);
  }
}
const rows = async (sql, params) => (await q(sql, params)).rows;
const soft = (sql, params) => quiet('read', () => rows(sql, params), []);

// Tools that only read. Anything else that says ok has done something.
const READS = new Set([...REHEARSAL_READS, 'trust_check', 'preview_auto_job']);
const NOT_ACTIONS = new Set(['end_call', 'switch_department', 'trust_act', 'trust_check']);

// ═══ 8. A PIN for money ══════════════════════════════════════════════════════
export const PIN_SETTING = 'manager_voice_pin';
export const PIN_MINUTES = 10;
export const PIN_TRIES_PER_CALL = 3;
export const PIN_TRIES_PER_DAY = 5;

const MONEY_TOOLS = new Set([
  'set_list_price', 'set_reseller_price', 'back_to_tracker_price', 'set_stop_charge', 'set_stop_pay', 'mark_invoice_paid',
  'record_payment', 'match_flagged_payment', 'edit_tracker_price_cell', 'void_invoice', 'refund_invoice', 'apply_discount',
  'issue_store_credit', 'apply_store_credit', 'convert_quote', 'raise_invoice', 'change_invoice_price', 'add_invoice_service',
  'swap_invoice_unit', 'set_payment_plan', 'cancel_order_credit', 'create_discount_code', 'set_coupon_active', 'make_package',
  'record_gas', 'add_recurring_cost', 'bill_client', 'mark_supplier_bill_paid', 'record_affiliate_payout', 'sort_bank_line',
  'record_cash_deposit', 'confirm_door_money', 'reject_door_money', 'approve_fill_requests', 'decide_approval', 'fix_shift'
]);
export function isMoneyActionTR(name, input = {}) {
  if (name === 'resolve_invoice') return input.outcome === 'paid';
  if (name === 'money_act') return input.action === 'confirm_match';
  return MONEY_TOOLS.has(name);
}

const hashPin = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
export async function setVoicePinTR(pin) {
  if (!/^\d{4,8}$/.test(text(pin))) return { error: 'A PIN is four to eight digits.' };
  const salt = crypto.randomBytes(16).toString('hex');
  await setSetting(PIN_SETTING, { salt, hash: hashPin(text(pin), salt) });
  return { ok: true };
}
export const clearVoicePinTR = () => setSetting(PIN_SETTING, null);

// null = no PIN is set, so nothing changes. { broken } = cannot tell: refuse.
export async function pinConfigTR(env = process.env) {
  const fromEnv = text(env.MANAGER_VOICE_PIN);
  if (fromEnv) return /^\d{4,8}$/.test(fromEnv) ? { env: fromEnv } : { broken: 'MANAGER_VOICE_PIN is not four to eight digits' };
  if (!hasDb()) return null;
  try {
    const saved = await getSettingStrict(PIN_SETTING, null);
    return saved?.hash && saved?.salt ? { hash: saved.hash, salt: saved.salt } : null;
  } catch { return { broken: 'I could not check whether a PIN is set' }; }
}
function pinMatches(cfg, pin) {
  const [a, b] = cfg.env
    ? [crypto.createHash('sha256').update(String(pin)).digest(), crypto.createHash('sha256').update(cfg.env).digest()]
    : [Buffer.from(hashPin(pin, cfg.salt), 'hex'), Buffer.from(cfg.hash, 'hex')];
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
async function wrongTries(callId) {
  const [r] = await rows(`SELECT count(*)::int AS day, count(*) FILTER (WHERE call_id = $1)::int AS call
     FROM manager_pin_tries WHERE NOT ok AND at > now() - interval '24 hours'`, [Number(callId) || 0]);
  return r;
}
const lockedOut = (w) => w.call >= PIN_TRIES_PER_CALL || w.day >= PIN_TRIES_PER_DAY;
const LOCKED = 'Too many wrong PINs, so I will not do money actions by phone for now. Nothing was changed. Do it on the screen.';

/**
 * Between his yes and the action. null = go ahead. Anything else is the tool's
 * answer, and the proposal must be left pending so it runs after the PIN.
 */
export async function pinGateTR(call, name, input = {}, { env = process.env } = {}) {
  if (!call || call.trigger === 'rehearsal' || !isMoneyActionTR(name, input)) return null;
  const cfg = await pinConfigTR(env);
  if (!cfg) return null;
  if (cfg.broken) return { error: `${cfg.broken}, so I have not done it.`, needs_pin: true };
  try {
    if (lockedOut(await wrongTries(call.id))) return { error: LOCKED, needs_pin: true };
    const [s] = await rows(`SELECT verified_at > now() - ($2::int * interval '1 minute') AS ok FROM manager_pin_calls WHERE call_id = $1`, [call.id, PIN_MINUTES]);
    if (s?.ok) return null;
    await q(`INSERT INTO manager_pin_calls (call_id, asked_at) VALUES ($1, now())
             ON CONFLICT (call_id) DO UPDATE SET asked_at = now()`, [call.id]);
  } catch (e) {
    console.error('manager pin check failed', e?.message || e);
    return { error: 'I could not check your PIN, so I have not done it.', needs_pin: true };
  }
  return {
    needs_pin: true,
    error: 'I need your PIN before I do that. Say it one digit at a time.',
    instruction: 'Ask for his PIN and stop. Never repeat or guess digits. Once he is verified, call this same tool again with the same arguments.'
  };
}

const DIGIT = { zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
const D = `(?:\\d|${Object.keys(DIGIT).join('|')})(?![a-z])`;
const RUN = new RegExp(`(?<![a-z0-9])${D}(?:[\\s,.\\-]*${D})*`, 'gi');
export const digitRunsTR = (s) => [...String(s || '').matchAll(RUN)]
  .map((m) => ({ raw: m[0], digits: m[0].toLowerCase().replace(/zero|oh|one|two|three|four|five|six|seven|eight|nine/g, (w) => DIGIT[w]).replace(/\D/g, '') }))
  .filter((r) => r.digits.length >= 4 && r.digits.length <= 8);

/**
 * What he just said, BEFORE the model sees it. A PIN is checked here and cut out,
 * so it never reaches the model or the call log.
 */
export async function hearPinTR(callId, heard, { env = process.env } = {}) {
  const said = String(heard || '');
  const same = { heard: said, note: null };
  const runs = digitRunsTR(said);
  if (!runs.length || !hasDb()) return same;
  const cfg = await pinConfigTR(env);
  if (!cfg || cfg.broken) return same;
  const cut = (list) => list.reduce((s, r) => s.split(r.raw).join('(PIN)'), said);
  return quiet('pin', async () => {
    const [s] = await rows(`SELECT asked_at > now() - interval '5 minutes' AS asked FROM manager_pin_calls WHERE call_id = $1`, [Number(callId)]);
    const other = runs.reduce((t, r) => t.split(r.raw).join(' '), said).split(/\s+/).filter((w) => /[a-z]/i.test(w));
    const isTry = /\b(pin|passcode)\b/i.test(said) || (s?.asked && other.length <= 6);
    if (!isTry) {
      const slipped = cfg.env ? runs.filter((r) => r.digits === cfg.env) : [];
      return slipped.length ? { heard: cut(slipped), note: null } : same;
    }
    const out = cut(runs);
    if (lockedOut(await wrongTries(callId))) return { heard: out, note: LOCKED };
    const ok = pinMatches(cfg, runs[runs.length - 1].digits);
    await q('INSERT INTO manager_pin_tries (call_id, ok) VALUES ($1, $2)', [Number(callId), ok]);
    if (ok) {
      await q(`INSERT INTO manager_pin_calls (call_id, verified_at) VALUES ($1, now())
               ON CONFLICT (call_id) DO UPDATE SET verified_at = now(), asked_at = NULL`, [Number(callId)]);
      return { heard: out, note: 'His PIN was correct. If an action he already agreed to is waiting, call that tool again with the same arguments now.' };
    }
    const w = await wrongTries(callId);
    const left = Math.max(0, Math.min(PIN_TRIES_PER_CALL - w.call, PIN_TRIES_PER_DAY - w.day));
    return { heard: out, note: left ? `That PIN was wrong. ${plural(left, 'try', 'tries')} left. Say so and ask again.` : LOCKED };
  }, { heard: cut(runs), note: 'I could not check that PIN.' });
}

// ═══ 9 and 10. How old it is, and the last good answer ═══════════════════════
const SOURCES = [
  { key: 'stock', label: 'The website stock', hours: 26, tools: ['find_unit', 'stale_stock', 'aging_plan', 'stock_insight', 'buying_insight', 'business_snapshot'],
    read: async () => (await query('SELECT max(synced_at) AS at FROM products WHERE active')).rows[0]?.at },
  { key: 'bank', label: 'The bank feed', hours: 6, beat: 'bank-refresh', tools: ['cash_forecast', 'bank_lines_to_sort', 'money_insight', 'money_work'] },
  { key: 'payments', label: 'E-transfer matching', hours: 3, beat: 'manager-payments', tools: ['payments_to_review', 'unbacked_payments', 'find_invoice', 'next_overdue_invoice', 'find_overdue_invoice'] },
  { key: 'leads', label: 'The Facebook lead pull', hours: 4, beat: 'meta-leads', tools: ['waiting_leads'] },
  { key: 'vans', label: 'The van tracker', hours: 9, beat: 'tracker', tools: ['where_are_vans'] }
];
// Only what is KNOWN to be old. No record of a run is unknown, not stale.
export async function freshnessTR({ now = new Date() } = {}) {
  const out = [];
  if (!hasDb()) return out;
  for (const s of SOURCES) {
    await quiet(`freshness ${s.key}`, async () => {
      const at = s.read ? await s.read()
        : (await query('SELECT last_ok_at FROM cron_heartbeats WHERE name = $1', [s.beat])).rows[0]?.last_ok_at;
      if (!at) return;
      const age = now.getTime() - new Date(at).getTime();
      if (age > s.hours * 3600_000) out.push({ key: s.key, label: s.label, age: ago(age), line: `${s.label} is ${ago(age)}`, tools: s.tools });
    });
  }
  return out;
}

const memory = new Map();
export const __forgetTR = () => memory.clear();
export const KEEP_DAYS = 7;
const OUTAGE = /could not (work that out|read|reach|check|load)|cannot reach|can't reach|did not (work|answer|respond)|unavailable|timed? ?out|fetch failed|ECONN|ENOTFOUND|connection|quota|\b50[0234]\b/i;

async function remember(key, tool, result) {
  const json = JSON.stringify(result);
  if (json.length > 20000) return;
  if (memory.size > 100) memory.delete(memory.keys().next().value);
  memory.set(key, { result: JSON.parse(json), at: Date.now() });
  await quiet('remember', () => q(`INSERT INTO manager_last_known (key, tool, result) VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (key) DO UPDATE SET result = $3::jsonb, at = now()`, [key, tool, json]));
}
async function recall(key, now) {
  let hit = await quiet('recall', async () => {
    const [r] = await rows('SELECT result, at FROM manager_last_known WHERE key = $1', [key]);
    return r ? { result: r.result, at: new Date(r.at).getTime() } : null;
  });
  hit = hit || memory.get(key);
  if (!hit || now - hit.at > KEEP_DAYS * 86400_000) return null;
  return {
    ...hit.result, last_known: true, as_of: new Date(hit.at).toISOString(), how_old: ago(now - hit.at),
    instruction: `That system did not answer. Say FIRST that these are the last figures you had, ${ago(now - hit.at)}, not live. Do not act on them.`
  };
}

/** Round every lookup. Writes and staff lines go straight through. */
export async function trustReadTR(call, name, input, run, { now = new Date() } = {}) {
  if (!live(call) || !READS.has(name) || ['switch_department', 'call_history', 'trust_check'].includes(name)) return run();
  const key = `${name}:${stable(input || {})}`;
  let out;
  try { out = await run(); } catch (e) {
    const old = await recall(key, now.getTime());
    if (old) return old;
    throw e;
  }
  if (out?.error) return (OUTAGE.test(out.error) && await recall(key, now.getTime())) || out;
  if (!out || typeof out !== 'object' || Array.isArray(out)) return out;
  if (!out.missing?.length) await remember(key, name, out);
  const stale = (await freshnessTR({ now })).filter((s) => s.tools.includes(name));
  return stale.length ? { ...out, data_warning: `${stale.map((s) => s.line).join('. ')}. Say that before the answer.` } : out;
}

// ═══ 3. Records, or its own judgement ════════════════════════════════════════
const MARKED = /\bfrom (the |our )?records?\b|\bmy (own )?(judge?ment|opinion|guess)\b/i;
const OPINION = /\b(i'?d\b|i would|i think|i reckon|i suggest|i recommend|you should|we should|my pick|probably|likely|looks like|i guess|better to|worth (it|doing|a))/i;

/**
 * The words to add after an answer. `messages` is THIS turn's new messages. It
 * only says "from the records" when a lookup really ran and every figure matched.
 */
export function sourceTagTR({ say = '', messages = [], unmatched = 0 } = {}) {
  const uses = new Map();
  const results = [];
  for (const m of messages) {
    if (!Array.isArray(m.content)) continue;
    for (const c of m.content) {
      if (c.type === 'tool_use') uses.set(c.id, c.name);
      if (c.type === 'tool_result') {
        let body = {};
        try { body = JSON.parse(c.content); } catch { /* not ours */ }
        results.push({ name: uses.get(c.tool_use_id), body: body || {} });
      }
    }
  }
  if (!text(say) || results.some((r) => r.body.needs_confirmation || r.body.needs_pin)) return '';
  const extra = [];
  const old = results.find((r) => r.body.last_known);
  if (old && !/last figures|not live|\bold\b/i.test(say)) extra.push(`Those are the last figures I had, ${old.body.how_old}, not live.`);
  const stale = results.find((r) => r.body.data_warning);
  if (stale && !/\b(old|stale|out of date)\b/i.test(say)) extra.push(`Careful: ${String(stale.body.data_warning).replace(/ Say that before the answer\.$/, '')}`);
  if (!MARKED.test(say)) {
    const looked = !unmatched && results.some((r) => READS.has(r.name) && r.name !== 'switch_department' && !r.body.error && !r.body.last_known);
    const opinion = OPINION.test(say);
    if (looked && opinion) extra.push('The facts are from the records; the advice is my judgement.');
    // Only after a figure: tagging every short answer gets old fast.
    else if (looked && /\d/.test(say)) extra.push('That is from the records.');
    else if (opinion) extra.push('That is my judgement.');
  }
  return extra.join(' ');
}

// ═══ 2. Slow, or cut out ═════════════════════════════════════════════════════
export const SLOW_MS = 8000;
export async function noteTurnTR(callId, { ms = 0, failed = false, trigger = null } = {}) {
  if (!hasDb() || ['rehearsal', 'text'].includes(trigger)) return;
  await quiet('turn time', () => q('INSERT INTO manager_turn_times (call_id, ms, failed) VALUES ($1, $2, $3)', [Number(callId), Math.round(ms) || 0, !!failed]));
}
export async function callTroubleTR({ days = 7, callId = null, now = new Date() } = {}) {
  const since = new Date(now.getTime() - days * 86400_000).toISOString();
  const one = callId ? ' AND call_id = $3' : '';
  const p = callId ? [since, SLOW_MS, Number(callId)] : [since, SLOW_MS];
  const [t] = await soft(`SELECT count(*)::int AS turns, count(*) FILTER (WHERE ms > $2)::int AS slow,
      COALESCE(max(ms),0)::int AS longest, count(*) FILTER (WHERE failed)::int AS failed
      FROM manager_turn_times WHERE at >= $1${one}`, p);
  const cut = await soft(`SELECT call_id, fault FROM manager_call_drops WHERE created_at >= $1${callId ? ' AND call_id = $2' : ''}`,
    callId ? [since, Number(callId)] : [since]);
  const dead = await soft(`SELECT id FROM manager_calls WHERE status = 'failed' AND trigger NOT IN ('text','rehearsal') AND started_at >= $1${callId ? ' AND id = $2' : ''}`,
    callId ? [since, Number(callId)] : [since]);
  return { turns: t?.turns || 0, slow: t?.slow || 0, longestSeconds: Math.round((t?.longest || 0) / 1000), lostAnswers: t?.failed || 0, cutOff: cut.length, callsFailed: dead.length, reasons: [...new Set(cut.map((c) => c.fault).filter(Boolean))].slice(0, 3) };
}
function troubleLines(t) {
  return [
    t.slow ? `${plural(t.slow, 'answer')} took over ${SLOW_MS / 1000} seconds, the longest ${t.longestSeconds}` : '',
    t.lostAnswers ? `I lost ${plural(t.lostAnswers, 'answer')} to the model failing` : '',
    t.cutOff ? `${plural(t.cutOff, 'call')} cut out${t.reasons.length ? ` (${t.reasons.join('; ')})` : ''}` : '',
    t.callsFailed ? `${plural(t.callsFailed, 'call')} failed to connect` : ''
  ].filter(Boolean);
}

// ═══ 6. Corrections ══════════════════════════════════════════════════════════
const CORRECTION = /\b(that'?s (wrong|not right|not what i)|you('re| are| got it| got that) wrong|wrong (one|number|name|guy|person)|not what i (said|asked|meant)|i (already )?told you|stop (saying|doing|telling|calling|reading|asking)|don'?t (say|do|tell|call|ring|read|ask)\b.{0,60}\b(again|any ?more)|from now on|never (say|do) that)\b/i;
export const isCorrectionTR = (s) => CORRECTION.test(String(s || ''));
export async function noteCorrectionTR(call, heard) {
  if (!live(call) || !isCorrectionTR(heard)) return null;
  await quiet('correction', () => q('INSERT INTO manager_corrections (call_id, words) VALUES ($1, $2)', [call.id, clip(text(heard), 300)]));
  return 'He is correcting you. Own it in a few words and fix it. If it should stick, call remember_rule.';
}

// ═══ 4. Undo ═════════════════════════════════════════════════════════════════
export const UNDO_HOURS = 24;
const jobRow = async (number) => (await query(
  `SELECT id, job_number, driver_id, driver2_id, job_date::text AS job_date, seq, status,
          left(window_start::text, 5) AS window_start, left(window_end::text, 5) AS window_end
     FROM jobs WHERE upper(job_number) = upper($1)`, [text(number)])).rows[0] || null;
const JOB_FIELDS = {
  assign_stop: ['driver_id', 'driver2_id', 'job_date'],
  move_stop_day: ['driver_id', 'driver2_id', 'job_date'],
  set_stop_window: ['window_start', 'window_end']
};
const maxId = async (table) => Number((await query(`SELECT COALESCE(max(id), 0) AS id FROM ${table}`)).rows[0].id);
const spotsOf = async (skus) => {
  const { currentLocations } = await import('./locations');
  const here = await currentLocations(skus);
  return new Map([...here].map(([sku, v]) => [String(sku).toUpperCase(), v.code]));
};

/** What things looked like before. Call it just before the tool runs. */
export async function beforeActionTR(call, name, input = {}) {
  if (!live(call) || READS.has(name)) return null;
  return quiet(`before ${name}`, async () => {
    if (JOB_FIELDS[name]) return { job: await jobRow(input.job_number) };
    if (name === 'set_stop_charge' || name === 'set_stop_pay') {
      const column = name === 'set_stop_charge' ? 'charge_amount' : 'pay_amount';
      return { was: (await query(`SELECT ${column} AS v FROM jobs WHERE upper(job_number) = upper($1)`, [text(input.job_number)])).rows[0]?.v ?? null };
    }
    if (name === 'add_note' || (name === 'phone_option' && input.action === 'call_note')) return { note: await maxId('manager_notes') };
    if (name === 'phone_option') return { prefs: (await getSetting('manager_phone_prefs', {}))?.[call.caller || 'Owner'] || {} };
    if (name === 'snooze_issue' || name === 'mark_handled') return { was: (await getSetting('manager_snoozes', {}))?.[input.key] ?? null };
    if (name === 'add_followup') return { task: await maxId('customer_tasks') };
    if (name === 'hold_unit') return { action: await quiet('actions', () => maxId('manager_actions'), 0) };
    if (name === 'move_unit') return { spots: await spotsOf(input.skus || []) };
    if (name === 'set_auto_job') return { on: (await (await import('./manager-auto')).autoState())[input.job]?.on };
    return null;
  });
}

const cannot = (why) => ({ why_not: why });
async function howToUndo(call, name, input, out, snap) {
  if (isMoneyActionTR(name, input)) {
    const was = (name === 'set_stop_charge' || name === 'set_stop_pay') && snap?.was != null ? ` It was $${Number(snap.was)} before.` : '';
    return cannot(`That one is money or pricing, and I never reverse those myself.${was} Tell me exactly what you want it to be, or fix it on the screen.`);
  }
  if (JOB_FIELDS[name]) {
    const was = snap?.job; const is = was && await jobRow(was.job_number);
    if (!was || !is) return cannot('I did not keep how that stop looked before.');
    if (JOB_FIELDS[name].every((f) => was[f] === is[f])) return cannot('Nothing on that stop actually changed.');
    return { undo: { kind: 'job', fields: JOB_FIELDS[name], was, is }, how: `put ${was.job_number} back the way it was` };
  }
  if (name === 'add_note' || (name === 'phone_option' && input.action === 'call_note')) {
    const made = (await query('SELECT id FROM manager_notes WHERE id > $1 AND call_id = $2', [snap?.note ?? 2147483647, call.id])).rows;
    return made.length === 1 ? { undo: { kind: 'note', id: made[0].id }, how: 'take that note off the list' } : cannot('I cannot tell which note that was.');
  }
  if (name === 'phone_option') {
    if (!['language', 'driving'].includes(input.action) || !snap) return cannot('A text that has gone cannot be called back.');
    return { undo: { kind: 'prefs', caller: call.caller || 'Owner', was: snap.prefs }, how: `put your ${input.action} setting back` };
  }
  if (name === 'snooze_issue' || name === 'mark_handled') {
    if (input.key === 'biz-payments-review') return cannot('Clearing the flagged e-transfers cannot be reversed. No money moved.');
    const is = (await getSetting('manager_snoozes', {}))?.[input.key] ?? null;
    return { undo: { kind: 'snooze', key: input.key, was: snap?.was ?? null, is }, how: 'put that back on my list' };
  }
  if (name === 'remember_rule') {
    const rule = String(out.said).replace(/^Saved as a rule: /, '');
    return { undo: { kind: 'rule', dept: input.for_team === true ? TEAM_RULES_DEPT : RULES_DEPT, rule }, how: `forget the rule "${clip(rule, 120)}"` };
  }
  if (name === 'assign_task' && out.id) {
    return { undo: { kind: 'task', id: out.id }, how: `drop task ${out.id}${out.texted ? '. They were already texted, and I will not text them again, so tell them' : ''}` };
  }
  if (name === 'add_followup') {
    const made = (await query('SELECT id FROM customer_tasks WHERE id > $1 AND created_by = $2 AND done_at IS NULL', [snap?.task ?? 2147483647, BY_EMAIL])).rows;
    return made.length === 1 ? { undo: { kind: 'follow_up', id: made[0].id }, how: 'close that follow-up as a mistake' } : cannot('I cannot tell which follow-up that was.');
  }
  if (name === 'hold_unit') {
    const sku = (await query(`SELECT detail->>'sku' AS sku FROM manager_actions WHERE id > $1 AND kind = 'hold_unit' ORDER BY id DESC LIMIT 1`, [snap?.action ?? 2147483647])).rows[0]?.sku;
    return sku ? { undo: { kind: 'hold', sku }, how: `take the hold off ${sku}` } : cannot('I cannot tell which unit I held.');
  }
  if (name === 'move_unit') {
    const moves = (input.skus || []).map((s) => ({ sku: text(s), was: snap?.spots?.get(text(s).toUpperCase()) || null, is: text(input.code) }));
    if (!moves.length || moves.some((m) => !m.was)) return cannot('I had no earlier spot recorded for it, so there is nowhere honest to put it back.');
    return { undo: { kind: 'move', moves }, how: `record ${moves.map((m) => `${m.sku} back in ${m.was}`).join(', ')}` };
  }
  if (name === 'set_auto_job') {
    if (snap?.on === undefined) return cannot('I did not keep how that switch was.');
    const job = (await (await import('./manager-auto')).autoState())[input.job];
    if (snap.on && job?.audience === 'customer') return cannot('That would start messages to customers again. Tell me to switch it on if you want that.');
    return { undo: { kind: 'auto', job: input.job, was: snap.on }, how: `switch ${job?.label || input.job} back ${snap.on ? 'on' : 'off'}` };
  }
  if (/text|send|email|call_customer|message|publish|resend|billing|request_|warranty/.test(name)) return cannot('It has already gone out, and a message cannot be called back.');
  return cannot(`I have no safe way to reverse ${words(name)} from the phone.`);
}

const isQuestion = (e) => /\?\s*$|^I cannot do that yet|I cannot find|I do not have|Which one/i.test(String(e));
export async function noteToolMissTR(callId, tool, why) {
  if (!hasDb()) return;
  await quiet('miss', () => q('INSERT INTO manager_tool_misses (call_id, tool, why) VALUES ($1, $2, $3)', [Number(callId) || null, tool, clip(text(why), 300)]));
}

/** After the tool ran: keep what it did, and how (or why not) to reverse it. */
export async function afterActionTR(call, name, input = {}, out, snap = null) {
  if (!live(call) || !out) return;
  await quiet(`after ${name}`, async () => {
    if (out.error) {
      if (!out.needs_pin && !out.needs_confirmation && !isQuestion(out.error)) await noteToolMissTR(call.id, name, out.error);
      return;
    }
    if (!out.ok || !out.said || READS.has(name) || NOT_ACTIONS.has(name)) return;
    if (name === 'remember_rule') await q('UPDATE manager_corrections SET saved = true WHERE call_id = $1', [call.id]);
    const how = await quiet(`undo plan ${name}`, () => howToUndo(call, name, input, out, snap), cannot('I could not work out how to reverse it.'));
    const generic = /^(done|written down|that follow-up is done)\b/i.test(out.said) || ['snooze_issue', 'mark_handled', 'add_note'].includes(name);
    const about = input.key || input.text || input.job_number || '';
    await q('INSERT INTO manager_undo (call_id, caller, tool, summary, undo, why_not) VALUES ($1,$2,$3,$4,$5::jsonb,$6)',
      [call.id, call.caller || 'Owner', name, clip(generic ? `${words(name)}${about ? ` ${about}` : ''}: ${out.said}` : out.said, 400),
        how.undo ? JSON.stringify({ ...how.undo, how: how.how }) : null, how.why_not || null]);
  });
}

const lastAction = async (caller) => (await soft(
  `SELECT *, at > now() - ($2::int * interval '1 hour') AS recent FROM manager_undo WHERE caller = $1 ORDER BY id DESC LIMIT 1`, [caller, UNDO_HOURS]))[0] || null;

async function undoable(id, caller) {
  const [row] = await soft('SELECT * FROM manager_undo WHERE id = $1 AND caller = $2', [Number(id) || 0, caller]);
  const last = await lastAction(caller);
  if (!row || !last) return { error: 'I have nothing of mine to undo with that number.' };
  if (row.id !== last.id) return { error: `That is not the last thing I did. The last was: ${last.summary}.` };
  if (row.undone_at) return { error: 'That has already been undone.' };
  if (!last.recent) return { error: `That was more than ${UNDO_HOURS} hours ago, so I will not reverse it blind.` };
  if (!row.undo) return { error: `I cannot undo "${row.summary}". ${row.why_not}` };
  return { row };
}

const MOVED_ON = 'It has been changed since I did it, so I have left it alone.';
const REVERSE = {
  async job({ fields, was, is }) {
    const now = await jobRow(was.job_number);
    if (!now || fields.some((f) => now[f] !== is[f])) throw new Error(MOVED_ON);
    const jobs = await import('./jobs');
    if (fields.includes('window_start')) await jobs.updateJob(now.id, { windowStart: was.window_start, windowEnd: was.window_end }, BY);
    else {
      await jobs.assignJob(now.id, { driverId: was.driver_id, driver2Id: was.driver2_id, jobDate: was.job_date, ...(was.seq != null ? { seq: was.seq } : {}) }, BY);
    }
  },
  async note({ id }) {
    const r = await query('UPDATE manager_notes SET done_at = now() WHERE id = $1 AND done_at IS NULL', [id]);
    if (!r.rowCount && !r.affectedRows) throw new Error(MOVED_ON);
  },
  async prefs({ caller, was }) {
    const all = (await getSetting('manager_phone_prefs', {})) || {};
    await setSetting('manager_phone_prefs', { ...all, [caller]: was });
  },
  async snooze({ key, was, is }) {
    const all = { ...(await getSetting('manager_snoozes', {})) };
    if (stable(all[key] ?? null) !== stable(is)) throw new Error(MOVED_ON);
    if (was === null) delete all[key]; else all[key] = was;
    await setSetting('manager_snoozes', all);
  },
  async rule({ dept, rule }) {
    const { getPlaybook, setPlaybook } = await import('./playbook');
    const lines = (await getPlaybook({ dept, fresh: true })).split('\n');
    const at = lines.findIndex((l) => l.startsWith(`- ${rule} (said `));
    if (at < 0) throw new Error(MOVED_ON);
    lines.splice(at, 1);
    await setPlaybook(lines.join('\n'), { dept });
  },
  async task({ id }) {
    const r = await (await import('./manager-chase')).closeTask(id, { status: 'dropped', outcome: 'Undone on the phone' });
    if (r.error) throw new Error(r.error);
  },
  async follow_up({ id }) {
    const r = await (await import('./crm')).completeTask(id, { by: BY_EMAIL, outcome: 'Raised by mistake, undone' });
    if (!r.ok) throw new Error(MOVED_ON);
  },
  async hold({ sku }) { await (await import('./rep-holds')).releaseRepHold(sku, { admin: true }); },
  async move({ moves }) {
    const here = await spotsOf(moves.map((m) => m.sku));
    if (moves.some((m) => String(here.get(m.sku.toUpperCase()) || '').toUpperCase() !== m.is.toUpperCase())) throw new Error(MOVED_ON);
    const { moveUnits } = await import('./locations');
    for (const m of moves) await moveUnits({ skus: [m.sku], code: m.was, by: BY_EMAIL, byName: BY, via: 'manager', note: 'Undone on the phone' });
  },
  async auto({ job, was }) {
    const r = await (await import('./manager-auto')).setAutoJob(job, was);
    if (r.error) throw new Error(r.error);
  }
};

// ═══ 5, 6, 7. The reports ════════════════════════════════════════════════════
export async function changesTR({ day = torontoToday() } = {}) {
  const mine = await soft(`SELECT summary, undone_at, at FROM manager_undo WHERE (at AT TIME ZONE 'America/Toronto')::date = $1::date ORDER BY id`, [day]);
  const auto = await soft(`SELECT summary, at FROM manager_actions WHERE via = 'auto' AND (at AT TIME ZONE 'America/Toronto')::date = $1::date ORDER BY id`, [day]);
  const list = [
    ...mine.map((r) => ({ at: r.at, line: `${r.summary}${r.undone_at ? ' (undone)' : ''}` })),
    ...auto.map((r) => ({ at: r.at, line: `on my own: ${r.summary}` }))
  ].sort((a, b) => new Date(a.at) - new Date(b.at)).map((x) => x.line);
  return {
    headline: list.length ? `${plural(list.length, 'change')} by me on ${day}.` : `I have no changes of mine recorded for ${day}.`,
    rows: list, note: 'Only what I did, from my own log. Not what people did on the screens.'
  };
}

export async function learnedTR() {
  const { getPlaybook } = await import('./playbook');
  const out = [];
  for (const [dept, who] of [[RULES_DEPT, 'for me'], [TEAM_RULES_DEPT, 'for the whole team']]) {
    const body = await getPlaybook({ dept, fresh: true }).catch(() => '');
    out.push(...body.split('\n').filter((l) => l.startsWith('- ')).map((l) => `${l.slice(2)} [${who}]`));
  }
  const loose = await soft(`SELECT words FROM manager_corrections WHERE NOT saved AND at > now() - interval '30 days' ORDER BY id DESC LIMIT 5`);
  return {
    headline: out.length ? `I have ${plural(out.length, 'rule')} you taught me.` : 'I have not saved any rules from you yet.',
    rows: out.slice(0, 15),
    corrections_not_saved_as_rules: loose.map((r) => r.words),
    ...(loose.length ? { instruction: 'After the rules, offer to save any of those corrections as a rule.' } : {})
  };
}

export async function mistakesTR({ days = 30 } = {}) {
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const found = [];
  const misses = await soft(`SELECT tool, count(*)::int AS n, (array_agg(why ORDER BY id DESC))[1] AS why FROM manager_tool_misses WHERE at >= $1 GROUP BY tool`, [since]);
  misses.forEach((r) => found.push({ n: r.n, line: `${words(r.tool)} failed ${plural(r.n, 'time')}. Last: ${r.why}` }));
  const undone = await soft(`SELECT tool, count(*)::int AS n FROM manager_undo WHERE undone_at IS NOT NULL AND at >= $1 GROUP BY tool`, [since]);
  undone.forEach((r) => found.push({ n: r.n, line: `you had me undo ${words(r.tool)} ${plural(r.n, 'time')}` }));
  const jobs = await soft(`SELECT job, count(*)::int AS n FROM manager_auto_sends WHERE status = 'failed' AND at >= $1 GROUP BY job`, [since]);
  jobs.forEach((r) => found.push({ n: r.n, line: `the automatic job ${words(r.job)} had ${plural(r.n, 'send')} fail` }));
  const [fig] = await soft(`SELECT count(*)::int AS n FROM manager_calls c, jsonb_array_elements(c.actions) a
      WHERE a->>'tool' = 'figure_check' AND c.trigger <> 'rehearsal' AND c.started_at >= $1`, [since]);
  if (fig?.n) found.push({ n: fig.n, line: `I said a figure I could not match to the records ${plural(fig.n, 'time')}` });
  const [fix] = await soft(`SELECT count(*)::int AS n FROM manager_corrections WHERE at >= $1`, [since]);
  if (fix?.n) found.push({ n: fix.n, line: `you corrected me ${plural(fix.n, 'time')}` });
  found.sort((a, b) => b.n - a.n);
  const again = found.filter((f) => f.n >= 2);
  return {
    headline: again.length ? `What I keep getting wrong, last ${days} days.` : found.length ? `Nothing has gone wrong twice in the last ${days} days.` : `I have no mistakes recorded in the last ${days} days.`,
    rows: (again.length ? again : found).slice(0, 6).map((f) => f.line),
    note: 'This only counts what I can detect. A wrong answer nobody challenged is not in it.'
  };
}

async function lineReport() {
  const [r] = await soft(`SELECT day::text AS day, status, detail FROM manager_line_tests ORDER BY day DESC LIMIT 1`);
  const said = { ok: 'the test call got through to our app', bad: 'it found a problem', placed: 'the test call was placed and I have no result yet', nocall: 'only a health check ran, no call was placed' };
  return { headline: r ? `Last line test ${r.day}: ${said[r.status] || r.status}.` : 'My phone line has not been tested. That job is off unless you switch it on.', rows: r?.detail ? [r.detail] : [] };
}

const REPORTS = {
  last_action: async ({ caller }) => {
    const r = await lastAction(caller);
    if (!r) return { headline: 'I have not done anything I recorded.', rows: [] };
    return {
      headline: `The last thing I did: ${r.summary}.`, rows: [], id: r.id, can_undo: !r.undone_at && r.recent && !!r.undo,
      ...(r.undone_at ? { why_not: 'It has already been undone.' } : !r.recent ? { why_not: `It was over ${UNDO_HOURS} hours ago.` } : r.undo ? { undo_would: r.undo.how, instruction: 'If he asked you to undo it, call trust_act with this id.' } : { why_not: r.why_not })
    };
  },
  changes: async ({ today, input }) => changesTR({ day: /^\d{4}-\d{2}-\d{2}$/.test(input.day || '') ? input.day : today }),
  calls: async ({ input }) => {
    const days = Math.min(90, Math.max(1, Number(input.days) || 7));
    const t = await callTroubleTR({ days });
    const l = troubleLines(t);
    return {
      headline: l.length ? `Phone trouble in the last ${days} days.` : t.turns ? `No slow answers or cut-offs recorded in the last ${days} days, over ${plural(t.turns, 'answer')}.` : `I have no call timings for the last ${days} days.`,
      rows: l, note: 'Timed at my end only. A lost signal looks like you hanging up.'
    };
  },
  learned: async () => learnedTR(),
  mistakes: async ({ input }) => mistakesTR({ days: Math.min(90, Math.max(1, Number(input.days) || 30)) }),
  freshness: async () => {
    const s = await freshnessTR();
    return { headline: s.length ? `${plural(s.length, 'source')} out of date.` : 'Nothing I can check is out of date.', rows: s.map((x) => x.line), note: 'Stock, bank feed, e-transfers, leads and vans only.' };
  },
  line: async () => lineReport()
};

// ── The tools ───────────────────────────────────────────────────────────────
export const TOOLS_TR = [
  {
    name: 'trust_check',
    description: 'Read only, about YOU. last_action (what you last did and whether it can be undone); changes (what you changed that day); calls (slow or cut out); learned (rules he taught you); mistakes (what you keep getting wrong); freshness (what data is old); line (your phone line test).',
    input_schema: {
      type: 'object',
      properties: {
        report: { type: 'string', enum: Object.keys(REPORTS), description: 'Which one.' },
        day: { type: 'string', description: 'changes: YYYY-MM-DD, default today.' },
        days: { type: 'number', description: 'calls (default 7), mistakes (default 30).' }
      },
      required: ['report']
    }
  },
  {
    name: 'trust_act',
    description: '"Undo that": reverse your last action. First call trust_check last_action to get its id and whether it can be. Money, prices and anything sent cannot. Runs after his yes.',
    input_schema: { type: 'object', properties: { action: { type: 'string', enum: ['undo'] }, id: { type: 'number', description: 'From trust_check last_action.' } }, required: ['action', 'id'] }
  }
];
export const NAMES_TR = new Set(TOOLS_TR.map((t) => t.name));
export const GATED_TR = new Set(['trust_act']);

export async function readBackTR(name, input = {}) {
  if (name !== 'trust_act') return 'check on myself';
  const [r] = await soft('SELECT summary, undo FROM manager_undo WHERE id = $1', [Number(input.id) || 0]);
  return r?.undo ? `undo "${r.summary}", which means: ${r.undo.how}` : 'undo the last thing I did';
}

// Before he is asked for a yes: no point confirming what cannot be done.
export async function precheckTR(name, input = {}, { caller = 'Owner' } = {}) {
  if (name !== 'trust_act') return null;
  const r = await undoable(input.id, caller);
  return r.error ? { error: r.error } : null;
}

export async function runToolTR(name, input = {}, ctx = {}, said = async () => {}) {
  if (!NAMES_TR.has(name)) return { error: 'Unknown tool.' };
  if (isStaffLine(ctx.caller)) return { error: 'That is only for the owner\'s line.' };
  if (!hasDb()) return { error: 'I cannot reach the records right now.' };
  const caller = ctx.caller || 'Owner';
  try {
    if (name === 'trust_check') {
      const report = Object.hasOwn(REPORTS, input.report) ? REPORTS[input.report] : null;
      return report ? await report({ caller, input, today: torontoToday(ctx.now || new Date()) }) : { error: 'Which report do you want?' };
    }
    if (input.action !== 'undo') return { error: 'I can only undo.' };
    const found = await undoable(input.id, caller);
    if (found.error) return { error: found.error };
    const { row } = found;
    if (ctx.dry) return { ok: true, said: `would undo it: ${row.undo.how}` };
    // Claimed first, so it is reversed once.
    const claim = await rows('UPDATE manager_undo SET undone_at = now() WHERE id = $1 AND undone_at IS NULL RETURNING id', [row.id]);
    if (!claim.length) return { error: 'That has already been undone.' };
    try { await REVERSE[row.undo.kind](row.undo); } catch (e) {
      await q('UPDATE manager_undo SET undone_at = NULL WHERE id = $1', [row.id]);
      return { error: `I could not undo it. ${e?.message || ''}`.trim() };
    }
    const line = `undone: ${row.summary}`;
    await said(ctx.callId, ctx.dept, 'undo', line, { undid: row.tool });
    return { ok: true, said: line };
  } catch (e) {
    console.error(`${name} failed`, e?.message || e);
    return { error: 'I could not work that out from the records.' };
  }
}

// ── For managerTurn's system text. Never throws. ────────────────────────────
export async function trustPromptTR(callId, caller = 'Owner') {
  const out = ['RECORDS OR JUDGEMENT: with any fact or advice, say in a few words which it is: "from the records" or "my judgement". Never say records for something you inferred.',
    'UNDO: for "undo that", use trust_check last_action, then trust_act. Never reverse money by another tool to get round a refusal.'];
  await quiet('prompt', async () => {
    const stale = await freshnessTR();
    if (stale.length) out.push(`OUT OF DATE RIGHT NOW: ${stale.map((s) => s.line).join('; ')}. Say so BEFORE answering anything that depends on it.`);
    if (!hasDb()) return;
    const [last] = await soft(`SELECT id FROM manager_calls WHERE id <> $1 AND COALESCE(caller,'Owner') = $2 AND turns > 0
        AND trigger NOT IN ('text','rehearsal') AND started_at > now() - interval '24 hours' ORDER BY id DESC LIMIT 1`, [Number(callId) || 0, caller]);
    const trouble = last ? troubleLines(await callTroubleTR({ days: 2, callId: last.id })) : [];
    if (trouble.length) out.push(`YOUR LAST CALL WITH HIM: ${trouble.join('; ')}. Own up once, in one short sentence, when there is a natural opening. Not again.`);
    if (await pinConfigTR()) out.push('Money actions also need his PIN after his yes. The PIN is checked before you hear it. Never say digits.');
  });
  return `\n\n${out.join('\n')}`;
}

// ═══ 1. Testing its own phone line ═══════════════════════════════════════════
// The only number this may ever ring is OUR OWN Manager line, proven to belong to
// our Twilio account and to point at our own app. Anything less: no call.
async function twilio(env, path, { fetchImpl, body } = {}) {
  const sid = env.TWILIO_ACCOUNT_SID;
  const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${sid}/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${env.TWILIO_AUTH_TOKEN}`).toString('base64'), ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
    ...(body ? { body: new URLSearchParams(body).toString() } : {}),
    signal: AbortSignal.timeout(8000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || `Twilio answered ${res.status}`);
  return data;
}

export async function safeLineTR({ env = process.env, fetchImpl = fetch } = {}) {
  const no = (why) => ({ why });
  const line = toE164(env.MANAGER_LINE_NUMBER);
  if (!line) return no('MANAGER_LINE_NUMBER is not set to our own Manager number');
  if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_FROM) return no('Twilio is not set up here');
  const from = tail(env.TWILIO_FROM);
  if (tail(line) === from) return no('the test would have to call a number from itself');
  const people = [...callers(env).map((c) => c.number), tail(env.MANAGER_CALL_TO), tail(await getSetting('manager_call_to', ''))].filter(Boolean);
  if (people.includes(tail(line))) return no('MANAGER_LINE_NUMBER is a person\'s number, so I will not ring it');
  if (people.includes(from)) return no('TWILIO_FROM is on the caller list, so a test call would open a real conversation');
  try {
    const found = (await twilio(env, `IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(line)}`, { fetchImpl })).incoming_phone_numbers || [];
    const ours = found.find((n) => tail(n.phone_number) === tail(line));
    if (!ours) return no('that number is not one our Twilio account owns');
    if (!String(ours.voice_url || '').includes('/api/manager/inbound')) return { why: 'the Manager number\'s "a call comes in" setting does not point at the Manager', broken: true };
  } catch (e) { return { why: `Twilio could not confirm the number (${e.message})`, broken: true }; }
  return { line };
}

/** Hook for the inbound route, after the signature check: our own test arriving. */
export async function noteSelfCallTR(from, { env = process.env } = {}) {
  if (!hasDb() || !env.TWILIO_FROM || tail(from) !== tail(env.TWILIO_FROM)) return false;
  const hit = await soft(`UPDATE manager_line_tests SET reached_at = now()
      WHERE status = 'placed' AND reached_at IS NULL AND at > now() - interval '10 minutes' RETURNING day`);
  return hit.length > 0;
}

const mail = (ref, subject, lines) => ({
  ref, channel: 'email', to: SERVICE_EMAIL, subject, label: subject, body: lines.join('\n'),
  html: `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`
});
const setTest = (day, status, detail) => q('UPDATE manager_line_tests SET status = $2, detail = $3 WHERE day = $1::date', [day, status, detail]);

async function verdict(day, sid, { env, fetchImpl }) {
  const status = (await twilio(env, `Calls/${sid}.json`, { fetchImpl })).status;
  if (['queued', 'initiated', 'ringing', 'in-progress'].includes(status)) return null;
  const [r] = await rows('SELECT reached_at FROM manager_line_tests WHERE day = $1::date', [day]);
  if (status === 'completed' && r?.reached_at) return { ok: true, detail: 'The test call connected and our app answered it.' };
  return { ok: false, detail: status === 'completed' ? 'The test call connected but our app never saw it come in.' : `The test call to the Manager number ended "${status}".` };
}

/**
 * The morning test. A call is placed ONLY when `dry` is exactly false. Undefined
 * means the runner did not say, so it does the no-call check.
 */
export async function lineTestPlanTR({ now = new Date(), dry, env = process.env, fetchImpl = fetch, health = null, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const day = torontoToday(now);
  const checks = health || (async () => (await import('./manager-auto-plans')).phoneLineProblems({ now }));
  if (dry === true) return [mail(day, 'Phone line test (preview)', ['Would place one short call from our texting number to our own Manager number. Nobody\'s phone rings. If that cannot be done safely, a health check with no call.'])];
  const bad = (detail) => [mail(day, 'Your Manager phone line failed its test', [detail])];

  const [row] = await rows('SELECT * FROM manager_line_tests WHERE day = $1::date', [day]);
  if (row) {
    if (row.status === 'bad') return bad(row.detail);
    if (row.status === 'placed' && row.call_sid && dry === false) {
      const v = await quiet('line verdict', () => verdict(day, row.call_sid, { env, fetchImpl }));
      if (!v) return [];
      await setTest(day, v.ok ? 'ok' : 'bad', v.detail);
      return v.ok ? [] : bad(v.detail);
    }
    return [];
  }

  const safe = dry === false ? await safeLineTR({ env, fetchImpl }) : { why: 'the job runner did not say this was a real run' };
  const gate = safe.line ? outbound('voice') : null;
  if (!safe.line || !gate.allowed) {
    const why = safe.line ? gate.reason : safe.why;
    const problems = [...(safe.broken ? [why] : []), ...(await quiet('health', checks, ['I could not run the health check']))];
    await q(`INSERT INTO manager_line_tests (day, status, detail) VALUES ($1::date, $2, $3) ON CONFLICT (day) DO NOTHING`,
      [day, problems.length ? 'bad' : 'nocall', problems.length ? problems.join('; ') : `No test call: ${why}. Health check passed.`]);
    if (problems.length) return bad(problems.join('; '));
    // Said once for each reason, not every morning.
    return [mail(`nocall:${why}`.slice(0, 180), 'Phone line: health check only, no test call', [`I did not place a test call: ${why}.`, 'The settings, Twilio account and recent calls look fine. That does not prove a call connects.'])];
  }

  const claim = await rows(`INSERT INTO manager_line_tests (day, status) VALUES ($1::date, 'placed') ON CONFLICT (day) DO NOTHING RETURNING day`, [day]);
  if (!claim.length) return [];
  let sid;
  try {
    sid = (await twilio(env, 'Calls.json', { fetchImpl, body: { To: safe.line, From: env.TWILIO_FROM, Twiml: '<Response><Pause length="10"/><Hangup/></Response>', Timeout: '25', TimeLimit: '30' } })).sid;
  } catch (e) {
    const detail = `I could not place the test call: ${e.message}`;
    await setTest(day, 'bad', detail);
    return bad(detail);
  }
  await q('UPDATE manager_line_tests SET call_sid = $2 WHERE day = $1::date', [day, sid]);
  for (let i = 0; i < 5; i++) {
    await sleep(3000);
    const v = await quiet('line verdict', () => verdict(day, sid, { env, fetchImpl }));
    if (v) {
      await setTest(day, v.ok ? 'ok' : 'bad', v.detail);
      return v.ok ? [] : bad(v.detail);
    }
  }
  return []; // the next pass reads the outcome
}

// ═══ 5. The evening read-back ════════════════════════════════════════════════
export async function eveningChangesPlanTR({ now = new Date(), target = null } = {}) {
  const day = torontoToday(now);
  const c = await changesTR({ day });
  if (!c.rows.length) return [];
  const trouble = troubleLines(await callTroubleTR({ days: 1, now }));
  const more = c.rows.length > 8 ? [`and ${c.rows.length - 8} more. Ring me to hear them.`] : [];
  const lines = [`What I changed today, ${plural(c.rows.length, 'thing')}:`, ...c.rows.slice(0, 8).map((r) => `- ${clip(r, 120)}`), ...more, ...(trouble.length ? [`Phone: ${trouble.join('; ')}.`] : [])];
  const to = await (target || (async () => (await import('./manager-call')).managerTarget()))();
  // A text to his own number only. Never a call.
  return to ? [{ ref: day, channel: 'sms', to, label: lines[0], body: clip(lines.join('\n'), 1400) }]
    : [mail(day, 'What your Manager changed today', lines)];
}

export const JOBS_TR = {
  line_test: { label: 'Morning: test my own phone line (never rings a person)', audience: 'owner', defaultOn: false, hours: [7, 12], cap: 1 },
  evening_changes: { label: 'Evening: text you what I changed today', audience: 'owner', defaultOn: false, hours: [18, 22], cap: 1 }
};
export const PLANS_TR = { line_test: lineTestPlanTR, evening_changes: eveningChangesPlanTR };
