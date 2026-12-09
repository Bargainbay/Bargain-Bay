// Forty more things the Manager does, in four doors:
//   forty_look  READ   reports: stock checks, money checks, tomorrow's runs, the team, selling.
//   forty_do    WRITE  after a yes (owner): mark sold, fix what a unit is, move a spot, relist, chase an
//                      overdue invoice, nudge someone to clock in, close a stop with its real times.
//   perms_look  READ   what I may do quietly, why something was held back, the weekly review.
//   perms_do    WRITE  after a yes (owner): quiet on/off, a daily limit, a temporary pass for a person.
//
// Rules that hold here:
//   · nothing here touches money moving, a customer's price, or a refund;
//   · a text to a customer goes through consent and is claimed once (manager_auto_sends), like the others;
//   · a sale is only marked when the unit is found on the tracker and, where it is on the site, in the database;
//   · every report that cannot read its source says so instead of reading zero.
//
// Do NOT import manager-tools.js / manager-auto* from here.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { torontoToday, money, round2, phoneKey, SALES_PHONE } from './constants';
import { consentStatus } from './consent';
import { loadPerms, permsOverview, whyRefused, permsReview, changePerms, NEVER_QUIET, DEFAULT_BUDGET } from './manager-perms';
import { ensureCloseLoopSchema } from './manager-five';

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description = '') => ({ type: 'string', description });
const numb = (description = '') => ({ type: 'number', description });

const REPORTS = ['sold_mismatch', 'photo_gaps', 'slow_stock', 'hst_quarter', 'bills_due', 'duplicate_payments', 'tomorrow_runs',
  'stop_money_flags', 'fuel_check', 'not_clocked_in', 'rep_board', 'cart_followups', 'fb_reply', 'ad_ideas', 'cash_position', 'overdue_to_chase'];
const ACTIONS = ['mark_sold', 'fix_identity', 'move_spot', 'relist', 'chase_overdue', 'nudge_clock', 'close_with_times'];
const PERM_REPORTS = ['overview', 'why', 'review'];
const PERM_ACTIONS = ['quiet_on', 'quiet_off', 'limit', 'grant', 'revoke'];

export const TOOLS_40 = [
  { name: 'forty_look', description: 'Read only: sold-but-listed and listed-but-sold units, models with no photo, stock that is not moving, the HST figure, supplier bills due, doubled payments, tomorrow\'s runs, stops with no money set, van fuel against kilometres, who has not clocked in, the rep board, carts to ring, a Facebook buyer reply, ad ideas cheapest first, cash position, overdue invoices to chase.',
    input_schema: S({ report: { type: 'string', enum: REPORTS }, q: str('fb_reply: the unit or words the buyer asked about.') }, ['report']) },
  { name: 'forty_do', description: 'After a yes: mark units sold (tracker and website), fix a unit\'s model, make, serial or description from its rating plate, move a unit to a spot, relist a returned unit, text an overdue customer a reminder, text a person to clock in, or close a stop with the real in and out times.',
    input_schema: S({
      action: { type: 'string', enum: ACTIONS }, skus: { type: 'array', items: { type: 'string' }, description: 'Unit SKUs.' }, sku: str(''),
      price: numb('mark_sold: the price it sold at, only if he said.'), model: str(''), make: str(''), serial: str(''), description: str(''),
      spot: str('Spot code.'), invoice: str('Invoice number, chase_overdue.'), who: str('Person to nudge.'), stop: str('RS- number.'),
      time_in: str('HH:MM.'), time_out: str('HH:MM.'), date: str('YYYY-MM-DD.')
    }, ['action']) },
  { name: 'perms_look', description: 'Read only: what I do without asking and for whom, why something was held back, and the weekly review of what I was allowed, held back and could not do.',
    input_schema: S({ report: { type: 'string', enum: PERM_REPORTS }, tool: str('why: the ability he asked about.') }, ['report']) },
  { name: 'perms_do', description: 'After a yes (owner): do an ability quietly (no read-back) with a daily limit, stop doing it quietly, set its daily limit, or give a person a pass for an ability until a day. Money, customer messages and access can never be made quiet.',
    input_schema: S({ action: { type: 'string', enum: PERM_ACTIONS }, tool: str('The ability.'), per_day: numb(''), who: str('Person, for a pass.'), until: str('YYYY-MM-DD, for a pass.') }, ['action', 'tool']) }
];
export const NAMES_40 = new Set(TOOLS_40.map((t) => t.name));
export const GATED_40 = new Set(['forty_do', 'perms_do']);

class Plain extends Error {}
const text = (v) => String(v ?? '').trim();
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const lines = (rows, f, max = 12) => ({ rows: rows.slice(0, max).map(f), more: Math.max(0, rows.length - max) });
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(text(d));
const isTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(text(t));
const ownerOnly = (ctx, what) => { if (ctx.caller !== 'Owner') throw new Plain(`Only the owner, on his own line, can ${what}.`); };
const SELLABLE = /^tested working/i;

async function tracker() {
  const { sheetsConfigured, readTrackerRows } = await import('./sheets');
  if (!sheetsConfigured()) throw new Plain('I cannot read the tracker from here.');
  return readTrackerRows();
}

// ── Reports ─────────────────────────────────────────────────────────────────
async function soldMismatch() {
  const rows = await tracker();
  const { rows: prods } = await query('SELECT sku, active FROM products');
  const by = new Map(prods.map((p) => [p.sku.toLowerCase(), p.active]));
  const soldButListed = rows.filter((r) => /^sold/i.test(r.status) && by.get(r.sku.toLowerCase()) === true);
  const workingNotListed = rows.filter((r) => SELLABLE.test(r.status) && by.has(r.sku.toLowerCase()) && by.get(r.sku.toLowerCase()) === false && !r.soldPrice);
  const total = soldButListed.length + workingNotListed.length;
  return {
    headline: total ? `${plural(soldButListed.length, 'unit')} marked Sold on the tracker still show on the website, and ${plural(workingNotListed.length, 'unit')} the tracker says is for sale ${workingNotListed.length === 1 ? 'is' : 'are'} not on it.` : 'The tracker and the website agree on what is sold.',
    ...lines([...soldButListed.map((r) => ({ r, t: 'Sold on tracker, still listed' })), ...workingNotListed.map((r) => ({ r, t: 'For sale on tracker, not listed' }))], (x) => `${x.r.sku} ${x.r.make} ${x.r.model}: ${x.t}`),
    note: 'A unit not on the website may be held for someone, or have no price yet. Look before relisting.'
  };
}

async function photoGaps() {
  const { getAll } = await import('./inventory');
  const { modelsWithoutStockPhoto } = await import('./images');
  const gaps = modelsWithoutStockPhoto(await getAll());
  return { headline: gaps.length ? `${plural(gaps.length, 'model')} on the site ${gaps.length === 1 ? 'has' : 'have'} no stock photo.` : 'Every listed model has a stock photo.',
    ...lines(gaps, (g) => `${g.make} ${g.model}: ${plural(g.skus.length, 'unit')}`), note: 'Send me the photo link and I will set it.' };
}

async function slowStock() {
  const rows = await tracker();
  const { rows: prods } = await query('SELECT sku, price::float AS price, cost::float AS cost, make, model FROM products WHERE active = true');
  const by = new Map(prods.map((p) => [p.sku.toLowerCase(), p]));
  const today = Date.now();
  const old = [];
  for (const t of rows) {
    const p = by.get(t.sku.toLowerCase());
    const at = Date.parse(t.dateReceived);
    if (!p || !Number.isFinite(at)) continue;
    const days = Math.floor((today - at) / 86400_000);
    if (days >= 45) old.push({ ...p, days });
  }
  old.sort((a, b) => b.days - a.days);
  return { headline: old.length ? `${plural(old.length, 'unit')} on sale ${old.length === 1 ? 'has' : 'have'} sat 45 days or more.` : 'Nothing on sale has sat longer than 45 days.',
    ...lines(old, (p) => `${p.sku} ${p.make} ${p.model}: ${p.days} days at ${money(p.price)}${p.cost != null && p.price > 0 ? `, ${Math.round(100 * (p.price - p.cost) / p.price)}% margin` : ''}`),
    note: 'Say which to mark down and I will propose the new price. It will not go under what we owe on consigned stock.' };
}

async function hstQuarter() {
  const { hstRemittance } = await import('./analytics');
  const r = await hstRemittance('month');
  if (!r) throw new Plain('I cannot read the HST figures.');
  const qs = (r.quarters || []).slice(-2);
  return { headline: qs.length ? 'HST this quarter and last, charged less credits.' : 'I have no HST figures yet.',
    rows: qs.map((q) => `${q.label}${q.inProgress ? ' (not finished)' : ''}: ${money(q.charged)} charged, ${money(q.credits?.total || 0)} claimed back on purchases, ${money(q.net)} to remit; ${money(q.owing)} of the tax is on invoices not yet paid`),
    note: 'Ask your accountant before you file. Spending nobody has reviewed is counted as no credit.' };
}

async function billsDue() {
  const { payablesAging } = await import('./suppliers');
  const a = await payablesAging();
  const items = (a.buckets || []).flatMap((b) => (b.items || b.rows || []).map((i) => ({ ...i, bucket: b.key || b.label })));
  const soon = items.filter((i) => /overdue|week|over30/i.test(String(i.bucket)));
  return { headline: soon.length ? `${plural(soon.length, 'supplier bill')} overdue or due this week.` : 'No supplier bill is overdue or due this week.',
    ...lines(soon, (i) => `${i.supplier_name || i.vendor} ${i.invoice_number || ''}: ${money(i.total)}${i.due_on ? ` due ${String(i.due_on).slice(0, 10)}` : ''}`),
    note: `${(a.unknownTerms || []).length} more have no terms on file, so I cannot say when they are due.` };
}

async function duplicatePayments() {
  const { rows } = await query(
    `SELECT i.number, p.amount::float AS amount, count(*)::int AS n FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id
      GROUP BY i.number, p.amount HAVING count(*) > 1 ORDER BY 3 DESC, 1 DESC LIMIT 20`);
  return { headline: rows.length ? `${plural(rows.length, 'invoice')} ${rows.length === 1 ? 'has' : 'have'} the same amount paid more than once.` : 'No invoice has the same amount paid twice.',
    ...lines(rows, (r) => `${r.number}: ${money(r.amount)} paid ${r.n} times`),
    note: 'Two real part-payments can look the same. Check the bank before any refund, and a refund is only ever on your say.' };
}

async function tomorrowRuns() {
  const day = addDays(torontoToday(), 1);
  const { rows } = await query(
    `SELECT j.job_number, j.customer_name AS name, j.city, j.window_start::text AS ws, j.window_end::text AS we, COALESCE(u.name, u.email) AS driver
       FROM jobs j LEFT JOIN users u ON u.id = j.driver_id
      WHERE j.job_date = $1::date AND j.status NOT IN ('cancelled','done','failed') ORDER BY j.city NULLS LAST, j.window_start NULLS LAST`, [day]);
  const open = rows.filter((r) => !r.driver);
  return { headline: rows.length ? `${plural(rows.length, 'stop')} tomorrow, ${plural(open.length, 'stop')} with no driver.` : 'Nothing is booked for tomorrow.',
    ...lines(rows, (r) => `${r.job_number} ${r.name || ''} ${r.city || ''} ${r.ws ? r.ws.slice(0, 5) : ''}${r.we ? `-${r.we.slice(0, 5)}` : ''} ${r.driver || 'NO DRIVER'}`, 20),
    note: 'Grouped by city so a driver can take a run. Tell me who takes which and I will assign them.' };
}

async function stopMoneyFlags() {
  const { rows } = await query(
    `SELECT j.job_number, j.customer_name AS name, j.status, j.client_id, j.charge_amount, j.pay_amount FROM jobs j
      WHERE j.status IN ('done','failed') AND j.job_date >= (current_date - 14)
        AND j.client_id IS NOT NULL AND j.charge_amount IS NULL ORDER BY j.job_date DESC LIMIT 40`);
  const noCharge = rows.filter((r) => r.client_id && r.charge_amount == null);
  return { headline: noCharge.length ? `${plural(noCharge.length, 'finished client stop')} in the last 14 days with no charge set.` : 'Every finished client stop in the last 14 days has its charge set.',
    ...lines(noCharge, (r) => `${r.job_number} ${r.name || ''}: no charge`),
    note: 'Drivers are paid by the day, so a blank per-stop pay is normal and is not listed.' };
}

async function fuelCheck() {
  const { mileageReport } = await import('./shifts');
  const to = torontoToday();
  const r = await mileageReport({ from: addDays(to, -7), to });
  const v = (r.vehicles || []).slice(0, 8);
  return { headline: v.length ? `Fuel against kilometres for the last 7 days, ${plural(v.length, 'van')}.` : 'There is no fuel or kilometre record for the last 7 days.',
    rows: v.map((x) => `${x.name || x.vehicle || 'Van'}: ${x.km != null ? `${x.km} km` : 'no km'}, ${x.litres != null ? `${x.litres} L` : 'no litres'}${x.lPer100 != null ? `, ${x.lPer100} L/100km` : ''}`),
    note: 'A figure shows only when both the kilometres and the litres are real.' };
}

async function notClockedIn() {
  const { rows } = await query(
    `SELECT e.name, e.email FROM employees e WHERE e.active = true AND e.ended_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM staff_shifts s WHERE s.employee_id = e.id AND (s.ended_at IS NULL OR (s.started_at AT TIME ZONE 'America/Toronto')::date = (now() AT TIME ZONE 'America/Toronto')::date)) ORDER BY 1`);
  return { headline: rows.length ? `${rows.length} ${rows.length === 1 ? 'person' : 'people'} not clocked in today.` : 'Everyone on the clock list has clocked in today.',
    ...lines(rows, (r) => r.name || r.email), note: 'Drivers clock in on their own app and are not listed. Some may be off today.' };
}

async function repBoard() {
  const { repScorecard } = await import('./analytics');
  const r = await repScorecard('week');
  const reps = (r?.windowRows || r?.windows?.reps || []).filter((x) => x.week && (x.week.sales || x.week.revenue)).slice(0, 8);
  return { headline: reps.length ? 'The sales team this week, by who closed the sale.' : 'No rep has a recorded sale this week.',
    rows: reps.map((x) => `${x.name}: ${plural(x.week.sales, 'sale')}, ${money(x.week.revenue)} before tax`),
    note: r?.unassigned ? `${money(r.windows?.unassigned?.week?.revenue || 0)} this week has no rep recorded.` : undefined };
}

async function cartFollowups() {
  const { abandonedCarts } = await import('./abandoned-carts');
  const r = await abandonedCarts({});
  const list = (r?.carts || r || []).filter?.((c) => c.contact || c.email || c.phone) || [];
  return { headline: list.length ? `${plural(list.length, 'cart')} with something still for sale and a way to reach them.` : 'No abandoned cart has anything left to sell.',
    ...lines(list, (c) => `${c.name || c.email || c.phone}: ${plural((c.units || c.items || []).length, 'unit')}`), note: 'These are for a person to ring. I never text or email them on my own.' };
}

async function fbReply(input) {
  const q = text(input.q);
  if (q.length < 2) throw new Plain('Which unit did the buyer ask about?');
  const { searchCatalog } = await import('./clearance');
  const hits = await searchCatalog(q, 5);
  if (!hits.length) return { headline: `Nothing on the website matches "${q}".`, rows: [], note: 'Offer similar stock by hand.' };
  return { headline: `Draft reply for ${hits.length === 1 ? 'the' : 'these'} unit${hits.length === 1 ? '' : 's'}. Prices are the website prices.`,
    rows: hits.slice(0, 3).map((h) => `Hi, thanks for asking. The ${h.title || `${h.make} ${h.model}`} is ${money(h.price)} plus tax, ${h.condition || 'tested'}, with our one-year warranty. Pickup is in Pickering, open 10 to 8. Want me to hold it for you? See it at bargainbay.ca/product/${h.sku}`),
    note: 'You decide any offer. This is a draft for you to send.' };
}

async function adIdeas() {
  const { rows } = await query(`SELECT sku, make, model, title, category, price::float AS price FROM products WHERE active = true AND price > 0 ORDER BY price ASC LIMIT 12`);
  return { headline: 'The cheapest units on sale, the ones to lead an ad or post with.',
    ...lines(rows, (p) => `${p.make} ${p.model} ${p.category || ''}: ${money(p.price)}`), note: 'Nothing is posted. I will draft it and you approve it on the board.' };
}

async function cashPosition() {
  const { rows: [owed] } = await query(`SELECT COALESCE(sum(GREATEST(i.total - COALESCE((SELECT sum(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0),0)),0)::float AS n, count(*)::int AS c FROM invoices i WHERE i.status IN ('open','partial')`);
  const { payablesAging } = await import('./suppliers');
  const pay = await payablesAging().catch(() => null);
  return { headline: `Owed to us on open invoices: ${money(round2(owed.n))} across ${plural(owed.c, 'invoice')}${pay ? `. Owed to suppliers: ${money(round2(pay.total || 0))}` : ''}.`,
    rows: [], note: 'This is invoices and supplier bills only. I do not read the bank balance here.' };
}

async function overdueToChase() {
  const { rows } = await query(
    `SELECT i.number, o.name, o.phone, o.email, GREATEST(i.total - COALESCE((SELECT sum(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0),0)::float AS bal,
            (current_date - i.created_at::date) AS age
       FROM invoices i JOIN orders o ON o.id = i.order_id
      WHERE i.status IN ('open','partial') AND i.created_at < now() - interval '14 days' ORDER BY age DESC LIMIT 30`);
  const owed = rows.filter((r) => r.bal > 0.005);
  return { headline: owed.length ? `${plural(owed.length, 'invoice')} more than 14 days old and still owing.` : 'Nothing is more than 14 days old and owing.',
    ...lines(owed, (r) => `${r.number} ${r.name || ''}: ${money(round2(r.bal))}, ${r.age} days`), note: 'Say which to chase and I will text the customer a polite reminder after your yes.' };
}

const READ = { sold_mismatch: soldMismatch, photo_gaps: photoGaps, slow_stock: slowStock, hst_quarter: hstQuarter, bills_due: billsDue, duplicate_payments: duplicatePayments,
  tomorrow_runs: tomorrowRuns, stop_money_flags: stopMoneyFlags, fuel_check: fuelCheck, not_clocked_in: notClockedIn, rep_board: repBoard, cart_followups: cartFollowups,
  fb_reply: fbReply, ad_ideas: adIdeas, cash_position: cashPosition, overdue_to_chase: overdueToChase };

// ── Plans (a read-back and a run each) ──────────────────────────────────────
const skuList = (input) => [...new Set([...(Array.isArray(input.skus) ? input.skus : []), input.sku].map(text).filter(Boolean))];

async function planMarkSold(input, ctx) {
  ownerOnly(ctx, 'mark units sold');
  const skus = skuList(input);
  if (!skus.length) throw new Plain('Which units? Give me the SKUs.');
  if (skus.length > 20) throw new Plain('That is too many at once. Twenty at a time.');
  const rows = await tracker();
  const found = []; const missing = [];
  for (const s of skus) {
    const r = rows.find((x) => x.sku.toLowerCase() === s.toLowerCase());
    (r ? found : missing).push(r || s);
  }
  if (missing.length) throw new Plain(`I do not find ${missing.join(', ')} on the tracker. Nothing was changed; check the SKU.`);
  const already = found.filter((r) => /^sold/i.test(r.status));
  const todo = found.filter((r) => !/^sold/i.test(r.status));
  if (!todo.length) throw new Plain(`${already.map((r) => r.sku).join(', ')} ${already.length === 1 ? 'is' : 'are'} already Sold on the tracker.`);
  const price = Number(input.price) > 0 ? Number(input.price) : null;
  return {
    verb: `mark ${todo.map((r) => `${r.sku} (${r.make} ${r.model})`).join(', ')} Sold on the tracker and take ${todo.length === 1 ? 'it' : 'them'} off the website${price ? ` at ${money(price)}` : ''}${already.length ? `. ${already.map((r) => r.sku).join(', ')} already ${already.length === 1 ? 'is' : 'are'} Sold` : ''}`,
    run: async () => {
      const { markUnitsSold } = await import('./catalog-sync');
      const r = await markUnitsSold(todo.map((x) => x.sku), { channel: 'manager', price });
      // The website row may not exist (never listed): the tracker write is the record, so say so.
      const after = await tracker();
      const ok = todo.filter((x) => /^sold/i.test(after.find((a) => a.sku === x.sku)?.status || ''));
      const bad = todo.filter((x) => !ok.includes(x));
      if (bad.length) throw new Plain(`${ok.length} marked, but ${bad.map((b) => b.sku).join(', ')} did not show Sold on the tracker afterwards. Check them.`);
      return { line: `${plural(ok.length, 'unit')} marked Sold on the tracker${r.sold ? `, ${r.sold} taken off the website` : ', none were on the website'}`, detail: { skus: ok.map((x) => x.sku) } };
    }
  };
}

async function planFixIdentity(input, ctx) {
  ownerOnly(ctx, 'correct what a unit is');
  const sku = text(input.sku);
  if (!sku) throw new Plain('Which unit?');
  const fields = {};
  for (const k of ['model', 'make', 'serial', 'description']) if (text(input[k])) fields[k] = text(input[k]);
  if (!Object.keys(fields).length) throw new Plain('What should it say: the model, make, serial or description?');
  const rows = await tracker();
  const row = rows.find((x) => x.sku.toLowerCase() === sku.toLowerCase());
  if (!row) throw new Plain(`${sku} is not on the tracker.`);
  const diff = Object.entries(fields).map(([k, v]) => `${k} from "${row[k] || 'blank'}" to "${v}"`);
  return {
    verb: `change ${row.sku}: ${diff.join(', ')}. The price, cost and status are not touched`,
    run: async () => {
      const { correctTrackerUnit } = await import('./sheets');
      const r = await correctTrackerUnit([{ sku: row.sku, ...fields }]);
      if (r.missing?.length) throw new Plain(`${row.sku} was not found when I wrote it. Nothing changed.`);
      return { line: `${row.sku} corrected`, detail: { sku: row.sku, fields } };
    }
  };
}

async function planMoveSpot(input, ctx) {
  ownerOnly(ctx, 'move a unit');
  const skus = skuList(input);
  const spot = text(input.spot);
  if (!skus.length || !spot) throw new Plain('Which unit, and which spot?');
  return {
    verb: `move ${skus.join(', ')} to ${spot.toUpperCase()}`,
    run: async () => {
      const { moveUnits } = await import('./locations');
      await moveUnits({ skus, code: spot, byName: 'Manager', via: 'assistant' });
      return { line: `${plural(skus.length, 'unit')} moved to ${spot.toUpperCase()}`, detail: { skus, spot } };
    }
  };
}

async function planRelist(input, ctx) {
  ownerOnly(ctx, 'relist a unit');
  const skus = skuList(input);
  if (!skus.length) throw new Plain('Which unit?');
  const { rows } = await query('SELECT sku, active, sold_at FROM products WHERE sku = ANY($1)', [skus]);
  if (rows.length !== skus.length) throw new Plain(`I do not find ${skus.filter((s) => !rows.some((r) => r.sku === s)).join(', ')} on the website list.`);
  return {
    verb: `put ${skus.join(', ')} back on sale and set ${skus.length === 1 ? 'it' : 'them'} back to Tested Working on the tracker`,
    run: async () => {
      const { unsellUnits } = await import('./catalog-sync');
      const r = await unsellUnits(skus);
      return { line: `${plural(r.relisted, 'unit')} relisted`, detail: { skus } };
    }
  };
}

async function planChase(input, ctx) {
  ownerOnly(ctx, 'text a customer about money owed');
  const number = text(input.invoice);
  if (!number) throw new Plain('Which invoice?');
  const { rows } = await query(
    `SELECT i.id, i.number, o.name, o.phone, GREATEST(i.total - COALESCE((SELECT sum(p.amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0),0)::float AS bal
       FROM invoices i JOIN orders o ON o.id = i.order_id WHERE upper(i.number) = upper($1) AND i.status IN ('open','partial')`, [number]);
  const inv = rows[0];
  if (!inv || inv.bal <= 0.005) throw new Plain(`${number} is not open and owing.`);
  const key = phoneKey(inv.phone);
  if (!key) throw new Plain(`${inv.name || 'That customer'} has no phone number on the order, so ring or email them yourself.`);
  const stopped = await consentStatus([key], 'sms').then((m) => m.get(key)?.basis === 'withdrawn').catch(() => true);
  if (stopped) throw new Plain(`${inv.name || 'That customer'} has asked us not to text, so ring them.`);
  const body = `Bargain Bay: hi ${text(inv.name).split(/\s+/)[0] || 'there'}, a friendly reminder that ${inv.number} has ${money(round2(inv.bal))} still to pay. Questions? Call ${SALES_PHONE}.`;
  return {
    verb: `text ${inv.name || 'the customer'}: ${body}`,
    run: async () => {
      await ensureCloseLoopSchema();
      const ref = `${inv.number}:${createHash('sha1').update(body).digest('base64url').slice(0, 10)}`;
      const claim = await query(`INSERT INTO manager_auto_sends (job, ref, sent_to, body) VALUES ('fortychase',$1,$2,$3) ON CONFLICT (job, ref) DO NOTHING RETURNING ref`, [ref, key, body]);
      if (!claim.rows.length) return { line: 'They were already sent that reminder', detail: {} };
      const r = await (await import('./sms')).sendSms({ to: key, body }).catch((e) => ({ ok: false, error: e?.message }));
      if (r?.ok) { await query(`UPDATE manager_auto_sends SET status = 'sent' WHERE job = 'fortychase' AND ref = $1`, [ref]); return { line: `Reminder texted for ${inv.number}`, detail: { invoice: inv.number } }; }
      await query(`DELETE FROM manager_auto_sends WHERE job = 'fortychase' AND ref = $1`, [ref]);
      throw new Plain('The text did not go. Ring them instead.');
    }
  };
}

async function planNudge(input, ctx) {
  ownerOnly(ctx, 'text a team member');
  const who = text(input.who);
  if (who.length < 2) throw new Plain('Who should I nudge?');
  const { rows } = await query(`SELECT e.name, u.phone FROM employees e LEFT JOIN users u ON lower(u.email) = lower(e.email) WHERE e.active = true AND lower(COALESCE(e.name,'')) LIKE '%' || lower($1) || '%'`, [who]);
  if (rows.length !== 1) throw new Plain(rows.length ? `Which one: ${rows.map((r) => r.name).join(', ')}?` : `I have nobody on the clock list called ${who}.`);
  const key = phoneKey(rows[0].phone);
  if (!key) throw new Plain(`${rows[0].name} has no phone number on file.`);
  const body = `Hi ${text(rows[0].name).split(/\s+/)[0]}, this is the Bargain Bay manager. Please clock in at bargainbay.ca/clock when you start.`;
  return { verb: `text ${rows[0].name}: ${body}`, run: async () => {
    const r = await (await import('./sms')).sendSms({ to: key, body }).catch((e) => ({ ok: false, error: e?.message }));
    if (!r?.ok) throw new Plain('The text did not go. Ring them.');
    return { line: `${rows[0].name} was texted to clock in`, detail: {} };
  } };
}

async function planCloseWithTimes(input, ctx) {
  ownerOnly(ctx, 'close a stop with its times');
  const ref = text(input.stop).replace(/[\s-]+/g, '').toUpperCase();
  if (!/^RS\d+$/.test(ref)) throw new Plain('Which stop? Give me the RS number.');
  if (!(isTime(input.time_in) && isTime(input.time_out))) throw new Plain('What were the in and out times, like 09:40 and 10:25?');
  const { rows } = await query(`SELECT id, job_number, status, job_date::text AS day FROM jobs WHERE upper(replace(job_number,'-','')) = $1`, [ref]);
  const j = rows[0];
  if (!j) throw new Plain(`I do not find ${input.stop}.`);
  if (['cancelled'].includes(j.status)) throw new Plain(`${j.job_number} is cancelled.`);
  return { verb: `close ${j.job_number} as done with time in ${input.time_in} and out ${input.time_out} on ${j.day || 'its day'}`, run: async () => {
    const { setJobTimes } = await import('./jobs');
    await setJobTimes(j.id, { date: isDay(input.date) ? input.date : j.day, timeIn: input.time_in, timeOut: input.time_out, markDone: true }, 'manager@bargainbay.ca');
    return { line: `${j.job_number} closed with the real times`, detail: { job: j.id } };
  } };
}

const PLAN = { mark_sold: planMarkSold, fix_identity: planFixIdentity, move_spot: planMoveSpot, relist: planRelist, chase_overdue: planChase, nudge_clock: planNudge, close_with_times: planCloseWithTimes };

async function planPerms(input, ctx) {
  ownerOnly(ctx, 'change what I may do');
  const tool = text(input.tool).replace(/\s+/g, '_').toLowerCase();
  if (!tool) throw new Plain('Which ability?');
  if (['quiet_on', 'grant'].includes(input.action) && NEVER_QUIET.has(tool)) throw new Plain(`${tool.replace(/_/g, ' ')} touches money, customers or access, so it always asks first. That cannot be changed.`);
  const per = Number(input.per_day) > 0 ? ` with a limit of ${Math.min(200, Math.floor(Number(input.per_day)))} a day` : ` with a limit of ${DEFAULT_BUDGET} a day`;
  const verbs = {
    quiet_on: `do ${tool.replace(/_/g, ' ')} without asking you first, and tell you after${per}`,
    quiet_off: `go back to asking you first before ${tool.replace(/_/g, ' ')}`,
    limit: `limit ${tool.replace(/_/g, ' ')} to ${Math.floor(Number(input.per_day) || 0)} a day`,
    grant: `let ${text(input.who) || 'that person'} do ${tool.replace(/_/g, ' ')} without asking${input.until ? ` until ${input.until}` : ' with no end date'}`,
    revoke: `take away ${text(input.who) || 'everyone\'s'} pass for ${tool.replace(/_/g, ' ')}`
  };
  if (!verbs[input.action]) throw new Plain(`Which change? ${PERM_ACTIONS.join(', ')}.`);
  return { verb: verbs[input.action], run: async () => { await changePerms(input); return { line: `Done: I will ${verbs[input.action]}`, detail: { tool, action: input.action } }; } };
}

// ── Doors ───────────────────────────────────────────────────────────────────
const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('forty failed', e?.message || e);
  return { error: `I could not do that (${e?.message || 'unknown error'}).` };
};

async function plan(name, input, ctx) {
  if (!hasDb()) throw new Plain('I cannot reach the records right now.');
  if (name === 'perms_do') return planPerms(input, ctx);
  const p = Object.hasOwn(PLAN, input.action) ? PLAN[input.action] : null;
  if (!p) throw new Plain(`Which one? ${ACTIONS.join(', ')}.`);
  return p(input, ctx);
}

export async function precheck40(name, input = {}, ctx = {}) {
  if (!GATED_40.has(name)) return null;
  try { await plan(name, input, ctx); return null; } catch (e) { return failed(e); }
}

export async function readBack40(name, input = {}, ctx = {}) {
  if (!GATED_40.has(name)) return name;
  try { return (await plan(name, input, { caller: 'Owner', ...ctx })).verb; }
  catch (e) { return `nothing yet, because: ${failed(e).error}`; }
}

export async function runTool40(name, input = {}, ctx = {}, said = async () => {}) {
  try {
    if (name === 'forty_look') {
      const r = Object.hasOwn(READ, input.report) ? READ[input.report] : null;
      if (!r) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      if (!hasDb()) return { error: 'I cannot reach the records right now.' };
      return { report: input.report, ...(await r(input, ctx)) };
    }
    if (name === 'perms_look') {
      if (!hasDb()) return { error: 'I cannot reach the records right now.' };
      if (input.report === 'overview') return { report: 'overview', ...(await permsOverview()) };
      if (input.report === 'why') return { report: 'why', ...(await whyRefused({ tool: input.tool })) };
      if (input.report === 'review') return { report: 'review', ...(await permsReview()) };
      return { error: `Which report? One of ${PERM_REPORTS.join(', ')}.` };
    }
    if (GATED_40.has(name)) {
      const p = await plan(name, input, ctx);
      if (ctx.dry) return { ok: true, said: `I would ${p.verb}` };
      const r = await p.run();
      await said(ctx.callId, ctx.dept, name, r.line, r.detail);
      return { ok: true, said: r.line };
    }
    return { error: 'Unknown tool.' };
  } catch (e) { return failed(e); }
}

export { loadPerms };
