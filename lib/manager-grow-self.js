// The Manager looking at itself: how its calls went, what it costs, which
// abilities nobody uses, a practice vacation day, one missing rule a day, and
// whether its phone line would answer.
//
// TWO tools. `self_check` only reads. `self_set` switches a tool off or on, or
// skips a question, and runs after a yes. No model is called and nothing here
// rings, texts or emails anybody: the two jobs (both OFF by default) hand their
// message to the ordinary runner.
//
// Do NOT import manager-call, manager-tools or manager-auto* at the top: they
// merge these in. They are loaded inside the functions that need them.
import { hasDb, query } from './db';
import { torontoToday, money, round2, SERVICE_EMAIL } from './constants';
import { getSetting, setSetting, getSettingStrict } from './settings';
import { priceInvoice } from './invoices';
import { getMany } from './inventory';
import { decorate } from './pricing';
import { consignmentFloorProblem } from './consignment';
import { DISCOUNT_REASON } from './flat-discount';
import { activeMandate, LIMITS, FLAGS, MONEY_AREAS, describe, NAMES_VM } from './manager-mandate';
import { NAMES_VA, runDiscounts } from './manager-vac-decide';
import { NAMES_VD, runToolVD } from './manager-vac-day';
import { NAMES_VY, lateInvoices, freezeState, supplierWeek, payrollSheet, bankWatch } from './manager-vac-money';
import { NAMES_VC, runToolVC, salesPace } from './manager-vac-customers';
import { NAMES_VP } from './manager-vac-people';

const OWNER_ONLY = 'That is only for the owner, on his own line.';
const OFF_KEY = 'manager_gh_tools_off';
const SKIP_KEY = 'manager_gh_skipped_questions';
export const SLOW_MS = 8000;
export const MINUTES_EACH = 3;

const text = (v, max = 300) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const words = (name) => String(name).replace(/_/g, ' ');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nowOf = (ctx) => ctx.now || new Date();
const all = async (sql, params) => (await query(sql, params)).rows;
// A table that was never created means nothing was recorded; anything else is a real fault.
const maybe = async (sql, params) => {
  try { return await all(sql, params); } catch (e) {
    if (/does not exist/i.test(e?.message || '')) return [];
    throw e;
  }
};
const daysIn = (input, fallback) => Math.min(180, Math.max(1, Math.round(Number(input.days)) || fallback));
const sinceIso = (now, days) => new Date(now.getTime() - days * 86400_000).toISOString();
const when = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(d));

// ═══ 35. Marking its own calls ═══════════════════════════════════════════════
const FILLER = new Set('a an the to of is it and or i you me my we can do what whats how hey ok okay um uh so that this please tell give'.split(' '));
const meaning = (s) => new Set(String(s || '').replace(/\n\(.*$/s, '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !FILLER.has(w)));
export function repeatsIn(log = []) {
  const said = (log || []).filter((m) => m?.role === 'user' && typeof m.content === 'string').map((m) => meaning(m.content));
  let n = 0;
  for (let i = 1; i < said.length; i++) {
    if (said[i].size < 3) continue;
    const again = said.slice(0, i).some((a) => {
      const both = [...said[i]].filter((w) => a.has(w)).length;
      return both / new Set([...a, ...said[i]]).size >= 0.7;
    });
    if (again) n += 1;
  }
  return n;
}

export async function scoreCalls({ days = 14, now = new Date() } = {}) {
  const since = sinceIso(now, days);
  const calls = await maybe(
    `SELECT id, status, turns, pending, log, actions, started_at, answered_at FROM manager_calls
      WHERE started_at >= $1 AND trigger NOT IN ('text','rehearsal') AND (answered_at IS NOT NULL OR turns > 0)
      ORDER BY id DESC LIMIT 200`, [since]);
  const ids = calls.map((c) => c.id);
  if (!ids.length) return [];
  const by = (rows) => rows.reduce((m, r) => m.set(r.call_id, [...(m.get(r.call_id) || []), r]), new Map());
  const misses = by(await maybe('SELECT call_id, tool FROM manager_tool_misses WHERE call_id = ANY($1::int[])', [ids]));
  const fixes = by(await maybe('SELECT call_id FROM manager_corrections WHERE call_id = ANY($1::int[])', [ids]));
  const times = by(await maybe('SELECT call_id, ms, failed FROM manager_turn_times WHERE call_id = ANY($1::int[])', [ids]));
  const drops = by(await maybe('SELECT call_id, fault FROM manager_call_drops WHERE call_id = ANY($1::int[])', [ids]));
  return calls.map((c) => {
    const faults = [];
    let lost = 0;
    const mark = (n, each, most, line) => { if (n) { lost += Math.min(most, n * each); faults.push(line); } };
    const miss = misses.get(c.id) || [];
    mark(miss.length, 10, 30, `${[...new Set(miss.map((m) => words(m.tool)))].slice(0, 3).join(', ')} failed`);
    const fix = (fixes.get(c.id) || []).length;
    mark(fix, 15, 30, `you corrected me ${plural(fix, 'time')}`);
    const again = repeatsIn(c.log);
    mark(again, 10, 20, `you had to ask again ${plural(again, 'time')}`);
    const t = times.get(c.id) || [];
    const failedTurns = t.filter((x) => x.failed).length;
    mark(failedTurns, 10, 30, `I lost ${plural(failedTurns, 'answer')}`);
    const slow = t.filter((x) => x.ms > SLOW_MS).length;
    mark(slow, 5, 20, `${plural(slow, 'answer')} took over ${SLOW_MS / 1000} seconds`);
    const figures = (c.actions || []).filter((a) => a?.tool === 'figure_check').length;
    mark(figures, 10, 20, `I said ${plural(figures, 'figure')} I could not match`);
    if (drops.has(c.id) || c.status === 'failed') { lost += 25; faults.push('the call broke'); }
    else if (c.pending) { lost += 10; faults.push('it ended with my question unanswered'); }
    else if (c.answered_at && !c.turns) { lost += 10; faults.push('you hung up before saying anything'); }
    return { id: c.id, at: c.started_at, score: Math.max(0, 100 - lost), faults };
  });
}

async function callsReport(input, ctx) {
  const days = daysIn(input, 14);
  const scored = await scoreCalls({ days, now: nowOf(ctx) });
  if (!scored.length) return { headline: `I have no calls to mark in the last ${days} days.`, rows: [] };
  const avg = Math.round(scored.reduce((a, c) => a + c.score, 0) / scored.length);
  const bad = scored.filter((c) => c.faults.length).sort((a, b) => a.score - b.score);
  return {
    headline: `${plural(scored.length, 'call')} in ${days} days, average ${avg} out of 100. ${bad.length ? `${bad.length} had a fault.` : 'No fault I can detect.'}`,
    rows: bad.slice(0, 5).map((c) => `${when(c.at)}: ${c.score}. ${c.faults.join('; ')}`),
    note: 'Marked by fixed rules on what was recorded. A wrong answer you did not challenge is not in it, and only the end of each call is kept.'
  };
}

// ═══ 36. Cost against time saved ═════════════════════════════════════════════
const VENDORS = '(anthropic|claude|twilio|eleven ?labs|openai)';
async function costReport(input, ctx) {
  const month = /^\d{4}-\d{2}$/.test(input.month || '') ? input.month : torontoToday(nowOf(ctx)).slice(0, 7);
  const first = `${month}-01`;
  const inMonth = (col) => `(${col} AT TIME ZONE 'America/Toronto')::date >= $1::date AND (${col} AT TIME ZONE 'America/Toronto')::date < ($1::date + interval '1 month')`;
  const spend = await maybe(
    `SELECT COALESCE(NULLIF(vendor,''), 'unnamed') AS vendor, sum(amount)::float AS amount, count(*)::int AS n FROM expenses
      WHERE incurred_on >= $1::date AND incurred_on < ($1::date + interval '1 month') AND (COALESCE(vendor,'') || ' ' || COALESCE(note,'')) ~* $2
      GROUP BY 1 ORDER BY 2 DESC`, [first, VENDORS]);
  const total = round2(spend.reduce((a, r) => a + r.amount, 0));
  const [call = {}] = await maybe(
    `SELECT count(*)::int AS n, COALESCE(sum(COALESCE(realtime_seconds, GREATEST(0, date_part('epoch', ended_at - answered_at)))),0)::float AS secs
       FROM manager_calls WHERE ${inMonth('started_at')} AND trigger NOT IN ('text','rehearsal') AND answered_at IS NOT NULL`, [first]);
  const [practice = {}] = await maybe(`SELECT COALESCE(sum(cost_usd),0)::float AS usd FROM manager_rehearsals WHERE ${inMonth('created_at')}`, [first]);
  const count = async (sql) => (await maybe(sql, [first]))[0]?.n || 0;
  const onCalls = await count(`SELECT count(*)::int AS n FROM manager_undo WHERE undone_at IS NULL AND ${inMonth('at')}`);
  const alone = await count(`SELECT count(*)::int AS n FROM manager_actions WHERE via = 'auto' AND ${inMonth('at')}`);
  const sends = await count(`SELECT count(*)::int AS n FROM manager_auto_sends WHERE status = 'sent' AND ${inMonth('at')}`);
  const done = onCalls + alone + sends;
  const each = Number(input.minutes_each) > 0 && Number(input.minutes_each) <= 60 ? Number(input.minutes_each) : MINUTES_EACH;
  const hours = Math.round((done * each) / 6) / 10;
  return {
    headline: `${month}: ${spend.length ? `${money(total)} of recorded AI and phone bills` : 'no AI or phone bill is recorded'}, against an estimated ${hours} hours saved.`,
    rows: [
      ...spend.slice(0, 4).map((r) => `${r.vendor}: ${money(r.amount)} (${plural(r.n, 'charge')})`),
      `${plural(call.n || 0, 'call')}, about ${Math.round((call.secs || 0) / 60)} minutes`,
      `${done} recorded tasks: ${onCalls} on calls, ${alone} on my own, ${plural(sends, 'message')} sent`,
      ...(practice.usd ? [`Practice calls: about US$${round2(practice.usd)} of that, estimated from tokens`] : [])
    ],
    note: `Hours saved is an ESTIMATE: ${each} minutes for each recorded task, which nobody has timed. Bills are only what the bank or books show by vendor name, and may include use that is not me.`
  };
}

// ═══ 37. Abilities nobody uses ═══════════════════════════════════════════════
// Never switched off: ending a call, undo and approvals, vacation and stand-in,
// the correction rule, and this pair (or nothing could be switched back on).
const KEEP = new Set([
  'end_call', 'switch_department', 'phone_option', 'remember_rule', 'request_code_change',
  'trust_check', 'trust_act', 'pending_approvals', 'decide_approval', 'self_check', 'self_set',
  ...NAMES_VM, ...NAMES_VA, ...NAMES_VD, ...NAMES_VY, ...NAMES_VC, ...NAMES_VP
]);
export const canDisableGH = (name) => !KEEP.has(name) && !/vacation|stand_?in|confirm|approv|end_call|cover_|undo/i.test(String(name));
// The tools declared inside manager-call.js, which does not export them.
const CORE = ['issue_details', 'set_photo_from_model', 'run_inventory_sync', 'stale_stops_preview', 'close_stale_stops', 'run_backup_now', 'pull_meta_leads', 'cda_status', 'mark_handled', 'snooze_issue', 'add_note', 'email_details'];
async function offeredTools(ctx) {
  if (ctx.tools) return ctx.tools;
  const { TOOLS } = await import('./manager-tools');
  return [...new Set([...CORE, ...TOOLS.map((t) => t.name)])];
}

async function offMap(strict = false) {
  const v = await (strict ? getSettingStrict : getSetting)(OFF_KEY, {});
  return v && typeof v === 'object' ? v : {};
}
/** For the wiring: tools he switched off. Fails open (an empty set). */
export async function disabledToolsGH() {
  try { return new Set(Object.keys(await offMap()).filter(canDisableGH)); }
  catch { return new Set(); }
}

export async function usedTools({ days = 60, now = new Date() } = {}) {
  const since = sinceIso(now, days);
  const rows = [
    ...await maybe('SELECT DISTINCT tool FROM manager_undo WHERE at >= $1', [since]),
    ...await maybe('SELECT DISTINCT tool FROM manager_tool_misses WHERE at >= $1', [since]),
    ...await maybe('SELECT DISTINCT tool FROM manager_last_known WHERE at >= $1', [since]),
    ...await maybe(`SELECT DISTINCT a->>'tool' AS tool FROM manager_calls c, jsonb_array_elements(c.actions) a WHERE c.started_at >= $1 AND c.trigger <> 'rehearsal'`, [since])
  ];
  const used = new Set(rows.map((r) => r.tool).filter(Boolean));
  const logs = await maybe(`SELECT log FROM manager_calls WHERE started_at >= $1 AND trigger <> 'rehearsal'`, [since]);
  for (const { log } of logs) for (const m of log || []) if (Array.isArray(m?.content)) for (const c of m.content) if (c?.type === 'tool_use') used.add(c.name);
  return { used, calls: logs.length };
}

async function unusedReport(input, ctx) {
  const days = daysIn(input, 60);
  const tools = await offeredTools(ctx);
  const { used, calls } = await usedTools({ days, now: nowOf(ctx) });
  const off = await disabledToolsGH();
  const idle = tools.filter((t) => !used.has(t) && !off.has(t) && canDisableGH(t));
  const offRows = off.size ? { switched_off: [...off].map(words) } : {};
  if (calls < 5) return { headline: `Only ${plural(calls, 'call')} recorded in ${days} days, too few to say what is unused.`, rows: [], ...offRows };
  return {
    headline: `${idle.length} of ${tools.length} abilities have no recorded use in ${days} days.`,
    rows: idle.slice(0, 8).map(words), tools: idle.slice(0, 8), more: Math.max(0, idle.length - 8), ...offRows,
    note: 'Looking something up is often not recorded, so some of these may have been used. I only propose; say which to switch off.'
  };
}

// ═══ 38. A practice vacation day ═════════════════════════════════════════════
// No mandate row is ever made. The existing dry paths are used where they run
// without one; the permission checks are applied here to the limits he gives.
function limitsFrom(input) {
  const limits = {};
  for (const k of Object.keys(LIMITS)) if (Number(input[k]) > 0) limits[k] = round2(Number(input[k]));
  const flags = {};
  for (const k of Object.keys(FLAGS)) flags[k] = input[k] === true;
  return { limits, flags };
}
function practiceJudge(m, area, amount, spent) {
  const cap = m.limits[area] || 0;
  if (!cap) return `you gave no ${area} limit`;
  if (!(amount > 0)) return 'I do not know how much it is';
  if (amount > cap) return `${money(amount)} is over the ${money(cap)} limit`;
  if (!MONEY_AREAS.includes(area)) return null;
  if (!m.limits.daily_total) return 'you gave no daily total';
  if (spent.total + amount > m.limits.daily_total) return `it would pass the daily total of ${money(m.limits.daily_total)}`;
  return null;
}
// The same sums as manager-vac-decide's sizeDiscount, which is not exported.
async function discountSize(payload) {
  const { lineItems } = priceInvoice(payload.items || [], { addHst: !!payload.addHst, taxInclusive: !!payload.taxInclusive && !!payload.addHst, onDate: payload.invoiceDate || null });
  const credits = lineItems.filter((l) => l.kind === 'discount').reduce((t, l) => t + Math.abs(Number(l.amount) || 0), 0);
  const units = lineItems.filter((l) => !['service', 'discount', 'trade_in'].includes(l.kind));
  if (!units.length || units.some((l) => !l.sku)) return { amount: 0, block: 'a line is not tied to a unit' };
  if (lineItems.some((l) => l.kind === 'trade_in')) return { amount: 0, block: 'there is a trade-in on it' };
  const skus = units.map((l) => text(l.sku));
  const listed = new Map((await decorate(await getMany(skus), null)).map((u) => [text(u.id).toUpperCase(), Number(u.price)]));
  const by = new Map((await all('SELECT upper(sku) AS sku, price, cost FROM products WHERE upper(sku) = ANY($1)', [skus.map((s) => s.toUpperCase())])).map((r) => [r.sku, r]));
  let off = credits; let charged = -credits; let cost = 0; let block = '';
  for (const l of units) {
    const k = text(l.sku).toUpperCase();
    const ask = listed.get(k) ?? Number(by.get(k)?.price);
    if (!(ask > 0)) { block = 'a unit has no website price'; continue; }
    off += Math.max(0, ask - Number(l.amount));
    charged += Number(l.amount);
    if (by.get(k)?.cost == null) block = 'a unit has no cost on record';
    else cost += Number(by.get(k).cost);
  }
  if (!block && charged < cost) block = 'it sells under what the units cost';
  if (!block && (await consignmentFloorProblem(lineItems))) block = 'it is under what we owe the vendor';
  return { amount: round2(off), block };
}

export async function practiceDay(input = {}, { now = new Date() } = {}) {
  const m = limitsFrom(input);
  const live = await activeMandate(now);
  const out = [];
  const blind = [];
  const spent = { total: 0 };
  const add = (area, would, line) => out.push({ area, would, line });
  const part = async (label, fn) => {
    try { await fn(); } catch (e) {
      console.error(`practice day: ${label}`, e?.message || e);
      blind.push(label);
    }
  };
  const ctx = { caller: 'Owner', now, dry: true };

  await part('discounts', async () => {
    const waiting = await maybe(`SELECT id, requested_name, requested_by, customer, total, reason, payload FROM invoice_approval_requests WHERE status = 'pending' ORDER BY requested_at, id`);
    for (const r of waiting) {
      const size = r.payload?.kind ? { amount: 0, block: 'it changes a sale already on the books' }
        : String(r.reason || '').startsWith(DISCOUNT_REASON) ? await discountSize(r.payload || {}) : { amount: 0, block: 'it is under what we owe the vendor' };
      const no = size.block || practiceJudge(m, 'discount', size.amount, spent);
      if (!no) spent.total = round2(spent.total + size.amount);
      add('discounts', no ? 'hold' : 'do', `${no ? 'Hold' : 'Approve and send the invoice for'} ${r.customer || 'a customer'}'s sale, ${money(size.amount)} off${no ? `: ${no}` : ''}`);
    }
  });
  await part('refunds and goodwill', async () => {
    for (const c of await maybe(`SELECT id, customer, good_kind, good_amount::float AS amount FROM manager_vc_complaints WHERE status = 'open' AND good_kind IS NOT NULL AND COALESCE(good_status,'') <> 'done' ORDER BY id`)) {
      const area = c.good_kind === 'refund' ? 'refund' : 'goodwill';
      const no = practiceJudge(m, area, c.amount, spent);
      if (!no) spent.total = round2(spent.total + c.amount);
      add('refunds', no ? 'hold' : 'do', `${no ? 'Hold' : 'Approve'} ${money(c.amount || 0)} ${area} for ${c.customer}${no ? `: ${no}` : ''}`);
    }
  });
  await part('late invoices', async () => {
    const ready = (await lateInvoices({ now })).ready.filter((r) => r.brand === 'bargain_bay');
    const usual = !!(await getSetting('manager_auto', null))?.payment_reminder?.on;
    for (const r of ready) {
      const no = !m.flags.chase_invoices ? 'you did not let me chase' : usual ? 'the ordinary reminder job is on, so mine stays out' : null;
      add('reminders', no ? 'hold' : 'do', `${no ? 'Not send' : 'Email'} reminder ${r.step} on ${r.number}, ${money(r.balance)}${no ? `: ${no}` : ''}`);
    }
  });
  await part('runs', async () => {
    const assign = await runToolVD('standin_do', { action: 'assign_runs' }, ctx);
    if (assign.said) add('runs', m.flags.move_work ? 'do' : 'hold', `${m.flags.move_work ? '' : 'Not move work, but could: '}${assign.said.replace(/^I would /, '')}`);
    else if (assign.error && !/already has a driver/i.test(assign.error)) add('runs', 'hold', assign.error);
    const cover = await runToolVD('standin_day', { topic: 'cover' }, ctx);
    if (cover.error) throw new Error(cover.error);
    for (const r of cover.rows || []) add('runs', 'hold', `Needs cover: ${r}`);
  });
  await part('slow stock', async () => {
    const r = await runToolVC('cover_customers', { report: 'slow_stock' }, ctx);
    if (r.error) throw new Error(r.error);
    for (const line of r.rows || []) add('prices', m.flags.reprice_stock ? 'do' : 'hold', `${m.flags.reprice_stock ? 'Mark down' : 'Not mark down'} ${line}`);
  });
  await part('promotion', async () => {
    const p = await salesPace(now);
    if (!p.behind) return;
    const uses = Math.floor(Math.min(m.limits.discount || 0, (m.limits.daily_total || 0) - spent.total) / p.rule.amount_off);
    const yes = m.flags.reprice_stock && uses >= 1;
    add('prices', yes ? 'do' : 'hold', `${yes ? 'Start' : 'Hold'} a ${money(p.rule.amount_off)} off promotion, sales ${Math.round(p.behindPct)}% behind`);
  });
  await part('cash', async () => {
    const f = await freezeState({ now });
    if (f.status === 'frozen') add('money', 'do', `Freeze spending and email sales and dispatch: bank ${money(f.balance.amount)} is under your ${money(f.line)} line`);
    if (f.status === 'no_line') add('money', 'hold', 'No cash line set, so I would approve no spending');
  });
  await part('supplier payments', async () => {
    const w = await supplierWeek({ now });
    if (!w.signed && (w.pay.length || w.wait.length)) add('money', 'hold', `Email you ${plural(w.pay.length, 'supplier bill')} to sign off. I pay nothing`);
  });
  await part('payroll', async () => {
    const s = await payrollSheet({ now });
    if (s.people.length) add('money', 'hold', `Email you payroll for ${plural(s.people.length, 'person', 'people')} with ${plural(s.flags.length, 'check')}. I pay nothing`);
  });
  await part('bank', async () => {
    const b = await bankWatch({ now }, 4);
    if (b.flags.length) add('money', 'hold', `Email you ${plural(b.flags.length, 'bank line')} to look at`);
  });
  // When vacation mode really is on, its own dry run is the authority on discounts.
  const real = live ? await runDiscounts({ dry: true, now }).catch(() => null) : null;
  return { mandate: m, live: !!live, rows: out, blind, given: spent.total, real: real?.rows || null };
}

async function practiceReport(input, ctx) {
  const p = await practiceDay(input, { now: nowOf(ctx) });
  const doing = p.rows.filter((r) => r.would === 'do');
  const holding = p.rows.filter((r) => r.would !== 'do');
  const area = text(input.area, 20).toLowerCase();
  const picked = area ? p.rows.filter((r) => r.area === area) : [...doing, ...holding];
  const shown = area ? picked : picked.slice(0, 8);
  return {
    headline: `Practice only, nothing changed. Today I would act on ${doing.length} and leave ${holding.length} for you, giving away ${money(p.given)}.`,
    rows: shown.map((r) => r.line), more: picked.length - shown.length,
    by_area: p.rows.reduce((a, r) => ({ ...a, [r.area]: (a[r.area] || 0) + 1 }), {}),
    limits: `I would ${describe(p.mandate)}`,
    ...(p.blind.length ? { could_not_check: p.blind } : {}),
    ...(p.live ? { vacation_is_on_now: (p.real || []).map((r) => `Under your real limits, ${r.who}: ${r.status.replace('would_', 'would ')}`) } : {}),
    note: 'Today\'s records only. Overtime, shift changes and new complaints are judged when somebody asks.'
  };
}

// ═══ 39. One missing rule a day ══════════════════════════════════════════════
const none = async (sql, params) => !(await maybe(sql, params)).length;
const contact = (role) => () => none('SELECT 1 FROM manager_vd_contacts WHERE role = $1', [role]);
const GAPS = [
  { key: 'delivery_rates', missing: () => none(`SELECT 1 FROM manager_vc_rules WHERE kind = 'rate'`), ask: 'What do you charge for delivery: the zones by distance, and extras like haul-away and install?', save: 'cover_customers_do rate_rule_set' },
  { key: 'buying_rules', missing: () => none(`SELECT 1 FROM manager_vc_rules WHERE kind = 'buy'`), ask: 'When a supplier sends a lot, what margin do you need, what is the most for one unit, and which brands do you skip?', save: 'cover_customers_do buy_rules_set' },
  { key: 'payment_plan_terms', missing: async () => !(await getSetting('manager_vy_plan_terms', null)), ask: 'If a customer wants a payment plan, what smallest deposit, how many payments and over how many weeks?', save: 'cover_money_act set_plan_terms' },
  { key: 'cash_line', missing: async () => !(Number((await (await import('./elite')).eliteConfig()).cashFloor) > 0), ask: 'Under what bank balance should I stop approving any spending?', save: 'cover_money_act set_cash_line' },
  { key: 'promotion_rule', missing: () => none(`SELECT 1 FROM manager_vc_rules WHERE kind = 'promo'`), ask: 'If sales fall behind, may I run a promotion? How far behind, how much off and for how long?', save: 'cover_customers_do promo_rules_set' },
  ...['time_off', 'weekend', 'shift', 'run'].map((topic) => ({
    key: `${topic}_rule`, missing: () => none('SELECT 1 FROM manager_vp_rules WHERE topic = $1', [topic]),
    ask: `When two people want different things about ${words(topic)}, who wins: first to ask, take turns, your order of names, or ask you?`, save: 'people_cover_act set_rule'
  })),
  { key: 'tow_contact', missing: contact('tow'), ask: 'Who do I call for a tow, and how do I reach them?', save: 'standin_do set_contact' },
  { key: 'mechanic_contact', missing: contact('mechanic'), ask: 'Who is your mechanic, and how do I reach them?', save: 'standin_do set_contact' },
  { key: 'rental_contact', missing: contact('rental'), ask: 'If a truck is down, where do you rent one?', save: 'standin_do set_contact' },
  { key: 'insurer_contact', missing: contact('insurer'), ask: 'Who is your insurer, and how do I reach them after an accident?', save: 'standin_do set_contact' },
  { key: 'second_person', missing: () => none(`SELECT 1 FROM manager_mandates WHERE COALESCE(second_name,'') <> ''`), ask: 'When you cannot be reached, who is the second person?', save: 'vacation_set second (saved with vacation mode)' }
];

export async function missingRules() {
  const skipped = new Set(Object.keys((await getSetting(SKIP_KEY, {})) || {}));
  const open = [];
  for (const g of GAPS) {
    try { if (!skipped.has(g.key) && await g.missing()) open.push(g); }
    catch (e) { console.error(`rule gap ${g.key}`, e?.message || e); }
  }
  return open;
}
// The same question all day; the next one tomorrow. Nothing to write.
export async function questionOfTheDay(now = new Date()) {
  const open = await missingRules();
  const day = Math.floor(Date.parse(`${torontoToday(now)}T12:00:00Z`) / 86400_000);
  return { open: open.length, gap: open.length ? open[day % open.length] : null };
}
async function questionReport(input, ctx) {
  const q = await questionOfTheDay(nowOf(ctx));
  if (!q.gap) return { headline: 'I have no missing rule to ask about.', rows: [] };
  return { headline: q.gap.ask, rows: [], key: q.gap.key, still_missing: q.open, instruction: `Ask only this. Save his answer with ${q.gap.save}. If he does not want it asked, self_set skip_question.` };
}

// ═══ 40. Would the phone line answer ═════════════════════════════════════════
// Reads Twilio and knocks on our own webhook unsigned, which must be refused.
// No call is ever placed and nothing is written.
export async function lineCheckGH({ now = new Date(), env = process.env, fetchImpl = fetch, health = null, base = null } = {}) {
  const problems = [];
  const checked = [];
  try {
    problems.push(...await (health || (async () => (await import('./manager-auto-plans')).phoneLineProblems({ now, env, fetcher: fetchImpl })))());
    checked.push('settings, Twilio account and recent calls');
  } catch (e) { problems.push(`I could not run the health check (${e.message})`); }
  const root = base || (await import('./import-call')).callBaseUrl();
  const sid = env.TWILIO_ACCOUNT_SID;
  if (!sid || !env.TWILIO_AUTH_TOKEN) problems.push('Twilio is not set up here, so I could not check the number');
  else {
    try {
      const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${sid}/IncomingPhoneNumbers.json?PageSize=100`, {
        headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${env.TWILIO_AUTH_TOKEN}`).toString('base64') }, signal: AbortSignal.timeout(8000)
      });
      if (!res.ok) throw new Error(`Twilio answered ${res.status}`);
      const numbers = (await res.json()).incoming_phone_numbers || [];
      const tail = (v) => String(v || '').replace(/\D/g, '').slice(-10);
      const ours = env.MANAGER_LINE_NUMBER
        ? numbers.filter((n) => tail(n.phone_number) === tail(env.MANAGER_LINE_NUMBER))
        : numbers.filter((n) => String(n.voice_url || '').includes('/api/manager/inbound'));
      if (!ours.length) problems.push('No number on our Twilio account is set up as the Manager line');
      for (const n of ours) {
        const url = String(n.voice_url || '');
        if (!url.includes('/api/manager/inbound')) problems.push('The Manager number does not send calls to the Manager');
        else if (!url.startsWith(root)) problems.push('The Manager number points at the wrong web address, so every call is refused');
        else if (n.voice_method && n.voice_method !== 'POST') problems.push('The Manager number is set to the wrong request method');
      }
      checked.push('where the number sends calls');
    } catch (e) { problems.push(`I could not read the number's settings (${e.message})`); }
  }
  try {
    const res = await fetchImpl(`${root}/api/manager/inbound`, { method: 'POST', signal: AbortSignal.timeout(10000) });
    if (res.status !== 403) problems.push(`The call address answered ${res.status} instead of refusing a stranger`);
    checked.push('that the call address is up');
  } catch (e) { problems.push(`The call address did not answer (${e.message})`); }
  return { ok: !problems.length, problems, checked };
}
async function lineReport(input, ctx) {
  const r = await lineCheckGH({ now: nowOf(ctx), ...(ctx.line || {}) });
  return {
    headline: r.ok ? 'My phone line looks fine.' : `My phone line has ${plural(r.problems.length, 'problem')}.`,
    rows: r.ok ? [`Checked ${r.checked.join(', ')}`] : r.problems.slice(0, 5),
    note: 'No call was placed, so this does not prove one connects and speaks.'
  };
}

// ── Jobs. Both OFF by default; neither writes anything. ─────────────────────
export const JOBS_GH = {
  gh_question: { label: 'Daily: text you one question to fill a missing rule', audience: 'owner', defaultOn: false, hours: [10, 17], cap: 1 },
  gh_line_check: { label: 'Morning: check my phone line would answer (no call placed)', audience: 'office', defaultOn: false, hours: [6, 10], cap: 1 }
};
export const PLANS_GH = {
  gh_question: async ({ now = new Date() } = {}) => {
    if (!hasDb()) return [];
    const q = await questionOfTheDay(now);
    if (!q.gap) return [];
    const body = `Manager question: ${q.gap.ask} Ring or text me the answer.`;
    return [{ ref: torontoToday(now), channel: 'owner', to: 'you', severe: false, body, speak: body, label: q.gap.key }];
  },
  gh_line_check: async ({ now = new Date(), line = {} } = {}) => {
    const r = await lineCheckGH({ now, ...line });
    if (r.ok) return [];
    const subject = 'Your Manager phone line may not answer';
    return [{ ref: torontoToday(now), channel: 'email', to: SERVICE_EMAIL, subject, label: subject, body: r.problems.join('\n'),
      html: `<ul>${r.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul><p>No call was placed. Sent by email because the phone may not work.</p>` }];
  }
};

// ── The tools ───────────────────────────────────────────────────────────────
const REPORTS = { calls: callsReport, cost: costReport, unused: unusedReport, practice_day: practiceReport, question: questionReport, phone_line: lineReport };
const num = { type: 'number' };
const bool = { type: 'boolean' };
export const TOOLS_GH = [
  {
    name: 'self_check',
    description: 'About you, read only: calls (your score), cost (against time saved), unused (abilities), practice_day (what you would do on vacation with these limits), question (one missing rule), phone_line (would you answer).',
    input_schema: {
      type: 'object',
      properties: {
        report: { type: 'string', enum: Object.keys(REPORTS) },
        days: num, month: { type: 'string', description: 'cost: YYYY-MM.' }, minutes_each: { type: 'number', description: 'cost: minutes saved per task.' },
        area: { type: 'string', enum: ['discounts', 'refunds', 'reminders', 'runs', 'prices', 'money'], description: 'practice_day: all of one area.' },
        ...Object.fromEntries(Object.keys(LIMITS).map((k) => [k, num])), ...Object.fromEntries(Object.keys(FLAGS).map((k) => [k, bool]))
      },
      required: ['report']
    }
  },
  {
    name: 'self_set',
    description: 'Switch one of your abilities off or back on, or skip a rule question. After his yes.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['tool_off', 'tool_on', 'skip_question', 'ask_again'] },
        tool: { type: 'string' }, key: { type: 'string', description: 'Question key from self_check.' }
      },
      required: ['action']
    }
  }
];
export const NAMES_GH = new Set(TOOLS_GH.map((t) => t.name));
export const GATED_GH = new Set(['self_set']);

async function planSet(input, ctx) {
  if (ctx.caller !== 'Owner') return { error: OWNER_ONLY };
  if (!hasDb()) return { error: 'I cannot reach the records right now.' };
  const { action } = input;
  if (action === 'tool_off' || action === 'tool_on') {
    const tool = text(input.tool, 60).toLowerCase().replace(/ /g, '_');
    const off = await offMap(true);
    if (action === 'tool_on') {
      if (!off[tool]) return { error: 'That one is not switched off.' };
      const { [tool]: gone, ...rest } = off;
      return { line: `switch ${words(tool)} back on`, run: () => setSetting(OFF_KEY, rest) };
    }
    if (!canDisableGH(tool)) return { error: 'That one stays on: it is needed for vacation mode, confirming, undoing or ending a call.' };
    if (!(await offeredTools(ctx)).includes(tool)) return { error: `I have no ability called ${words(tool) || 'that'}.` };
    if (off[tool]) return { error: 'It is already off.' };
    return { line: `switch off ${words(tool)}, so I no longer offer it until you switch it back on`, run: () => setSetting(OFF_KEY, { ...off, [tool]: torontoToday(nowOf(ctx)) }) };
  }
  if (action === 'skip_question' || action === 'ask_again') {
    const key = text(input.key, 60);
    if (!GAPS.some((g) => g.key === key)) return { error: 'Which question?' };
    const skipped = (await getSetting(SKIP_KEY, {})) || {};
    if (action === 'skip_question') return { line: `stop asking about ${words(key)}`, run: () => setSetting(SKIP_KEY, { ...skipped, [key]: true }) };
    const { [key]: gone, ...rest } = skipped;
    return { line: `ask about ${words(key)} again`, run: () => setSetting(SKIP_KEY, rest) };
  }
  return { error: 'Off, on, skip or ask again?' };
}

export async function readBackGH(name, input = {}, ctx = {}) {
  if (!GATED_GH.has(name)) return name;
  const p = await planSet(input, { caller: 'Owner', ...ctx });
  return p.line || `change nothing, because: ${p.error}`;
}
export async function precheckGH(name, input = {}, ctx = {}) {
  if (!GATED_GH.has(name)) return null;
  const p = await planSet(input, ctx);
  return p.error ? { error: p.error } : null;
}
export async function runToolGH(name, input = {}, ctx = {}, said = async () => {}) {
  if (!NAMES_GH.has(name)) return { error: 'Unknown tool.' };
  if (ctx.caller !== 'Owner') return { error: OWNER_ONLY };
  if (!hasDb()) return { error: 'I cannot reach the records right now.' };
  try {
    if (name === 'self_check') {
      if (!Object.hasOwn(REPORTS, input.report)) return { error: `Which one? ${Object.keys(REPORTS).join(', ')}.` };
      return { report: input.report, ...(await REPORTS[input.report](input, ctx)) };
    }
    const p = await planSet(input, ctx);
    if (p.error) return { error: p.error };
    if (ctx.dry) return { ok: true, said: `I would ${p.line}` };
    await p.run();
    await said(ctx.callId, ctx.dept, name, p.line, { action: input.action });
    return { ok: true, said: p.line };
  } catch (e) {
    console.error(`${name} failed`, e?.message || e);
    return { error: 'I could not work that out from the records.' };
  }
}
