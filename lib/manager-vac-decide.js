// The decisions it takes in his place: discounts, refunds, goodwill, overtime,
// shift changes, and repair / part out / scrap. All through lib/manager-mandate.
import { hasDb, query } from './db';
import { money, round2, torontoToday, SERVICE_EMAIL } from './constants';
import { decideAlone, activeMandate, report } from './manager-mandate';
import { priceInvoice } from './invoices';
import { getMany } from './inventory';
import { decorate } from './pricing';
import { consignmentFloorProblem } from './consignment';
import { DISCOUNT_REASON } from './flat-discount';
import { approveRequest } from './invoice-approvals';

const APPROVER = { email: SERVICE_EMAIL, name: 'Manager (vacation mode)' };
const text = (v) => String(v ?? '').trim();
const nowOf = (c) => c.now || new Date();

// How much under the website price, before tax; and why it cannot be judged.
async function sizeDiscount(payload) {
  const { lineItems } = priceInvoice(payload.items || [], { addHst: !!payload.addHst, taxInclusive: !!payload.taxInclusive && !!payload.addHst, onDate: payload.invoiceDate || null });
  const credits = lineItems.filter((l) => l.kind === 'discount').reduce((t, l) => t + Math.abs(Number(l.amount) || 0), 0);
  const units = lineItems.filter((l) => !['service', 'discount', 'trade_in'].includes(l.kind));
  if (!units.length || units.some((l) => !l.sku)) return { amount: 0, block: 'A line is not tied to a unit, so I cannot tell the discount.' };
  if (lineItems.some((l) => l.kind === 'trade_in')) return { amount: 0, block: 'There is a trade-in on it.' };
  const skus = units.map((l) => text(l.sku));
  const listed = new Map((await decorate(await getMany(skus), null)).map((u) => [text(u.id).toUpperCase(), Number(u.price)]));
  const { rows } = await query('SELECT upper(sku) AS sku, price, cost FROM products WHERE upper(sku) = ANY($1)', [skus.map((s) => s.toUpperCase())]);
  const by = new Map(rows.map((r) => [r.sku, r]));
  let off = credits; let charged = -credits; let cost = 0; let block = '';
  for (const l of units) {
    const k = text(l.sku).toUpperCase();
    const ask = listed.get(k) ?? Number(by.get(k)?.price);
    if (!(ask > 0)) { block = 'A unit has no website price.'; continue; }
    off += Math.max(0, ask - Number(l.amount));
    charged += Number(l.amount);
    if (by.get(k)?.cost == null) block = 'A unit has no cost on record.';
    else cost += Number(by.get(k).cost);
  }
  if (!block && charged < cost) block = 'It sells under what the units cost.';
  if (!block && (await consignmentFloorProblem(lineItems))) block = 'It is under what we owe the vendor.';
  return { amount: round2(off), block };
}

async function waiting() {
  const { rows } = await query(`SELECT id, requested_name, requested_by, customer, total, reason, payload FROM invoice_approval_requests WHERE status = 'pending' ORDER BY requested_at, id`).catch(() => ({ rows: [] }));
  return rows;
}

/** Answer waiting approvals: approve inside the limit, hold the rest. Never rejects. */
export async function runDiscounts({ dry = false, now = new Date(), approve = approveRequest } = {}) {
  if (!(await activeMandate(now))) return { off: true, rows: [] };
  const out = [];
  for (const r of await waiting()) {
    const who = `${r.customer || 'a customer'} for ${r.requested_name || r.requested_by}`;
    const discount = String(r.reason || '').startsWith(DISCOUNT_REASON);
    const size = r.payload?.kind ? { amount: 0, block: 'It changes a sale already on the books.' }
      : discount ? await sizeDiscount(r.payload || {}) : { amount: 0, block: 'It is under what we owe the vendor.' };
    const d = await decideAlone({
      area: 'discount', amount: size.amount, block: size.block, subject: `Discount on the sale to ${who}, ${money(r.total)}`,
      ref: `approval:${r.id}`, advice: size.block ? `${size.block} I would say no.` : '', undo: 'void or edit the invoice it raised',
      run: () => approve(Number(r.id), APPROVER, { note: 'Approved inside the vacation discount limit.' }), dry, now
    });
    if (d.status !== 'already') out.push({ id: Number(r.id), who, off: size.amount, status: d.status, reason: d.reason || null });
  }
  return { rows: out };
}

function unitCall({ price, cost, repair, parts }) {
  const left = round2(price - cost - repair);
  if (repair <= price * 0.35 && left > 0) return { call: 'repair', why: `Repair ${money(repair)} is under 35% of the ${money(price)} it sells for and leaves ${money(left)}.` };
  if (parts > 0) return { call: 'part out', why: `Repair ${money(repair)} against a ${money(price)} sale leaves ${money(left)}; the parts are worth ${money(parts)}.` };
  return { call: left > 0 ? 'ask the technician what the parts are worth' : 'scrap', why: `Repair ${money(repair)} against a ${money(price)} sale leaves ${money(left)}, and no parts value was given.` };
}
async function judgeUnit(input) {
  const sku = text(input.sku);
  const repair = Number(input.repair_cost);
  if (!sku || !(repair >= 0) || input.repair_cost === undefined) return { error: 'Which unit, and what will the repair cost?' };
  const { rows: [p] } = await query('SELECT sku, price, cost FROM products WHERE upper(sku) = upper($1)', [sku]);
  const price = Number(input.sells_for) > 0 ? Number(input.sells_for) : Number(p?.price);
  if (!(price > 0)) return { error: 'I have no selling price for that unit. What would it sell for fixed?' };
  if (p?.cost == null) return { error: 'I have no cost on record for that unit, so I cannot judge it.' };
  const v = unitCall({ price, cost: Number(p.cost), repair, parts: Number(input.parts_value) || 0 });
  return { headline: `I would ${v.call}.`, rows: [v.why], note: 'This moves nothing. The 35% line is mine; tell me yours if different.' };
}

const S = (properties, required = []) => ({ type: 'object', properties, required });
const numb = (description) => ({ type: 'number', description });
const str = (description) => ({ type: 'string', description });
export const TOOLS_VA = [
  { name: 'stand_in', description: 'Standing in for him, read only: discount approvals waiting and what you would do with each, or whether to repair, part out or scrap a unit.',
    input_schema: S({ report: { type: 'string', enum: ['discounts', 'unit_call'] }, sku: str(''), repair_cost: numb(''), parts_value: numb(''), sells_for: numb('') }, ['report']) },
  { name: 'stand_in_decide', description: 'While vacation mode is on: answer waiting discounts, approve or hold a refund, goodwill credit, overtime or shift change, inside his limits. Over a limit is held for him. Never sends money.',
    input_schema: S({ action: { type: 'string', enum: ['discounts', 'refund', 'goodwill', 'overtime', 'shift'] }, invoice_number: str(''), customer: str(''), amount: numb('dollars'), person: str(''), hours: numb(''), day: str('YYYY-MM-DD'), change: str('the shift change'), reason: str('') }, ['action']) }
];
export const NAMES_VA = new Set(TOOLS_VA.map((t) => t.name));
export const GATED_VA = new Set(['stand_in_decide']);

async function plan(input, ctx) {
  const now = nowOf(ctx);
  if (!(await activeMandate(now))) return { error: 'Vacation mode is not on, so I decide nothing on my own.' };
  const day = text(input.day) || torontoToday(now);
  const go = (line, args) => ({ line, run: (dry) => decideAlone({ ...args, dry, now }) });
  if (input.action === 'discounts') {
    return { line: 'answer the waiting discount requests: approve those inside your limit, which sends those customers their invoices, and hold the rest', run: (dry) => runDiscounts({ dry, now }) };
  }
  if (input.action === 'refund') {
    const amount = Number(input.amount);
    const number = text(input.invoice_number).toUpperCase();
    if (!number || !(amount > 0) || !text(input.reason)) return { error: 'Which invoice, how much, and why?' };
    const { rows: [i] } = await query(
      `SELECT i.number, COALESCE((SELECT sum(amount) FROM invoice_payments p WHERE p.invoice_id = i.id),0) - COALESCE(i.refund_total,0) AS held FROM invoices i WHERE upper(i.number) = $1 OR upper(i.number) = 'INV-' || $1`, [number]);
    if (!i) return { error: `I cannot find invoice ${number}.` };
    if (amount > Number(i.held) + 0.005) return { error: `Only ${money(i.held)} is recorded as collected on ${i.number}.` };
    return go(`approve a ${money(amount)} refund on ${i.number} if it is inside your limit, otherwise hold it. A person still sends the money`,
      { area: 'refund', amount, subject: `Refund on ${i.number}: ${text(input.reason)}`, ref: `refund:${i.number}:${amount}`, undo: 'do not send it, or collect it back' });
  }
  if (input.action === 'goodwill') {
    const amount = Number(input.amount);
    const who = text(input.customer);
    if (!who || !(amount > 0) || !text(input.reason)) return { error: 'Who, how much, and why?' };
    return go(`approve ${money(amount)} goodwill for ${who} if it is inside your limit, otherwise hold it`,
      { area: 'goodwill', amount, subject: `Goodwill to ${who}: ${text(input.reason)}`, ref: `goodwill:${who.toLowerCase()}:${day}:${amount}`, undo: 'tell the person handling it not to give it' });
  }
  const person = text(input.person);
  if (input.action === 'overtime') {
    const hours = Number(input.hours);
    if (!person || !(hours > 0)) return { error: 'Who, and how many hours?' };
    return go(`approve ${hours} hours of overtime for ${person} on ${day} if it is inside your limit, otherwise hold it`,
      { area: 'overtime_hours', amount: hours, subject: `Overtime for ${person} on ${day}`, ref: `overtime:${person.toLowerCase()}:${day}`, undo: 'tell them it is cancelled before they work it' });
  }
  if (input.action === 'shift') {
    if (!person || !text(input.change)) return { error: 'Who, and what changes?' };
    return go(`write down ${person}'s shift change on ${day}: ${text(input.change)}. Approved only if you let me move work, otherwise held`,
      { area: 'shift', amount: 0, subject: `${person}, ${day}: ${text(input.change)}`, ref: `shift:${person.toLowerCase()}:${day}`, undo: 'put the old shift back' });
  }
  return { error: 'What should I decide?' };
}

export async function readBackVA(name, input = {}, ctx = {}) { const p = await plan(input, ctx); return p.error || p.line; }
export async function precheckVA(name, input = {}, ctx = {}) {
  if (!GATED_VA.has(name)) return null;
  const p = await plan(input, ctx);
  return p.error ? { error: p.error } : null;
}
const SAID = { done: 'Approved and written down.', held: 'Held for him.', already: 'That one was already decided.', would_do: 'I would approve it.', would_hold: 'I would hold it.', off: 'Vacation mode is not on.' };
export async function runToolVA(name, input = {}, ctx = {}, said = async () => {}) {
  if (!hasDb()) return { error: 'I cannot reach the records right now.' };
  if (name === 'stand_in') {
    if (input.report === 'unit_call') return judgeUnit(input);
    const rows = await waiting();
    if (!(await activeMandate(nowOf(ctx)))) return { headline: `${rows.length} discount request(s) waiting. Vacation mode is off, so they are yours.`, rows: rows.map((r) => `${r.id}: ${r.customer}, ${money(r.total)}`) };
    const d = await runDiscounts({ dry: true, now: nowOf(ctx) });
    return { headline: d.rows.length ? `${d.rows.length} waiting.` : 'No new discount requests.', rows: d.rows.map((r) => `${r.who}: ${money(r.off)} off. ${SAID[r.status]} ${r.reason || ''}`.trim()) };
  }
  if (name !== 'stand_in_decide') return { error: 'Unknown tool.' };
  const p = await plan(input, ctx);
  if (p.error) return { error: p.error };
  const r = await p.run(!!ctx.dry);
  const line = input.action === 'discounts'
    ? (r.rows.length ? r.rows.map((x) => `${x.who}: ${SAID[x.status]}`).join(' ') : 'Nothing new was waiting.')
    : `${SAID[r.status]}${r.reason ? ` ${r.reason}` : ''}`;
  if (!ctx.dry) await said(ctx.callId, ctx.dept, name, line, { action: input.action });
  return { ok: true, said: ctx.dry ? `Practice only. ${line}` : line };
}

// ── The two jobs. Both do nothing unless he turned vacation mode on. ─────────
export const JOBS_VA = {
  vac_discounts: { label: 'Vacation mode: answer discount requests inside your limit', audience: 'office', defaultOn: true, hours: [8, 21], cap: 1 },
  vac_daily: { label: 'Vacation mode: one short message each evening', audience: 'owner', defaultOn: true, hours: [18, 21], cap: 1 }
};
export const PLANS_VA = {
  vac_discounts: async ({ dry, now = new Date() } = {}) => { await runDiscounts({ dry, now }); return []; },
  vac_daily: async ({ now = new Date() } = {}) => {
    if (!(await activeMandate(now))) return [];
    const r = await report({ report: 'daily' }, { now });
    const body = [r.headline, ...r.rows.slice(0, 5)].join('\n').slice(0, 600);
    return [{ ref: `vac:${torontoToday(now)}`, channel: 'owner', to: 'owner', body, speak: body, label: 'Vacation daily message' }];
  }
};
