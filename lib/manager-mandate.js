// What the Manager may do on its own while the owner is away (2026-12-08).
//
// THE ONLY PLACE THAT AUTHORITY IS WRITTEN. Every stand-in ability asks here.
//   · Nothing is allowed unless HE started vacation mode, on his own line, with a yes.
//   · Every limit starts at zero and every permission starts off.
//   · A limit is per case, and a daily total caps them all together.
//   · It approves and records; it never sends money from the bank, never grants
//     access, never deletes, never hires, fires or disciplines, never buys stock.
//   · Whatever is over a limit is HELD for him, with advice.
import { hasDb, query } from './db';
import { torontoToday, money } from './constants';

export const LIMITS = {
  discount: 'most off the website price on one sale, in dollars',
  refund: 'largest refund it may approve (a person still sends it), in dollars',
  goodwill: 'largest goodwill credit it may approve, in dollars',
  overtime_hours: 'most overtime hours it may approve for one person at a time',
  daily_total: 'most it may give away in one day, all cases together, in dollars'
};
export const FLAGS = {
  chase_invoices: 'remind customers about late invoices',
  tell_customers: 'tell customers when a delivery plan changes',
  move_work: 'move stops and tasks when somebody is out',
  reprice_stock: 'mark slow stock down on a set ladder, never under cost'
};
export const MONEY_AREAS = ['discount', 'refund', 'goodwill'];
export const NEVER = 'I never send money from the bank, give anyone access, delete records, hire, fire or discipline, or buy stock.';
export const MAX_DAYS = 60;

let ready = null;
export function ensureMandateSchema() {
  if (!hasDb()) return Promise.resolve();
  ready = null; // cheap statements, and the tests swap databases
  ready = query(`
    CREATE TABLE IF NOT EXISTS manager_mandates (
      id serial PRIMARY KEY, from_day date NOT NULL, to_day date NOT NULL,
      limits jsonb NOT NULL DEFAULT '{}'::jsonb, flags jsonb NOT NULL DEFAULT '{}'::jsonb,
      interrupt text, second_name text, covers jsonb NOT NULL DEFAULT '{}'::jsonb,
      started_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz);
    CREATE TABLE IF NOT EXISTS manager_alone (
      id serial PRIMARY KEY, mandate_id integer NOT NULL, at timestamptz NOT NULL DEFAULT now(), day date NOT NULL,
      area text NOT NULL, subject text NOT NULL, amount numeric NOT NULL DEFAULT 0, why text,
      status text NOT NULL CHECK (status IN ('done','held','reversed')), advice text, undo text,
      ref text NOT NULL, answer text, answered_at timestamptz);
    CREATE UNIQUE INDEX IF NOT EXISTS manager_alone_ref ON manager_alone (ref);
  `);
  return ready;
}

const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v) * 100) / 100 : 0);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`));
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400_000);
const SELECT = `SELECT id, from_day::text AS from_day, to_day::text AS to_day, limits, flags, interrupt, second_name, covers, started_at, ended_at FROM manager_mandates`;

/** The mandate in force today, or null. A booked one that has not started is not in force. */
export async function activeMandate(now = new Date()) {
  if (!hasDb()) return null;
  await ensureMandateSchema();
  const { rows } = await query(`${SELECT} WHERE ended_at IS NULL AND from_day <= $1::date AND to_day >= $1::date ORDER BY id DESC LIMIT 1`, [torontoToday(now)]);
  return rows[0] || null;
}
async function openMandate(now = new Date()) {
  await ensureMandateSchema();
  const { rows } = await query(`${SELECT} WHERE ended_at IS NULL AND to_day >= $1::date ORDER BY id DESC LIMIT 1`, [torontoToday(now)]);
  return rows[0] || null;
}

export async function allowedTo(flag, now = new Date()) {
  const m = await activeMandate(now);
  return !!(m && m.flags?.[flag] === true);
}

async function givenToday(day) {
  const { rows } = await query(`SELECT COALESCE(sum(amount),0)::float AS s FROM manager_alone WHERE day = $1::date AND status = 'done' AND area = ANY($2)`, [day, MONEY_AREAS]);
  return Number(rows[0].s) || 0;
}

/** May it do this on its own right now? Reads only. */
export async function judge(area, amount, { now = new Date() } = {}) {
  const no = (reason, mandate = null) => ({ ok: false, reason, mandate });
  if (area !== 'shift' && (!LIMITS[area] || area === 'daily_total')) return no('That is not something I can ever decide alone.');
  const m = await activeMandate(now);
  if (!m) return no('Vacation mode is not on.');
  if (area === 'shift') return m.flags?.move_work === true ? { ok: true, mandate: m } : no('You did not let me move work around.', m);
  const cap = num(m.limits?.[area]);
  const want = Number(amount);
  if (!cap) return no(`You gave me no ${area.replace('_', ' ')} limit.`, m);
  if (!(want > 0)) return no('I do not know how much it is.', m);
  if (want > cap) return no(`${area === 'overtime_hours' ? `${want} hours` : money(want)} is over your limit of ${area === 'overtime_hours' ? `${cap} hours` : money(cap)}.`, m);
  if (MONEY_AREAS.includes(area)) {
    const daily = num(m.limits?.daily_total);
    if (!daily) return no('You gave me no daily total, so I give nothing away.', m);
    const so = await givenToday(torontoToday(now));
    if (so + want > daily) return no(`That would take today to ${money(so + want)}, over your daily total of ${money(daily)}.`, m);
  }
  return { ok: true, mandate: m };
}

/**
 * Do it if allowed, otherwise hold it for him. `ref` makes it happen once only.
 * `run` does the real thing; with none, "done" means approved and written down.
 * Nothing at all is written when vacation mode is off or `dry` is set.
 */
export async function decideAlone({ area, amount, subject, why = '', ref, advice = '', undo = '', run = null, block = '', dry = false, now = new Date() }) {
  let v = await judge(area, amount, { now });
  if (v.mandate && block) v = { ok: false, reason: block, mandate: v.mandate };
  if (!v.mandate) return { status: 'off', reason: v.reason };
  if (!ref) throw new Error('A decision needs a reference.');
  const { rows: [was] } = await query('SELECT status FROM manager_alone WHERE ref = $1', [ref]);
  if (was) return { status: 'already', was: was.status };
  if (dry) return { status: v.ok ? 'would_do' : 'would_hold', reason: v.reason || null };
  const { rows: [row] } = await query(
    `INSERT INTO manager_alone (mandate_id, day, area, subject, amount, why, status, advice, undo, ref)
     VALUES ($1,$2::date,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (ref) DO NOTHING RETURNING id`,
    [v.mandate.id, torontoToday(now), area, subject, num(amount), why, v.ok ? 'done' : 'held', v.ok ? null : (advice || v.reason), undo || null, ref]);
  if (!row) return { status: 'already' };
  if (!v.ok) return { status: 'held', id: row.id, reason: v.reason };
  if (run) {
    try { await run(); } catch (e) {
      await query(`UPDATE manager_alone SET status = 'held', advice = $2 WHERE id = $1`, [row.id, `I tried and it failed: ${String(e?.message || e).slice(0, 200)}`]);
      return { status: 'held', id: row.id, reason: String(e?.message || e) };
    }
  }
  return { status: 'done', id: row.id };
}

// ── Starting, changing and ending it. His line only. ─────────────────────────
function clean(input = {}, base = {}) {
  const limits = { ...(base.limits || {}) };
  for (const k of Object.keys(LIMITS)) if (input[k] !== undefined) limits[k] = num(input[k]);
  const flags = { ...(base.flags || {}) };
  for (const k of Object.keys(FLAGS)) if (input[k] !== undefined) flags[k] = input[k] === true;
  return { limits, flags };
}
export function describe({ limits = {}, flags = {} }) {
  const money$ = ['discount', 'refund', 'goodwill'].filter((k) => num(limits[k])).map((k) => `${k} up to ${money(limits[k])}${k === 'discount' ? ', which also sends that customer the invoice' : ''}`);
  if (num(limits.overtime_hours)) money$.push(`overtime up to ${limits.overtime_hours} hours`);
  const may = Object.keys(FLAGS).filter((k) => flags[k]).map((k) => FLAGS[k]);
  const out = [money$.length ? `approve ${money$.join(', ')}${num(limits.daily_total) ? `, no more than ${money(limits.daily_total)} a day in all` : ', but with no daily total I give nothing away'}` : 'approve nothing that costs money'];
  if (may.length) out.push(may.join(', '));
  return out.join('; and ');
}
const ownerOnly = (ctx) => ((ctx.caller || '') === 'Owner' ? null : 'Only the owner, on his own line, can set what I may do alone.');

async function plan(input, ctx, now) {
  const refuse = ownerOnly(ctx);
  if (refuse) return { error: refuse };
  const today = torontoToday(now);
  const m = await openMandate(now);
  if (input.action === 'start') {
    if (m) return { error: `Vacation mode is already set, ${m.from_day} to ${m.to_day}. Change it or end it.` };
    const from = input.from || today; const to = input.to;
    if (!isDay(from) || !isDay(to)) return { error: 'I need the first and last day you are away.' };
    if (to < from || to < today) return { error: 'Those dates are the wrong way round or already over.' };
    if (daysBetween(from, to) > MAX_DAYS) return { error: `I will not run on my own for more than ${MAX_DAYS} days.` };
    const c = clean(input);
    return {
      line: `turn vacation mode on from ${from} to ${to}. I would ${describe(c)}. ${NEVER}`,
      run: () => query(`INSERT INTO manager_mandates (from_day, to_day, limits, flags, interrupt, second_name) VALUES ($1::date,$2::date,$3::jsonb,$4::jsonb,$5,$6)`,
        [from, to, JSON.stringify(c.limits), JSON.stringify(c.flags), String(input.interrupt || '').slice(0, 300) || null, String(input.second || '').slice(0, 80) || null])
    };
  }
  if (input.action === 'answer') {
    const { rows: [h] } = await query(`SELECT id, subject, status, answer FROM manager_alone WHERE id = $1`, [Number(input.id) || 0]);
    if (!h || h.status !== 'held' || h.answer) return { error: 'That one is not waiting for you.' };
    const answer = input.answer === 'yes' ? 'yes' : input.answer === 'no' ? 'no' : null;
    if (!answer) return { error: 'Yes or no?' };
    return {
      line: `note your ${answer} on: ${h.subject}. It records your answer only; the action itself is a separate step`,
      run: () => query('UPDATE manager_alone SET answer = $2, answered_at = now() WHERE id = $1', [h.id, answer])
    };
  }
  if (!m) return { error: 'Vacation mode is not set.' };
  if (input.action === 'end') {
    return { line: 'end vacation mode now. I stop deciding anything on my own', run: () => query('UPDATE manager_mandates SET ended_at = now() WHERE id = $1', [m.id]) };
  }
  if (input.action === 'change') {
    const c = clean(input, m);
    const to = input.to || m.to_day;
    if (!isDay(to) || to < today || daysBetween(m.from_day, to) > MAX_DAYS) return { error: 'That end date does not work.' };
    return {
      line: `change vacation mode, ending ${to}: I would ${describe(c)}`,
      run: () => query(`UPDATE manager_mandates SET limits = $2::jsonb, flags = $3::jsonb, to_day = $4::date, interrupt = $5, second_name = $6 WHERE id = $1`,
        [m.id, JSON.stringify(c.limits), JSON.stringify(c.flags), to, input.interrupt !== undefined ? String(input.interrupt).slice(0, 300) : m.interrupt, input.second !== undefined ? String(input.second).slice(0, 80) : m.second_name])
    };
  }
  if (input.action === 'delegate' || input.action === 'take_back') {
    const area = String(input.area || '').trim().slice(0, 60);
    const person = String(input.person || '').trim().slice(0, 60);
    if (!area || (input.action === 'delegate' && !person)) return { error: 'Which area, and who?' };
    const covers = { ...(m.covers || {}) };
    if (input.action === 'delegate') covers[area] = person; else delete covers[area];
    return {
      line: input.action === 'delegate' ? `write down that ${person} looks after ${area} while you are away. It gives them no new access` : `take ${area} back`,
      run: () => query('UPDATE manager_mandates SET covers = $2::jsonb WHERE id = $1', [m.id, JSON.stringify(covers)])
    };
  }
  return { error: 'What should I change?' };
}

// ── Reading it back ─────────────────────────────────────────────────────────
const lineOf = (r) => `${r.id}: ${r.subject}${Number(r.amount) ? ` (${r.area === 'overtime_hours' ? `${Number(r.amount)} hours` : money(r.amount)})` : ''}`;
async function rowsFor(mandateId, where = '', params = []) {
  const { rows } = await query(`SELECT id, area, subject, amount::float AS amount, why, status, advice, undo, answer, day::text AS day FROM manager_alone WHERE mandate_id = $1 ${where} ORDER BY id`, [mandateId, ...params]);
  return rows;
}
async function lastMandate() {
  await ensureMandateSchema();
  const { rows } = await query(`${SELECT} ORDER BY id DESC LIMIT 1`);
  return rows[0] || null;
}
export async function report(input = {}, { now = new Date() } = {}) {
  const m = await lastMandate();
  const today = torontoToday(now);
  if (input.report === 'past_answers') {
    const { rows } = await query(`SELECT area, answer, count(*)::int AS n, max(amount)::float AS most FROM manager_alone WHERE answer IS NOT NULL GROUP BY area, answer ORDER BY area, answer`);
    return { headline: rows.length ? 'How you answered what I held before.' : 'You have not answered anything I held yet.', rows: rows.map((r) => `${r.area}: ${r.answer} ${r.n} times, up to ${money(r.most)}`), note: 'I do not raise my own limits from this.' };
  }
  if (!m) return { headline: 'Vacation mode has never been set. I decide nothing on my own.', rows: [], note: NEVER };
  const on = !m.ended_at && m.from_day <= today && m.to_day >= today;
  const state = on ? `ON until ${m.to_day}` : !m.ended_at && m.from_day > today ? `booked for ${m.from_day} to ${m.to_day}` : 'off';
  if (input.report === 'held') {
    const held = (await rowsFor(m.id, `AND status = 'held' AND answer IS NULL`));
    return { headline: held.length ? `${held.length} waiting for your yes or no.` : 'Nothing is waiting for you.', rows: held.map((r) => `${lineOf(r)}. ${r.advice || ''}`.trim()) };
  }
  if (input.report === 'decided' || input.report === 'briefing' || input.report === 'daily') {
    const all = await rowsFor(m.id, input.report === 'daily' ? 'AND day = $2::date' : '', input.report === 'daily' ? [today] : []);
    const done = all.filter((r) => r.status === 'done');
    const held = all.filter((r) => r.status === 'held' && !r.answer);
    const given = done.filter((r) => MONEY_AREAS.includes(r.area)).reduce((t, r) => t + r.amount, 0);
    return {
      headline: `${input.report === 'daily' ? 'Today' : `${m.from_day} to ${m.to_day}`}: I decided ${done.length}, gave away ${money(given)}, and ${held.length} wait for you.`,
      rows: [...done.map((r) => `Did: ${lineOf(r)}${r.undo ? `. To reverse: ${r.undo}` : ''}`), ...held.map((r) => `Waiting: ${lineOf(r)}. ${r.advice || ''}`.trim())],
      covers: m.covers
    };
  }
  return { headline: `Vacation mode is ${state}. I may ${describe(m)}.`, rows: Object.entries(m.covers || {}).map(([a, p]) => `${p} looks after ${a}`), interrupt: m.interrupt, second: m.second_name, note: NEVER };
}

// ── The tools ───────────────────────────────────────────────────────────────
const S = (properties, required = []) => ({ type: 'object', properties, required });
const numb = (description) => ({ type: 'number', description });
const str = (description) => ({ type: 'string', description });
const bool = (description) => ({ type: 'boolean', description });
export const TOOLS_VM = [
  { name: 'vacation', description: 'Vacation mode, read only: whether it is on and what you may do alone, what you held for him, what you decided, today, the return briefing, and how he answered before.',
    input_schema: S({ report: { type: 'string', enum: ['status', 'held', 'decided', 'daily', 'briefing', 'past_answers'] } }, ['report']) },
  { name: 'vacation_set', description: 'Start, change or end vacation mode, hand an area to a person, take it back, or note his yes or no on something you held. HIS line only; read back first. Never suggest higher limits yourself.',
    input_schema: S({ action: { type: 'string', enum: ['start', 'change', 'end', 'delegate', 'take_back', 'answer'] }, from: str('YYYY-MM-DD'), to: str('YYYY-MM-DD'),
      ...Object.fromEntries(Object.entries(LIMITS).map(([k, d]) => [k, numb(d)])), ...Object.fromEntries(Object.entries(FLAGS).map(([k, d]) => [k, bool(d)])),
      interrupt: str('What is worth interrupting him for.'), second: str('Who to go to when he cannot be reached.'), area: str(''), person: str(''), id: numb(''), answer: { type: 'string', enum: ['yes', 'no'] } }, ['action']) }
];
export const NAMES_VM = new Set(TOOLS_VM.map((t) => t.name));
export const GATED_VM = new Set(['vacation_set']);

export async function readBackVM(name, input = {}, ctx = {}) {
  const p = await plan(input, { caller: 'Owner', ...ctx }, ctx.now || new Date());
  return p.error || p.line;
}
export async function precheckVM(name, input = {}, ctx = {}) {
  if (name !== 'vacation_set') return null;
  const p = await plan(input, ctx, ctx.now || new Date());
  return p.error ? { error: p.error } : null;
}
export async function runToolVM(name, input = {}, ctx = {}, said = async () => {}) {
  if (!hasDb()) return { error: 'I cannot reach the records right now.' };
  const now = ctx.now || new Date();
  if (name === 'vacation') return report(input, { now });
  if (name !== 'vacation_set') return { error: 'Unknown tool.' };
  const p = await plan(input, ctx, now);
  if (p.error) return { error: p.error };
  if (ctx.dry) return { ok: true, said: `I would ${p.line}` };
  await p.run();
  await syncChaseJob(now);
  await said(ctx.callId, ctx.dept, name, p.line, { action: input.action });
  return { ok: true, said: p.line };
}

// The one vacation job that writes to customers is on only while his permission stands.
async function syncChaseJob(now) {
  const m = await openMandate(now);
  const { setAutoJob } = await import('./manager-auto');
  await setAutoJob('vy_chase', !!m?.flags?.chase_invoices, { now });
}

/** Added to the Manager's instructions on every call while it is on. */
export async function mandatePromptVM(now = new Date()) {
  const m = await activeMandate(now).catch(() => null);
  if (!m) return '';
  const covers = Object.entries(m.covers || {}).map(([a, p]) => `${p}: ${a}`).join(', ');
  return `\n\nHE IS AWAY until ${m.to_day}. On your own you may ${describe(m)}. ${NEVER} Anything else, hold for him.${m.interrupt ? ` Interrupt him only for: ${m.interrupt}.` : ''}${m.second_name ? ` If he cannot be reached: ${m.second_name}.` : ''}${covers ? ` Cover: ${covers}.` : ''}`;
}
