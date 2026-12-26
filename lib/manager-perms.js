// What the Manager may do WITHOUT asking, and for whom.
//
// The model is a short list, not a mode. A "gated" tool normally reads back and waits for a yes. A tool on the
// QUIET list runs at once and is reported afterwards, within a daily budget. A person other than the owner can be
// given a tool for a while (a grant) with an end date.
//
// Hard limits that no setting can move:
//   · money (refunds, discounts, voids, payments, prices, store credit, payouts, bank, staff access) is NEVER quiet;
//   · anything that messages a customer is NEVER quiet;
//   · an owner-tier tool is never quiet and never granted;
//   · the budget is per tool per Toronto day, and counts every quiet run.
// Everything here fails CLOSED: if the settings cannot be read, nothing is quiet and the normal yes is asked for.
//
// NO imports from manager-tools / manager-call: they import this.
import { query, hasDb } from './db';
import { torontoToday } from './constants';
import { tierOf } from './manager-policy';

export const NEVER_QUIET = new Set([
  'computer_task', 'flow_do', 'stockroom_do', 'road_do', 'people_do', 'boss_do',
  'refund_invoice', 'void_invoice', 'apply_discount', 'record_payment', 'mark_invoice_paid', 'resolve_invoice', 'match_flagged_payment',
  'set_list_price', 'set_reseller_price', 'back_to_tracker_price', 'edit_tracker_price_cell', 'change_invoice_price', 'set_payment_plan',
  'issue_store_credit', 'apply_store_credit', 'cancel_order_credit', 'record_affiliate_payout', 'mark_supplier_bill_paid', 'sort_bank_line',
  'record_cash_deposit', 'add_staff_access', 'remove_staff_access', 'add_driver', 'set_stop_charge', 'set_stop_pay', 'confirm_door_money',
  'reject_door_money', 'create_discount_code', 'raise_invoice', 'send_quote', 'bill_client', 'customer_message', 'call_customer',
  'send_receipt', 'send_proof_of_delivery', 'resend_invoice', 'block_customer', 'fix_shift', 'close_loop_do', 'forty_do', 'fill_do', 'perms_do'
]);

// Safe to do and easy to put right: a status on the tracker, a hold, a spot, a revisit, a run order.
export const DEFAULT_QUIET = ['set_tracker_status', 'hold_unit', 'release_hold', 'book_pickup_time', 'set_second_driver', 'move_stop_day', 'assign_stop', 'set_stop_window', 'reorder_run', 'book_revisit'];
export const DEFAULT_BUDGET = 20;
const KEY = 'manager_perms';

const clean = (v) => String(v ?? '').trim();
const lower = (v) => clean(v).toLowerCase();

export async function loadPerms() {
  if (!hasDb()) return { ok: false, quiet: [], budget: {}, grants: [] };
  try {
    const { rows } = await query('SELECT value FROM settings WHERE key = $1', [KEY]);
    const v = rows[0]?.value;
    return {
      ok: true,
      quiet: Array.isArray(v?.quiet) ? v.quiet.map(clean) : [...DEFAULT_QUIET],
      budget: v?.budget && typeof v.budget === 'object' ? v.budget : {},
      grants: Array.isArray(v?.grants) ? v.grants : []
    };
  } catch { return { ok: false, quiet: [], budget: {}, grants: [] }; }
}

async function savePerms(p) {
  await query(
    `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [KEY, JSON.stringify({ quiet: p.quiet, budget: p.budget, grants: p.grants })]);
}

async function ensureUse() {
  await query(`CREATE TABLE IF NOT EXISTS manager_perm_use (
    day date NOT NULL, tool text NOT NULL, n int NOT NULL DEFAULT 0, PRIMARY KEY (day, tool));
    CREATE TABLE IF NOT EXISTS manager_perm_refusals (
    id serial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), tool text NOT NULL, caller text, why text NOT NULL)`);
}

const live = (g, now) => !g.until || Date.parse(`${g.until}T23:59:59-05:00`) >= now.getTime();

// Is this tool allowed to run without a read-back and a yes, for this caller, today?
// Returns { quiet:true } or { quiet:false, why }. Never throws.
export async function quietCheck(name, { caller = 'Owner', now = new Date() } = {}) {
  try {
    if (NEVER_QUIET.has(name)) return { quiet: false, why: 'money, customers and access are always asked first' };
    if (tierOf(name) === 'owner') return { quiet: false, why: 'it is owner-only' };
    const p = await loadPerms();
    if (!p.ok) return { quiet: false, why: 'I could not read the permission list' };
    const isOwner = caller === 'Owner';
    const granted = p.grants.some((g) => g.tool === name && lower(g.who) === lower(caller) && live(g, now));
    if (!(isOwner ? p.quiet.includes(name) || granted : granted)) return { quiet: false, why: 'it is not on the do-it-quietly list' };
    await ensureUse();
    const day = torontoToday(now);
    const cap = Number(p.budget[name]) > 0 ? Number(p.budget[name]) : DEFAULT_BUDGET;
    const { rows } = await query('SELECT n FROM manager_perm_use WHERE day = $1 AND tool = $2', [day, name]);
    if ((rows[0]?.n || 0) >= cap) return { quiet: false, why: `today's limit of ${cap} for it is used up` };
    return { quiet: true, day };
  } catch { return { quiet: false, why: 'I could not check the permission list' }; }
}

export async function countQuiet(name, day) {
  try { await ensureUse(); await query(`INSERT INTO manager_perm_use (day, tool, n) VALUES ($1,$2,1) ON CONFLICT (day, tool) DO UPDATE SET n = manager_perm_use.n + 1`, [day, name]); } catch { /* counting must not block the work */ }
}

export async function noteRefusal(tool, caller, why) {
  try { await ensureUse(); await query('INSERT INTO manager_perm_refusals (tool, caller, why) VALUES ($1,$2,$3)', [tool, clean(caller).slice(0, 60), clean(why).slice(0, 300)]); } catch { /* best effort */ }
}

// ── What the owner can ask ──────────────────────────────────────────────────
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const words = (s) => clean(s).replace(/_/g, ' ');

export async function permsOverview() {
  const p = await loadPerms();
  if (!p.ok) return { headline: 'I cannot read my permission list, so I ask for a yes on everything gated.', rows: [] };
  const now = new Date();
  const grants = p.grants.filter((g) => live(g, now));
  return {
    headline: `I do ${plural(p.quiet.length, 'thing')} without asking, and ${plural(grants.length, 'person')} ${grants.length === 1 ? 'has' : 'have'} a temporary pass.`,
    rows: [
      ...p.quiet.map((t) => `Quietly: ${words(t)}, up to ${Number(p.budget[t]) > 0 ? p.budget[t] : DEFAULT_BUDGET} a day`),
      ...grants.map((g) => `${g.who} may ${words(g.tool)}${g.until ? ` until ${g.until}` : ' with no end date'}`)
    ],
    note: 'Money, customer messages and access always get a read-back and a yes, whatever is on this list.'
  };
}

export async function whyRefused({ tool } = {}) {
  const name = clean(tool).replace(/\s+/g, '_').toLowerCase();
  if (name) {
    const c = await quietCheck(name, { caller: 'Owner' });
    const tier = tierOf(name);
    const rules = [
      tier === 'owner' ? 'it only runs on your own instruction' : tier === 'gated' ? 'it reads back and waits for your yes' : 'it runs at once',
      NEVER_QUIET.has(name) ? 'it is on the list that can never run quietly' : c.quiet ? 'it is on the quiet list and today\'s limit is not used up' : `it is not quiet because ${c.why}`
    ];
    return { headline: `${words(name)}: ${rules.join('; ')}.`, rows: [] };
  }
  try {
    await ensureUse();
    const { rows } = await query(`SELECT tool, why, caller, to_char(at AT TIME ZONE 'America/Toronto','Mon DD HH24:MI') AS t FROM manager_perm_refusals ORDER BY id DESC LIMIT 8`);
    return { headline: rows.length ? `The last ${plural(rows.length, 'time')} I held something back.` : 'I have not held anything back that I recorded.', rows: rows.map((r) => `${r.t}: ${words(r.tool)}${r.caller ? ` (${r.caller})` : ''}: ${r.why}`) };
  } catch { return { headline: 'I cannot read what I held back.', rows: [] }; }
}

export async function permsReview() {
  try {
    await ensureUse();
    const since = new Date(Date.now() - 7 * 86400_000).toISOString();
    const held = (await query(`SELECT tool, count(*)::int AS n FROM manager_perm_refusals WHERE at >= $1 GROUP BY tool ORDER BY 2 DESC LIMIT 6`, [since])).rows;
    const used = (await query(`SELECT tool, sum(n)::int AS n FROM manager_perm_use WHERE day >= (current_date - 7) GROUP BY tool ORDER BY 2 DESC LIMIT 6`)).rows;
    const miss = (await query(`SELECT tool, count(*)::int AS n FROM manager_tool_misses WHERE at >= $1 GROUP BY tool ORDER BY 2 DESC LIMIT 6`, [since]).catch(() => ({ rows: [] }))).rows;
    return {
      headline: held.length || used.length || miss.length ? 'Last seven days of what I was allowed, held back and could not do.' : 'Nothing to review: I held nothing back and did nothing quietly.',
      rows: [
        ...used.map((r) => `Did quietly: ${words(r.tool)} ${plural(r.n, 'time')}`),
        ...held.map((r) => `Held back: ${words(r.tool)} ${plural(r.n, 'time')}. If you keep saying yes to it, tell me to do it quietly`),
        ...miss.map((r) => `Failed: ${words(r.tool)} ${plural(r.n, 'time')}`)
      ]
    };
  } catch { return { headline: 'I cannot read the permission history.', rows: [] }; }
}

// ── Changing it. Owner only; the caller checks that. ────────────────────────
export async function changePerms(input = {}, { now = new Date() } = {}) {
  const tool = clean(input.tool).replace(/\s+/g, '_').toLowerCase();
  const action = clean(input.action);
  const p = await loadPerms();
  if (!p.ok) throw new Error('I cannot read the permission list, so I changed nothing.');
  if (!tool && action !== 'review') throw new Error('Which ability?');
  if (['quiet_on', 'grant'].includes(action)) {
    if (NEVER_QUIET.has(tool)) throw new Error(`${words(tool)} touches money, customers or access, so it always asks first. That cannot be changed here.`);
    if (tierOf(tool) === 'owner') throw new Error(`${words(tool)} only ever runs on your own instruction.`);
  }
  if (action === 'quiet_on') {
    if (!p.quiet.includes(tool)) p.quiet.push(tool);
    if (Number(input.per_day) > 0) p.budget[tool] = Math.min(200, Math.floor(Number(input.per_day)));
  } else if (action === 'quiet_off') {
    p.quiet = p.quiet.filter((t) => t !== tool);
  } else if (action === 'limit') {
    if (!(Number(input.per_day) > 0)) throw new Error('How many a day?');
    p.budget[tool] = Math.min(200, Math.floor(Number(input.per_day)));
  } else if (action === 'grant') {
    const who = clean(input.who);
    if (!who || lower(who) === 'owner') throw new Error('Who is it for?');
    const until = clean(input.until);
    if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new Error('Until which day?');
    if (until && until < torontoToday(now)) throw new Error('That day has already gone.');
    p.grants = p.grants.filter((g) => !(g.tool === tool && lower(g.who) === lower(who)));
    p.grants.push({ who, tool, until: until || null, by: 'Owner', at: now.toISOString() });
  } else if (action === 'revoke') {
    const who = clean(input.who);
    p.grants = p.grants.filter((g) => !(g.tool === tool && (!who || lower(g.who) === lower(who))));
  } else throw new Error('Which change? quiet_on, quiet_off, limit, grant or revoke.');
  await savePerms(p);
  return p;
}
