// The owner's time, and the Manager itself: his waiting yes/no questions in one
// batch with a pick on each, what he already answered, "not this week", money
// made today, failures in plain words, repeated developer notes, what it saved
// and got wrong, what it costs, and whether its connections work.
//
// TWO tools. `boss_look` only reads. `boss_do` writes his own words down, after a
// yes. NOTHING HERE APPROVES ANYTHING: a standing rule is only ever offered, and
// every answer still goes through the existing gated tool.
//
// Do NOT import manager-auto* or manager-tools* from here: they merge these in.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { torontoToday, money, round2, SERVICE_EMAIL } from './constants';
import { keep, kept, forget, ensureStore } from './manager-hundred-store';
import { waitingDecisions, myPromises } from './manager-more-owner';
import { mistakesTR, learnedTR } from './manager-more-trust';
import { SALE, preTaxProfitByRep } from './exec-sql';

const REPORTS = ['batch', 'patterns', 'asked', 'today', 'later', 'failures', 'dev_notes', 'week', 'refused', 'connections', 'meeting', 'cost', 'thumbs'];
const ACTIONS = ['answered', 'hold', 'not_this_week', 'bring_back', 'stop_suggesting', 'suggest_again', 'dev_tidy', 'meeting_done', 'thumbs'];
const OWNER_REPORTS = new Set(['batch', 'patterns', 'asked', 'meeting', 'cost', 'week']);
const TZ = `AT TIME ZONE 'America/Toronto'`;
const MINUTES_EACH = 3;
const BATCH_JOBS = ['h-boss_batch_am', 'h-boss_batch_pm'];

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description = '') => ({ type: 'string', description });

export const TOOLS = [
  {
    name: 'boss_look',
    description: 'Read only. batch (his yes/no questions with your pick: use instead of asking one at a time through the day); patterns (approvals he always grants); asked (CALL BEFORE ASKING HIM ANYTHING: did he already answer, hold or refuse it); today (money made today, one line); later (what he said not this week); failures (what broke, plain words and the fix); dev_notes (developer requests grouped); week (what you saved and got wrong); refused (suggestions to stop making); connections (are your systems reachable); meeting (start every meeting with this); cost (your cost this week); thumbs.',
    input_schema: S({ report: { type: 'string', enum: REPORTS }, q: str('asked: the question you were about to ask.'), days: { type: 'number', description: 'failures: default 7.' } }, ['report'])
  },
  {
    name: 'boss_do',
    description: 'After his yes. answered (keep his answer so it is never asked again); hold (not urgent: save for the evening summary); not_this_week (park it, brings it back); bring_back; stop_suggesting / suggest_again; dev_tidy (close repeated developer notes); meeting_done (the meeting is over, remember where we were); thumbs (his thumbs up or down).',
    input_schema: S({
      action: { type: 'string', enum: ACTIONS }, question: str('answered: what you asked.'), answer: str('answered: his words.'),
      what: str('hold, not_this_week, bring_back, stop_suggesting, suggest_again: the thing. thumbs: what the answer was about.'),
      back: str('not_this_week: YYYY-MM-DD to bring it back. Default next Monday.'),
      rating: { type: 'string', enum: ['up', 'down'] }
    }, ['action'])
  }
];
export const NAMES = new Set(TOOLS.map((t) => t.name));
export const GATED = new Set(['boss_do']);

// For the Manager's system prompt.
export const RULES = [
  'HIS TIME:',
  '- Answer in one sentence first. Give detail only if he asks.',
  '- Before asking him anything, call boss_look asked. If he already answered it, use that answer and do not ask again.',
  '- Every question carries your pick in a few words ("I would say yes, because ...").',
  '- With every question that can wait, say what you will do if he does not answer: it stays waiting and nothing changes.',
  '- If it is not urgent, do not interrupt: offer boss_do hold for the evening summary. Yes/no questions go in one batch (boss_look batch), not one by one through the day.',
  '- "Not this week" or "later": boss_do not_this_week. Do not raise it again before it comes back.',
  '- Before using a figure, if the tool gave a data_warning or trust_check freshness shows it is old, say which data is old first.',
  '- Every failure you mention comes with plain words and the fix (boss_look failures).',
  '- A meeting or review has five items at most, and starts with what changed since the last one (boss_look meeting). When it ends, boss_do meeting_done.',
  '- Before suggesting something, check boss_look refused. If he has said to stop suggesting it, do not.',
  '- A standing rule is only offered. You never give yourself permission, and every approval still gets its own yes.',
  '- After an answer that gives a fact or does something, you may end with "Thumbs up or down?" once. Never on a goodbye or partway through a list.'
].join('\n');

export const JOBS = {
  'h-boss_batch_am': { label: 'Morning: your yes or no questions in one list', audience: 'owner', defaultOn: false, hours: [9, 11], cap: 1 },
  'h-boss_batch_pm': { label: 'Afternoon: new yes or no questions in one list', audience: 'owner', defaultOn: false, hours: [15, 17], cap: 1 },
  'h-boss_evening': { label: 'Evening: everything I held that was not urgent', audience: 'owner', defaultOn: false, hours: [18, 20], cap: 1 },
  'h-boss_back': { label: 'Bring back what you said "not this week" to', audience: 'owner', defaultOn: false, hours: [8, 11], cap: 1 },
  'h-boss_week': { label: 'Friday: what I saved you and what I got wrong', audience: 'owner', defaultOn: false, hours: [15, 18], cap: 1, weekday: 'Fri' },
  'h-boss_connections': { label: 'Morning: check my connections, tell you only if one is broken', audience: 'office', defaultOn: false, hours: [6, 10], cap: 1 }
};

class Plain extends Error {}
const text = (v, max = 400) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const nowOf = (ctx) => ctx.now || new Date();
const todayOf = (ctx) => torontoToday(nowOf(ctx));
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(text(d)) && !Number.isNaN(Date.parse(`${text(d)}T12:00:00Z`));
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const nextMonday = (day) => addDays(day, ((8 - new Date(`${day}T12:00:00Z`).getUTCDay()) % 7) || 7);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const idOf = (s) => createHash('sha1').update(text(s).toLowerCase()).digest('base64url').slice(0, 12);
const FILLER = new Set('a an the to of is it and or i you me my we can do what how should shall would that this please for on in with about does did dev manager recommends'.split(' '));
const meaning = (s) => [...new Set(String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !FILLER.has(w)))];
const covers = (hay, needle) => {
  const n = meaning(needle);
  if (!n.length) return false;
  const h = new Set(meaning(hay));
  return n.filter((w) => h.has(w)).length / n.length >= 0.75;
};
// A table that was never created means nothing was recorded; anything else is a real fault.
const maybe = async (sql, p) => {
  try { return (await query(sql, p)).rows; } catch (e) {
    if (/does not exist/i.test(e?.message || '')) return [];
    throw e;
  }
};
const attempt = async (missing, label, fn, fallback = null) => {
  try { return await fn(); } catch (e) {
    console.error(`h-boss read failed: ${label}`, e?.message || e);
    if (!missing.includes(label)) missing.push(label);
    return fallback;
  }
};
const answer = (say, rows = [], extra = {}, max = 8) => ({
  say, rows: rows.slice(0, max), ...(rows.length > max ? { more: rows.length - max } : {}), ...extra
});

// ── His yes/no questions: batch, pick, patterns ─────────────────────────────
const SOURCES = {
  approval: `SELECT id::text AS id, requested_by AS grp, COALESCE(requested_name, requested_by) AS who, status FROM invoice_approval_requests`,
  door: `SELECT id::text AS id, COALESCE(by_name,'') AS grp, COALESCE(by_name,'a driver') AS who, status FROM job_collections`,
  fill: `SELECT id::text AS id, COALESCE(vendor,'') AS grp, COALESCE(vendor,'a supplier') AS who, status FROM stock_fill_requests`,
  reseller: `SELECT id::text AS id, '' AS grp, '' AS who, member_status AS status FROM users WHERE member_status IN ('pending','approved','rejected')`,
  affiliate: `SELECT id::text AS id, '' AS grp, '' AS who, status FROM affiliates`,
  post: `SELECT id::text AS id, channel AS grp, channel AS who, status FROM marketing_posts`
};
const WORDS = {
  approval: (who) => `under-limit sales from ${who}`, fill: (who) => `stock fills from ${who}`, post: (who) => `${who} posts`,
  reseller: () => 'reseller applications', affiliate: () => 'affiliate applications'
};
const YES = new Set(['approved', 'confirmed', 'posted', 'suspended']);

async function history() {
  const groupOf = new Map();
  const groups = new Map();
  for (const [type, sql] of Object.entries(SOURCES)) {
    for (const r of await maybe(sql)) {
      const key = `${type}:${r.grp}`;
      groupOf.set(`${type}:${r.id}`, key);
      const g = groups.get(key) || { type, who: r.who, yes: 0, no: 0 };
      if (YES.has(r.status)) g.yes += 1;
      if (r.status === 'rejected') g.no += 1;
      groups.set(key, g);
    }
  }
  return { groupOf, groups };
}

const CAUTIOUS = {
  approval: 'no, unless you know why it is under your limit',
  door: 'yes only once the money is in your hand',
  etransfer: 'check the sender name against the customer before saying yes',
  fill: 'check the model on the invoice against the unit first',
  reseller: 'look at the business name first',
  affiliate: 'look at who they are first',
  post: 'read it once before approving'
};
function pickFor(d, h) {
  const type = d.key.split(':')[0];
  const first = d.key.split('-')[0];
  const g = h.groups.get(h.groupOf.get(first));
  const n = g ? g.yes + g.no : 0;
  if (type !== 'door' && n >= 5) {
    if (g.yes / n >= 0.8) return `yes (you said yes to ${g.yes} of the last ${n} like it)`;
    if (g.yes / n <= 0.2) return `no (you said no to ${g.no} of the last ${n} like it)`;
  }
  return `${CAUTIOUS[type] || 'look at it first'} (my rule of thumb)`;
}
const IF_SILENT = 'If you do not answer, it stays waiting and nothing changes.';

async function deferred(today) {
  return (await kept('h-boss_later')).filter((r) => r.data.back > today);
}
const parked = (d, list) => list.some((r) => r.data.what === d.key || covers(d.ask, r.data.what));

async function batchList(today) {
  const { list, missing } = await waitingDecisions();
  const later = await deferred(today);
  const h = await history();
  const open = list.filter((d) => !parked(d, later));
  return { open: open.map((d) => ({ ...d, pick: pickFor(d, h) })), heldBack: list.length - open.length, missing };
}

async function batchReport(input, ctx) {
  const { open, heldBack, missing } = await batchList(todayOf(ctx));
  const top = open.slice(0, 8);
  return answer(
    open.length ? `${plural(open.length, 'yes or no question')} waiting. ${IF_SILENT}` : 'Nothing needs your yes or no.',
    top.map((d, i) => `${i + 1}. ${d.ask} My pick: ${d.pick}.`),
    {
      missing, ...(heldBack ? { parked: `${heldBack} left out because you said not this week.` } : {}),
      ...(top.length ? { queue: top.map((d, i) => ({ n: i + 1, yes: d.yes, ...(d.no ? { no: d.no } : {}) })), how: 'One at a time. Each answer goes through that tool, which reads it back and waits for his yes. Never one yes for several.' } : {}),
      ...(open.length > 8 ? { more: open.length - 8 } : {})
    });
}

async function ruleOffers() {
  const { groups } = await history();
  const refused = await kept('h-boss_no');
  return [...groups.values()]
    .filter((g) => WORDS[g.type] && g.no === 0 && g.yes >= 5)
    .map((g) => ({ about: WORDS[g.type](g.who), yes: g.yes }))
    .filter((o) => !refused.some((r) => covers(o.about, r.data.what)))
    .sort((a, b) => b.yes - a.yes);
}
async function patternsReport() {
  const offers = await ruleOffers();
  return answer(
    offers.length ? `You have never said no to ${offers[0].about}. Want a standing rule that I recommend yes?` : 'No kind of approval has five yeses and no no, so I have no rule to offer.',
    offers.map((o) => `${o.about}: yes ${o.yes} times, never no`),
    { note: 'An offer only. I would still ask you each time; I cannot approve anything myself. If he wants it, save it with remember_rule in his words; if not, boss_do stop_suggesting.' }, 5);
}

// ── Never ask twice ─────────────────────────────────────────────────────────
async function askedReport(input, ctx) {
  const q = text(input.q);
  if (!meaning(q).length) throw new Plain('What were you about to ask?');
  const found = [];
  for (const r of await kept('h-boss_answer')) if (covers(`${r.data.question} ${r.data.answer}`, q)) found.push(`Asked "${r.data.question}", you said "${r.data.answer}" (${r.data.day})`);
  for (const r of await deferred(todayOf(ctx))) if (covers(r.data.what, q)) found.push(`You said not this week to "${r.data.what}", back ${r.data.back}`);
  for (const r of await kept('h-boss_no')) if (covers(r.data.what, q)) found.push(`You said stop suggesting "${r.data.what}"`);
  for (const r of await maybe(`SELECT decision, (created_at ${TZ})::date::text AS day FROM manager_decisions ORDER BY id DESC LIMIT 200`)) {
    if (covers(r.decision, q)) found.push(`Decision on ${r.day}: ${r.decision}`);
  }
  const rules = await learnedTR().catch(() => null);
  for (const r of rules?.rows || []) if (covers(r, q)) found.push(`Your rule: ${r}`);
  return answer(found.length ? 'He has already dealt with this. Do not ask again.' : 'I have no earlier answer to that, so it is fine to ask.', found, { already: found.length > 0 }, 4);
}

// ── Money made today ────────────────────────────────────────────────────────
async function todayReport(input, ctx) {
  const today = todayOf(ctx);
  const missing = [];
  const s = await attempt(missing, 'sales', async () => (await query(
    `SELECT COALESCE(sum(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)),0)::float AS sales, count(*)::int AS n
       FROM orders o WHERE ${SALE('o')} AND (o.created_at ${TZ})::date = $1::date`, [today])).rows[0]);
  if (!s) return { say: 'I could not read today\'s sales.', rows: [], missing };
  let profitPart = '';
  if (ctx.caller === 'Owner' && s.n) {
    const rows = await attempt(missing, 'profit', () => preTaxProfitByRep(today, today));
    const [gap] = (await attempt(missing, 'costs', () => maybe(
      `SELECT count(*)::int AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN products p ON p.sku = oi.sku
        WHERE ${SALE('o')} AND (o.created_at ${TZ})::date = $1::date AND COALESCE(oi.kind,'unit') = 'unit' AND oi.vendor_id IS NULL AND COALESCE(oi.cost, p.cost) IS NULL`, [today]), [])) || [];
    if (rows) {
      profitPart = `, gross profit ${money(round2(rows.reduce((a, r) => a + Number(r.profit || 0), 0)))} before wages and bills`;
      if (gap?.n) profitPart += ` (${plural(gap.n, 'unit')} with no cost, not counted in it)`;
    }
  }
  return { say: s.n ? `Today so far: ${money(s.sales)} in sales before tax from ${plural(s.n, 'order')}${profitPart}.` : 'No sales recorded today yet.', rows: [], ...(missing.length ? { missing } : {}) };
}

// ── Not this week, holding, refusals ────────────────────────────────────────
async function laterReport(input, ctx) {
  const today = todayOf(ctx);
  const list = (await kept('h-boss_later')).sort((a, b) => a.data.back.localeCompare(b.data.back));
  const due = list.filter((r) => r.data.back <= today).length;
  return answer(
    !list.length ? 'Nothing is parked.' : due ? `${plural(due, 'parked thing')} back now.` : `${plural(list.length, 'thing')} parked, the first back ${list[0].data.back}.`,
    list.map((r) => `${r.data.what}: ${r.data.back <= today ? 'back now' : `back ${r.data.back}`}`));
}

async function refusedReport() {
  const list = await kept('h-boss_no');
  return answer(list.length ? `${plural(list.length, 'suggestion')} you told me to stop making.` : 'You have not told me to stop suggesting anything.', list.map((r) => r.data.what), {}, 15);
}

// ── Failures in plain words ─────────────────────────────────────────────────
const FIXES = [
  [/relation .* does not exist|column .* does not exist/i, 'the database is missing something new', 'press Run schema migration on Operations'],
  [/21610|texted stop|unsubscrib/i, 'that person has stopped our texts', 'ring them instead'],
  [/\b429\b|rate.?limit|quota|insufficient/i, 'the service says too many requests or out of credit', 'wait a while, then check that account\'s billing'],
  [/\b40[13]\b|unauthori[sz]ed|forbidden|api.?key|invalid.*token|authentic|sign.?in/i, 'a key or sign-in was refused', 'check that key in Vercel, or connect the account again'],
  [/time.?d? ?out|ECONN|ENOTFOUND|fetch failed|network|\b50[0234]\b|unavailable/i, 'the other service did not answer', 'try again later; if it keeps happening, queue it for the developer'],
  [/not set up|not configured|is not set|missing.*(key|secret|setting)/i, 'something is not set up', 'add the missing setting in Vercel']
];
export function plainFailure(raw) {
  const hit = FIXES.find(([re]) => re.test(String(raw || '')));
  if (hit) return { why: hit[1], fix: hit[2] };
  return { why: `an error I do not recognise (${text(raw, 90) || 'no detail recorded'})`, fix: 'I do not know the fix; ask me to queue it for the developer' };
}
async function failuresReport(input, ctx) {
  const days = Math.min(30, Math.max(1, Math.round(Number(input.days)) || 7));
  const since = new Date(nowOf(ctx).getTime() - days * 86400_000).toISOString();
  const found = [
    ...(await maybe('SELECT tool AS what, why, count(*)::int AS n FROM manager_tool_misses WHERE at >= $1 GROUP BY 1, 2', [since])).map((r) => ({ ...r, what: r.what.replace(/_/g, ' ') })),
    ...(await maybe(`SELECT job AS what, reason AS why, count(*)::int AS n FROM manager_auto_sends WHERE status = 'failed' AND at >= $1 GROUP BY 1, 2`, [since])).map((r) => ({ ...r, what: `the message job ${r.what.replace(/_/g, ' ')}` })),
    ...(await maybe('SELECT name AS what, last_error AS why, 1 AS n FROM cron_heartbeats WHERE last_status >= 400 AND last_run_at >= $1', [since])).map((r) => ({ ...r, what: `the scheduled job ${r.what}` }))
  ].sort((a, b) => b.n - a.n);
  return answer(found.length ? `${plural(found.length, 'kind')} of failure in ${days} days.` : `I have no failures recorded in ${days} days.`,
    found.map((f) => { const p = plainFailure(f.why); return `${f.what}${f.n > 1 ? `, ${f.n} times` : ''}: ${p.why}. Fix: ${p.fix}.`; }),
    { note: 'Only failures that were recorded. A message that failed and will be retried is not kept.' }, 6);
}

// ── Developer notes, grouped ────────────────────────────────────────────────
export function groupNotes(notes) {
  const groups = [];
  for (const n of notes) {
    const w = meaning(n.body);
    const g = groups.find((x) => {
      const both = w.filter((t) => x.words.includes(t)).length;
      return both && both / new Set([...w, ...x.words]).size >= 0.6;
    });
    if (g) g.notes.push(n); else groups.push({ words: w, notes: [n] });
  }
  return groups.sort((a, b) => b.notes.length - a.notes.length);
}
const devNotes = () => maybe(`SELECT id, body FROM manager_notes WHERE done_at IS NULL AND body LIKE 'DEV:%' ORDER BY id DESC LIMIT 300`);
async function devReport() {
  const notes = await devNotes();
  const groups = groupNotes(notes);
  const repeats = notes.length - groups.length;
  return answer(notes.length ? `${plural(notes.length, 'developer note')}, ${plural(groups.length, 'different thing')}${repeats ? `, ${plural(repeats, 'repeat')} to tidy` : ''}.` : 'No developer notes are open.',
    groups.map((g) => `${g.notes.length > 1 ? `Asked ${g.notes.length} times: ` : ''}${text(g.notes[0].body.replace(/^DEV:\s*/, ''), 160)}`), {}, 10);
}

// ── What it saved and got wrong ─────────────────────────────────────────────
async function weekSummary(now) {
  const since = new Date(now.getTime() - 7 * 86400_000).toISOString();
  const count = async (sql) => (await maybe(sql, [since]))[0]?.n || 0;
  const onCalls = await count('SELECT count(*)::int AS n FROM manager_undo WHERE undone_at IS NULL AND at >= $1');
  const alone = await count(`SELECT count(*)::int AS n FROM manager_actions WHERE via = 'auto' AND at >= $1`);
  const sends = await count(`SELECT count(*)::int AS n FROM manager_auto_sends WHERE status = 'sent' AND at >= $1`);
  const wrong = await mistakesTR({ days: 7 });
  const down = (await kept('h-boss_thumb')).filter((r) => r.data.rating === 'down' && r.at >= new Date(since)).length;
  const done = onCalls + alone + sends;
  const hours = Math.round((done * MINUTES_EACH) / 6) / 10;
  return {
    say: `This week: ${plural(done, 'recorded task')}, about ${hours} hours saved (an estimate), ${wrong.rows.length ? `${plural(wrong.rows.length, 'thing')} I got wrong` : 'no mistake I can detect'}.`,
    rows: [`${onCalls} on calls, ${alone} on my own, ${plural(sends, 'message')} sent`, ...wrong.rows, ...(down ? [`${plural(down, 'answer')} you gave a thumbs down`] : [])],
    note: `Hours are ${MINUTES_EACH} minutes a task, which nobody has timed. Money saved is not recorded, so I give none.`
  };
}
const weekReport = async (input, ctx) => weekSummary(nowOf(ctx));

// ── Its own cost ────────────────────────────────────────────────────────────
const PRICE = { input_tokens: 3, cache_creation_input_tokens: 3.75, cache_read_input_tokens: 0.3, output_tokens: 15 };

// WIRING: call once for every model answer on a real call or text.
export async function noteUsageBoss(usage, { now = new Date() } = {}) {
  if (!hasDb() || !usage) return;
  const usd = Object.entries(PRICE).reduce((a, [k, p]) => a + ((Number(usage[k]) || 0) * p) / 1e6, 0);
  if (!usd) return;
  try {
    await ensureStore();
    await query(`INSERT INTO manager_hundred (kind, ref, data) VALUES ('h-boss_usage', $1, jsonb_build_object('usd', $2::numeric, 'turns', 1))
      ON CONFLICT (kind, ref) DO UPDATE SET at = now(), data = jsonb_build_object(
        'usd', (manager_hundred.data->>'usd')::numeric + $2::numeric, 'turns', (manager_hundred.data->>'turns')::int + 1)`, [torontoToday(now), usd.toFixed(6)]);
  } catch (e) { console.error('h-boss usage note failed', e?.message || e); }
}

async function costReport(input, ctx) {
  const today = todayOf(ctx);
  const from = addDays(today, -6);
  const days = (await kept('h-boss_usage')).filter((r) => r.ref >= from && r.ref <= today);
  const usd = round2(days.reduce((a, r) => a + Number(r.data.usd || 0), 0));
  const turns = days.reduce((a, r) => a + Number(r.data.turns || 0), 0);
  const bills = await maybe(
    `SELECT COALESCE(NULLIF(vendor,''), 'unnamed') AS vendor, sum(amount)::float AS amount FROM expenses
      WHERE incurred_on BETWEEN $1::date AND $2::date AND (COALESCE(vendor,'') || ' ' || COALESCE(note,'')) ~* '(anthropic|claude|twilio|eleven ?labs|openai)'
      GROUP BY 1 ORDER BY 2 DESC`, [from, today]);
  const [call] = await maybe(
    `SELECT count(*)::int AS n, COALESCE(sum(COALESCE(realtime_seconds, GREATEST(0, date_part('epoch', ended_at - answered_at)))),0)::float AS secs
       FROM manager_calls WHERE (started_at ${TZ})::date BETWEEN $1::date AND $2::date AND trigger NOT IN ('text','rehearsal') AND answered_at IS NOT NULL`, [from, today]);
  const billed = round2(bills.reduce((a, r) => a + r.amount, 0));
  return answer(
    `Last 7 days: ${days.length ? `about US$${usd.toFixed(2)} of model use` : 'no model use has been counted'}, and ${bills.length ? `${money(billed)} of AI and phone charges at the bank` : 'no AI or phone charge at the bank'}.`,
    [
      ...bills.map((b) => `${b.vendor}: ${money(b.amount)}`),
      `${plural(call?.n || 0, 'call')}, about ${Math.round((call?.secs || 0) / 60)} minutes`,
      ...(days.length ? [`${turns} model answers counted since ${days.map((d) => d.ref).sort()[0]}`] : [])
    ],
    { note: 'Model use is estimated from tokens. Bank charges may be for earlier weeks or other use, so do not add the two.' });
}

// ── Connections, read only ──────────────────────────────────────────────────
export async function checkConnections({ env = process.env, fetchImpl = fetch, readTracker = null } = {}) {
  const ok = []; const bad = []; const unchecked = [];
  const get = async (label, configured, url, headers) => {
    if (!configured) return unchecked.push(`${label}: not set up`);
    try {
      const res = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(8000) });
      if (res.ok) return ok.push(label);
      const body = await res.text?.().catch(() => '') || '';
      if (/restricted_api_key/.test(body)) return unchecked.push(`${label}: the key only sends, so I cannot test it without sending`);
      const p = plainFailure(`${res.status}`);
      bad.push(`${label}: ${p.why}. Fix: ${p.fix}.`);
    } catch (e) { const p = plainFailure(e?.message); bad.push(`${label}: ${p.why}. Fix: ${p.fix}.`); }
    return null;
  };
  try { await query('SELECT 1'); ok.push('database'); } catch (e) { bad.push(`database: ${plainFailure(e?.message).why}. Fix: check the database.`); }
  await get('AI model', !!env.ANTHROPIC_API_KEY, 'https://api.anthropic.com/v1/models?limit=1', { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' });
  const sid = env.TWILIO_ACCOUNT_SID;
  await get('phone and texts', !!(sid && env.TWILIO_AUTH_TOKEN), `https://api.twilio.com/2010-04-01/Accounts/${sid}.json`,
    { Authorization: 'Basic ' + Buffer.from(`${sid}:${env.TWILIO_AUTH_TOKEN}`).toString('base64') });
  await get('voice', !!env.ELEVENLABS_API_KEY, 'https://api.elevenlabs.io/v1/models', { 'xi-api-key': env.ELEVENLABS_API_KEY });
  await get('email', !!env.RESEND_API_KEY, 'https://api.resend.com/domains', { Authorization: `Bearer ${env.RESEND_API_KEY}` });
  if (!env.GOOGLE_CREDENTIALS || !env.SHEET_ID) unchecked.push('tracker: not set up');
  else {
    try { await (readTracker || (await import('./sheets')).readTrackerRows)(); ok.push('tracker'); }
    catch (e) { const p = plainFailure(e?.message); bad.push(`tracker: ${p.why}. Fix: ${p.fix}.`); }
  }
  try {
    const heartbeats = await maybe('SELECT * FROM cron_heartbeats');
    const { evaluateHealth } = await import('./health');
    const jobs = evaluateHealth({ heartbeats, env }).bad.filter((l) => /never succeeded|last success/.test(l));
    if (jobs.length) bad.push(...jobs.map((l) => `scheduled job ${l}`));
    else if (heartbeats.length) ok.push('scheduled jobs');
  } catch (e) { unchecked.push(`scheduled jobs: ${text(e?.message, 80)}`); }
  return { ok, bad, unchecked };
}
async function connectionsReport(input, ctx) {
  const r = await checkConnections(ctx.check || {});
  return answer(r.bad.length ? `${plural(r.bad.length, 'connection')} broken.` : `${plural(r.ok.length, 'connection')} working, none broken that I could test.`,
    [...r.bad, ...r.unchecked], { working: r.ok }, 8);
}

// ── Meetings: five items, what changed first ────────────────────────────────
async function lastMeeting() {
  return (await kept('h-boss_meeting'))[0] || null;
}
async function snapshot(ctx) {
  const { list } = await waitingDecisions();
  const { items } = await myPromises({ today: todayOf(ctx) });
  return { at: nowOf(ctx).toISOString(), waiting: list.map((d) => d.key), late: items.filter((i) => i.late > 0).map((i) => i.key) };
}
async function changedSince(ctx) {
  const last = await lastMeeting();
  if (!last) return 'What changed: this is the first meeting I have on record, so nothing to compare yet.';
  const now = await snapshot(ctx);
  const was = new Set(last.data.waiting || []);
  const answered = [...was].filter((k) => !now.waiting.includes(k)).length;
  const fresh = now.waiting.filter((k) => !was.has(k)).length;
  const [s] = await maybe(`SELECT COALESCE(sum(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)),0)::float AS v FROM orders o WHERE ${SALE('o')} AND o.created_at > $1::timestamptz`, [last.data.at]);
  const [a] = await maybe('SELECT count(*)::int AS n FROM manager_actions WHERE at > $1::timestamptz', [last.data.at]);
  return `What changed since ${last.ref}: ${money(s?.v || 0)} sold before tax, ${answered} of your questions closed, ${fresh} new, ${now.late.length} of yours late (was ${(last.data.late || []).length}), ${plural(a?.n || 0, 'thing')} done by me on my own.`;
}
async function meetingReport(input, ctx) {
  const changed = await changedSince(ctx);
  const { reviewAgenda } = await import('./manager-next40-time');
  const r = await reviewAgenda(ctx);
  const { marketingSnapshot, doTheseFirst } = await import('./manager-marketing');
  const m = await marketingSnapshot().catch(() => null);
  const marketing = m
    ? { report_of: m.covers, hours_old: m.hoursOld, do_these_first: doTheseFirst(m.text) }
    : 'No marketing report could be read today.';
  return answer('Five items, one at a time. First, what changed.', [changed, ...r.agenda.slice(0, 4)],
    { missing: r.missing, marketing, note: 'After the first item, sum up the marketing report in three short sentences: the actions that matter and how old it is. When he tells you to do one, do it with your tools or assign it to a person, and say plainly if it needs a screen you cannot reach. At the end, boss_do meeting_done, so the next one can say what changed.' }, 5);
}

// ── Thumbs ──────────────────────────────────────────────────────────────────
// WIRING: call with every thing he says; a "thumbs up/down" is kept without a second yes.
export async function hearThumbBoss(call, heard) {
  const m = String(heard || '').match(/\bthumbs?[\s-]+(up|down)\b/i);
  if (!m || !hasDb()) return null;
  const last = [...(call?.log || [])].reverse().find((x) => x.role === 'assistant');
  const about = typeof last?.content === 'string' ? last.content
    : (last?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join(' ');
  const rating = m[1].toLowerCase();
  await keep('h-boss_thumb', `${call?.id || 0}:${Date.now()}`, { rating, about: text(about, 200) }, call?.caller || 'Owner');
  return `He gave a thumbs ${rating}; it is noted. ${rating === 'down' ? 'Ask in a few words what was wrong.' : 'Just say thanks in two words.'}`;
}
async function thumbsReport(input, ctx) {
  const since = new Date(nowOf(ctx).getTime() - 30 * 86400_000);
  const list = (await kept('h-boss_thumb')).filter((r) => r.at >= since);
  const down = list.filter((r) => r.data.rating === 'down');
  return answer(list.length ? `${list.length - down.length} thumbs up and ${down.length} down in 30 days.` : 'No thumbs recorded in 30 days.',
    down.filter((r) => r.data.about).map((r) => `Down: ${r.data.about}`), {}, 5);
}

// ── Writes: his own words, after a yes ──────────────────────────────────────
const need = (v, ask) => { const s = text(v); if (!s) throw new Plain(ask); return s; };
const done = (line, detail = {}) => ({ line, detail });

async function findKept(kind, what, missing) {
  const rows = (await kept(kind)).filter((r) => covers(r.data.what, what));
  if (!rows.length) throw new Plain(missing);
  if (rows.length > 1) throw new Plain(`Which one: ${rows.slice(0, 4).map((r) => r.data.what).join('; ')}?`);
  return rows[0];
}

const PLAN = {
  answered: async (input, ctx) => {
    const question = need(input.question, 'What was the question?');
    const said = need(input.answer, 'What was the answer?');
    return { verb: `remember that to "${question}" you said "${said}", and not ask again`, run: async () => {
      await keep('h-boss_answer', idOf(question), { question, answer: said, day: todayOf(ctx) }, ctx.caller);
      return done('remembered your answer');
    } };
  },
  hold: async (input, ctx) => {
    const what = need(input.what, 'Hold what?');
    return { verb: `hold "${what}" for the evening summary`, run: async () => {
      await keep('h-boss_hold', idOf(what), { what, day: todayOf(ctx) }, ctx.caller);
      return done('held. It comes in the evening email if that job is switched on', { what });
    } };
  },
  not_this_week: async (input, ctx) => {
    const what = need(input.what, 'Park what?');
    const today = todayOf(ctx);
    const back = input.back ? text(input.back) : nextMonday(today);
    if (!isDay(back) || back <= today) throw new Plain('Which later day should I bring it back?');
    return { verb: `leave "${what}" alone until ${back}`, run: async () => {
      await keep('h-boss_later', idOf(what), { what, back }, ctx.caller);
      return done(`parked until ${back}`, { what, back });
    } };
  },
  bring_back: async (input) => {
    const row = await findKept('h-boss_later', need(input.what, 'Bring back what?'), 'I have nothing parked like that.');
    return { verb: `bring "${row.data.what}" back now`, run: async () => { await forget('h-boss_later', row.ref); return done('it is back on the list'); } };
  },
  stop_suggesting: async (input, ctx) => {
    const what = need(input.what, 'Stop suggesting what?');
    return { verb: `stop suggesting "${what}"`, run: async () => { await keep('h-boss_no', idOf(what), { what, day: todayOf(ctx) }, ctx.caller); return done('I will not suggest that again'); } };
  },
  suggest_again: async (input) => {
    const row = await findKept('h-boss_no', need(input.what, 'Suggest what again?'), 'You have not told me to stop suggesting that.');
    return { verb: `allow suggestions about "${row.data.what}" again`, run: async () => { await forget('h-boss_no', row.ref); return done('I may suggest it again'); } };
  },
  dev_tidy: async () => {
    const extra = groupNotes(await devNotes()).flatMap((g) => g.notes.slice(1).map((n) => n.id));
    if (!extra.length) throw new Plain('There are no repeated developer notes.');
    return { verb: `close ${plural(extra.length, 'repeated developer note')}, keeping the newest of each. Nothing is deleted`, run: async () => {
      await query('UPDATE manager_notes SET done_at = now() WHERE id = ANY($1::int[]) AND done_at IS NULL', [extra]);
      return done(`closed ${plural(extra.length, 'repeated note')}`, { ids: extra });
    } };
  },
  meeting_done: async (input, ctx) => ({ verb: 'mark this meeting done, so the next one starts with what changed', run: async () => {
    await keep('h-boss_meeting', todayOf(ctx), await snapshot(ctx), ctx.caller);
    return done('meeting noted');
  } }),
  thumbs: async (input, ctx) => {
    if (!['up', 'down'].includes(input.rating)) throw new Plain('Thumbs up or down?');
    return { verb: `note a thumbs ${input.rating}`, run: async () => {
      await keep('h-boss_thumb', `say:${nowOf(ctx).getTime()}`, { rating: input.rating, about: text(input.what, 200) }, ctx.caller);
      return done(`noted your thumbs ${input.rating}`);
    } };
  }
};

// ── Scheduled. To the owner only; plans only read. ──────────────────────────
const item = (ref, subject, lines) => ({
  ref, channel: 'email', to: SERVICE_EMAIL, subject, label: subject, body: lines.join('\n'),
  html: `<p>${lines.map(esc).join('<br>')}</p>`
});
const sentBits = async (jobs) => new Set((await maybe('SELECT ref FROM manager_auto_sends WHERE job = ANY($1::text[])', [jobs])).flatMap((r) => String(r.ref).split('.')));
// Each thing is mailed once: the ref lists what is in the message.
async function once(jobs, things, subject, foot = []) {
  const sent = await sentBits(jobs);
  const take = things.filter((t) => !sent.has(idOf(t.key))).slice(0, 25);
  if (!take.length) return [];
  return [item(take.map((t) => idOf(t.key)).join('.'), subject(take.length), [...take.map((t) => t.line), ...foot])];
}

async function batchJob({ now = new Date() } = {}) {
  const { open } = await batchList(torontoToday(now));
  return once(BATCH_JOBS, open.map((d) => ({ key: d.key, line: `${d.ask} My pick: ${d.pick}.` })),
    (n) => `${plural(n, 'question')} for your yes or no`, [IF_SILENT, 'Ring me and say "my decisions".']);
}

export const PLANS = {
  'h-boss_batch_am': batchJob,
  'h-boss_batch_pm': batchJob,
  'h-boss_evening': async () => once(['h-boss_evening'],
    (await kept('h-boss_hold')).map((r) => ({ key: `${r.ref}:${r.data.day}`, line: r.data.what })), (n) => `${plural(n, 'thing')} held for this evening`, ['None of it was urgent.']),
  'h-boss_back': async ({ now = new Date() } = {}) => {
    const today = torontoToday(now);
    return once(['h-boss_back'], (await kept('h-boss_later')).filter((r) => r.data.back <= today).map((r) => ({ key: `${r.ref}:${r.data.back}`, line: r.data.what })),
      (n) => `${plural(n, 'thing')} you parked is back`);
  },
  'h-boss_week': async ({ now = new Date() } = {}) => {
    const w = await weekSummary(now);
    return [item(torontoToday(now), 'What I saved you and what I got wrong', [w.say, ...w.rows, w.note])];
  },
  'h-boss_connections': async ({ now = new Date(), check = {} } = {}) => {
    const r = await checkConnections(check);
    return r.bad.length ? [item(torontoToday(now), `${plural(r.bad.length, 'connection')} broken`, r.bad)] : [];
  }
};

// ── Doors ───────────────────────────────────────────────────────────────────
const READ = {
  batch: batchReport, patterns: patternsReport, asked: askedReport, today: todayReport, later: laterReport,
  failures: failuresReport, dev_notes: devReport, week: weekReport, refused: refusedReport,
  connections: connectionsReport, meeting: meetingReport, cost: costReport, thumbs: thumbsReport
};

const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('h-boss failed', e?.message || e);
  return { error: `I could not do that (${e?.message || 'unknown error'}).` };
};
async function planAction(input, ctx) {
  if (ctx.caller !== 'Owner') throw new Plain('Only the owner, on his own line, can do that.');
  const plan = Object.hasOwn(PLAN, input.action) ? PLAN[input.action] : null;
  if (!plan) throw new Plain(`Which one? ${ACTIONS.join(', ')}.`);
  if (!hasDb()) throw new Plain('I cannot reach the records right now.');
  return plan(input, ctx);
}

export async function precheck(name, input = {}, ctx = {}) {
  if (!GATED.has(name)) return null;
  try { await planAction(input, ctx); return null; } catch (e) { return failed(e); }
}

export async function readBack(name, input = {}, ctx = {}) {
  if (!GATED.has(name)) return name;
  try { return (await planAction(input, { caller: 'Owner', ...ctx })).verb; }
  catch (e) { return `nothing yet, because: ${failed(e).error}`; }
}

export async function run(name, input = {}, ctx = {}, said = async () => {}) {
  try {
    if (name === 'boss_look') {
      const report = Object.hasOwn(READ, input.report) ? READ[input.report] : null;
      if (!report) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      if (OWNER_REPORTS.has(input.report) && ctx.caller !== 'Owner') return { error: 'That is only for the owner, on his own line.' };
      if (!hasDb()) return { error: 'I cannot reach the records right now.' };
      return { report: input.report, ...(await report(input, ctx)) };
    }
    if (name === 'boss_do') {
      const plan = await planAction(input, ctx);
      if (ctx.dry) return { ok: true, said: `I would ${plan.verb}` };
      const r = await plan.run();
      await said(ctx.callId, ctx.dept, name, r.line, r.detail);
      return { ok: true, said: r.line };
    }
    return { error: 'Unknown tool.' };
  } catch (e) { return failed(e); }
}

const idea = (how, use, note) => ({ how, use, note });
export const IDEAS = {
  81: idea('job', 'h-boss_batch_am', 'Waiting yes/no questions are emailed as one list morning and afternoon (h-boss_batch_pm), each once; also boss_look batch.'),
  82: idea('report', 'patterns', 'Offers a recommend-yes rule after five yeses and no no; it never approves anything itself.'),
  83: idea('report', 'batch', 'Every batched question has a pick from his own past answers, or a labelled rule of thumb; RULES covers spoken questions.'),
  84: idea('report', 'asked', 'Searches his saved answers, parked items, refusals, decisions and rules before asking; the batch emails each question once.'),
  85: idea('existing', 'log_decision', 'The dated decision log already exists (log_decision and decisions).'),
  86: idea('existing', 'RULES', 'The call prompt already asks for two short sentences; RULES tightens it to one sentence first.'),
  87: idea('report', 'batch', 'Says that with no answer it stays waiting and nothing changes, which is what happens.'),
  88: idea('job', 'h-boss_evening', 'Things put on hold (boss_do hold) arrive in one evening email.'),
  89: idea('report', 'today', 'One line of today\'s pre-tax sales, with gross profit for the owner only and units with no cost named.'),
  90: idea('action', 'not_this_week', 'Parked until a day (default next Monday), left out of the batch, and h-boss_back brings it back.'),
  91: idea('existing', 'trust_check', 'trust_check freshness and the data_warning on lookups cover stock, bank, e-transfers, leads and vans only.'),
  92: idea('report', 'failures', 'Recorded failures in plain words with a fix; an unknown error is called unknown.'),
  93: idea('report', 'dev_notes', 'Groups open DEV: notes by wording and boss_do dev_tidy closes the repeats without deleting.'),
  94: idea('job', 'h-boss_week', 'Friday email of tasks done, estimated hours saved and detected mistakes; money saved is not recorded.'),
  95: idea('action', 'stop_suggesting', 'What he refuses is kept, left out of rule offers and checked before suggesting.'),
  96: idea('job', 'h-boss_connections', 'Read-only morning checks of database, model, phone, voice, email, tracker and scheduled jobs; emails only on a fault.'),
  97: idea('report', 'meeting', 'Never more than five items, reusing the existing weekly review agenda.'),
  98: idea('report', 'meeting', 'The first item is what changed since the last meeting marked with meeting_done.'),
  99: idea('report', 'cost', 'Bank charges and call minutes for seven days; model tokens count only once noteUsageBoss is wired in.'),
  100: idea('action', 'thumbs', 'Thumbs are recorded and reported; hearThumbBoss wired into the call records a spoken one without a second yes.')
};
