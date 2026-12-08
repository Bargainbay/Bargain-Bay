// More sales commands he can just say: change an invoice (price, a service, the
// unit), a payment plan written down as follow-ups, a customer's new address or
// phone, a pickup time, the receipt and warranty, a unit off the website or to
// salvage, and a washer-and-dryer package.
//
// Invoice changes go through updateInvoice after the SAME checks the invoice
// screen's save runs. One planning function per command, used by the precheck,
// the read-back and the write, so what he says yes to is what runs.
import { likeliest } from './manager-likely';
import { query } from './db';
import {
  torontoToday, money, round2, charmPrice, phoneKey, formatPhone, isQuickSaleEmail, isUnitLine, isCreditLine,
  servicesBeforeTaxOn, INVOICE_SERVICES, HST_RATE, SALES_PHONE, SERVICE_EMAIL, PICKUP_ADDRESS,
  warrantyLabel, returnTermsFor
} from './constants';
import { searchStockUnits } from './stock-match';
import { fromInvoice, toPayload } from './invoice-lines';
import { toInclusiveLines } from './tax';
import { nameMatches } from './manager-tools-f';

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description) => ({ type: 'string', description });
const numb = (description) => ({ type: 'number', description });
const bool = (description) => ({ type: 'boolean', description });
const T = (name, description, input_schema = S()) => ({ name, description, input_schema });

const WHICH = { who: str('Customer name.'), invoice: str('INV- number, if known.') };
const SENDIT = bool('True only if he said to send them the new invoice.');
const FLOOR_OK = bool('True only after he was told it is under what we owe the vendor and said do it anyway.');

export const TOOLS_I = [
  T('change_invoice_price', 'Change the price on a customer\'s invoice ("change Peter\'s invoice to $850"). Proposed first, runs after his yes.',
    S({ ...WHICH, price: numb('The figure he said.'), means: { type: 'string', enum: ['item', 'total'], description: 'item = the appliance\'s price; total = the whole invoice, out the door. Leave out if unclear.' }, item: str('Which line, if there are several.'), send_email: SENDIT, below_floor_ok: FLOOR_OK }, ['price'])),
  T('add_invoice_service', 'Add haul-away, installation, delivery or another service line to an invoice. Proposed first, runs after his yes.',
    S({ ...WHICH, service: str(`e.g. ${INVOICE_SERVICES.join(', ')}.`), price: numb('Price of the service, before tax. 0 is not allowed.'), again: bool('True to add a second of one already on it.'), send_email: SENDIT }, ['service'])),
  T('swap_invoice_unit', 'Swap the appliance on an invoice for another one in stock. Price stays unless he names a new one. Proposed first, runs after his yes.',
    S({ ...WHICH, old_unit: str('The one coming off, if there are several.'), new_unit: str('What he called the new one, or its stock number.'), price: numb('Only if he named a new price.'), send_email: SENDIT, below_floor_ok: FLOOR_OK }, ['new_unit'])),
  T('set_payment_plan', 'Write a payment plan on an unpaid invoice as dated follow-ups ("$200 every Friday"). Charges and sends nothing. Proposed first, runs after his yes.',
    S({ ...WHICH, amount: numb('Each payment.'), every: { type: 'string', enum: ['week', 'two_weeks', 'month'] }, weekday: str('e.g. friday.'), start: str('First date YYYY-MM-DD, instead of weekday.'), replace: bool('True to replace a plan already there.') }, ['amount', 'every'])),
  T('change_customer_contact', 'Change a customer\'s address or phone on their record and their open delivery. Proposed first, runs after his yes.',
    S({ who: str('Customer name, phone or email.'), address: str('Street.'), city: str(''), postal: str(''), phone: str(''), stop: str('RS- or BB- number, or "all", if they have deliveries at different addresses.') }, ['who'])),
  T('book_pickup_time', 'Book the time a customer picks up their order, and text them if he says. Proposed first, runs after his yes.',
    S({ who: str('Customer name, BB- order or INV- invoice number.'), date: str('YYYY-MM-DD.'), time: str('24-hour HH:MM, on the hour or half hour.'), tell_customer: bool('True if he said to tell them.') }, ['who', 'date', 'time'])),
  T('send_receipt', 'Email a customer the receipt and warranty for what they paid. For an unpaid invoice use resend_invoice. Proposed first, runs after his yes.', S(WHICH)),
  T('unlist_unit', 'Take a unit off the website with no customer attached (up to 90 days); release_hold puts it back. Done at once.',
    S({ unit: str('What he called it, or the stock number.'), why: str('') }, ['unit'])),
  T('scrap_unit', 'Scrap a unit for parts: marks it salvage on the tracker and takes it off the website. Proposed first, runs after his yes.',
    S({ unit: str('What he called it, or the stock number.') }, ['unit'])),
  T('make_package', 'Put units on the website as one package at a price ("washer and dryer for $900"). Proposed first, runs after his yes.',
    S({ units: { type: 'array', items: { type: 'string' }, description: 'One entry per appliance: words or stock number.' }, price: numb('Package price before tax.'), name: str('') }, ['units', 'price']))
];

export const NAMES_I = new Set(TOOLS_I.map((t) => t.name));

export const TIERS_I = {
  change_invoice_price: 'gated', add_invoice_service: 'gated', swap_invoice_unit: 'gated', set_payment_plan: 'gated',
  change_customer_contact: 'gated', book_pickup_time: 'gated', send_receipt: 'gated', scrap_unit: 'gated', make_package: 'gated'
};
export const DEPTS_I = {
  sales: ['change_invoice_price', 'add_invoice_service', 'swap_invoice_unit', 'set_payment_plan', 'change_customer_contact', 'book_pickup_time', 'send_receipt', 'unlist_unit', 'make_package', 'scrap_unit'],
  delivery: ['change_customer_contact', 'book_pickup_time'],
  tech: ['scrap_unit']
};

export function amountOfI(name, input = {}) {
  if (['change_invoice_price', 'add_invoice_service', 'swap_invoice_unit', 'make_package'].includes(name)) return Number(input.price) || 0;
  if (name === 'set_payment_plan') return Number(input.amount) || 0;
  return 0;
}

const BY = (ctx) => ({ email: SERVICE_EMAIL, name: ctx?.caller || 'Owner' });
const MANAGER_EMAIL = 'manager@bargainbay.ca'; // follow_ups_due reads this person's list
const text = (v) => String(v ?? '').trim();
const words = (s) => String(s || '').toLowerCase().replace(/['’]s\b/g, '').split(/[^a-z0-9]+/).filter(Boolean);
const likeFirst = (who) => `%${words(who)[0] || '~none~'}%`;
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(`${d}T12:00:00Z`))
  && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
const dayWords = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });

// The tracker, swappable so the salvage path can be tested without a spreadsheet.
let trackerStub = null;
export function __setTrackerForTests(stub) { trackerStub = stub; }
async function tracker() {
  if (trackerStub) return trackerStub;
  const sheets = await import('./sheets');
  return {
    configured: sheets.sheetsConfigured, readRows: sheets.readTrackerRows, setStatus: sheets.setTrackerStatus,
    delist: async () => (await import('./sale-integrity')).delistGoneUnits(),
    syncSalvage: async () => (await import('./salvage')).syncSalvage()
  };
}

// ── Finding the invoice ─────────────────────────────────────────────────────
const invoiceNumber = (v) => {
  const m = /^(?:inv)?[\s-]*(\d{3,})$/i.exec(text(v));
  return m ? `INV-${m[1]}` : '';
};

async function findInvoice(input, statuses) {
  const number = invoiceNumber(input.invoice) || invoiceNumber(input.who);
  const who = text(input.who);
  if (!number && who.length < 2) return { error: 'Whose invoice?' };
  const { rows } = await query(
    `SELECT i.*, to_char(i.created_at AT TIME ZONE 'America/Toronto', 'YYYY-MM-DD') AS day,
            (SELECT COALESCE(SUM(p.amount),0) FROM invoice_payments p WHERE p.invoice_id = i.id) AS paid,
            (SELECT count(*) FROM invoice_payments p WHERE p.invoice_id = i.id)::int AS payments
       FROM invoices i
      WHERE ${number ? 'upper(i.number) = upper($1)' : 'lower(coalesce(i.name,\'\')) LIKE $1'}
      ORDER BY i.id DESC LIMIT 100`, [number || likeFirst(who)]);
  const mine = rows.filter((r) => number || nameMatches(r.name, who));
  let usable = mine.filter((r) => statuses.includes(r.status));
  // Several: the Peter there is business with, then their one unpaid invoice.
  if (!number && usable.length > 1) {
    const people = [...new Map(usable.map((r) => [text(r.name).toLowerCase(), { name: r.name, email: r.email }])).values()];
    const best = await likeliest(people);
    if (best) usable = usable.filter((r) => text(r.name).toLowerCase() === text(people[best.index].name).toLowerCase());
    const owing = usable.filter((r) => ['open', 'partial'].includes(r.status));
    if ((best || people.length === 1) && owing.length === 1) usable = owing;
  }
  if (!usable.length) {
    if (mine.length) return { error: `${mine[0].number} for ${mine[0].name || who} is ${mine[0].status}, so I cannot do that to it.` };
    return { error: `I cannot find an invoice for ${number || who}.` };
  }
  if (usable.length > 1) {
    return { error: `More than one invoice matches ${who}: ${usable.slice(0, 6).map((r) => `${r.number}, ${r.name}, ${money(r.total)}, ${r.status}, ${r.day}`).join('; ')}. Which one?` };
  }
  return { inv: usable[0] };
}

// ── The invoice as the editor would reopen it ───────────────────────────────
async function openForEdit(input) {
  const f = await findInvoice(input, ['open', 'partial', 'paid']);
  if (f.error) return f;
  const inv = f.inv;
  const { rows: stored } = await query(
    'SELECT description, sku, amount, kind, warranty_months, cost, typed_amount, off_stock_reason, retail_price, refunded_at FROM invoice_items WHERE invoice_id = $1 ORDER BY id', [inv.id]);
  if (Number(inv.refund_total) > 0 || stored.some((l) => l.refunded_at)) {
    return { error: `${inv.number} has a refund on it. Change it on the invoice screen.` };
  }
  // Without a recorded payment the save would turn a paid invoice back into an unpaid one.
  if (inv.status === 'paid' && !inv.payments) return { error: `${inv.number} is marked paid with no payment on record. Change it on the invoice screen.` };
  if (stored.some((l) => /^MP-/i.test(l.sku || ''))) return { error: `${inv.number} has a marketplace seller's unit on it. I do not change those.` };

  const addHst = Number(inv.hst) > 0;
  const taxInclusive = addHst && !!inv.tax_inclusive;
  let rows = fromInvoice(stored, { servicesAsStored: servicesBeforeTaxOn(inv.day) });
  if (taxInclusive && !rows.every((r) => r.typedAmount != null)) {
    const shown = toInclusiveLines(toPayload(rows).map((r) => Number(r.amount) || 0), Number(inv.total) || null);
    rows = rows.map((r, i) => ({ ...r, amount: String(isCreditLine(r.kind) ? Math.abs(shown[i]) : shown[i]) }));
  }
  const lines = toPayload(rows).map((r, i) => ({
    description: r.description, sku: r.sku, kind: r.kind, amount: round2(Number(r.amount) || 0),
    warrantyMonths: stored[i].warranty_months, cost: stored[i].cost, offStockReason: stored[i].off_stock_reason
  }));
  const edit = { inv, stored, lines, addHst, taxInclusive };
  const check = await totalOf(edit, lines);
  if (check.error || Math.abs(check.total - Number(inv.total)) > 0.02) {
    return { error: `I cannot reopen ${inv.number} to the same total, so change it on the invoice screen.` };
  }
  return edit;
}

async function totalOf(edit, lines) {
  const { priceInvoice } = await import('./invoices');
  try { return priceInvoice(lines, { addHst: edit.addHst, taxInclusive: edit.taxInclusive, onDate: edit.inv.day }); } catch (e) { return { error: e.message }; }
}

// The checks the invoice screen's save runs, in its order. (The reps' 10% discount rule does not bind the owner.)
async function checkEdit(edit, lines, { delivery = null, belowFloorOk = false } = {}) {
  const { inv, addHst, taxInclusive } = edit;
  const method = delivery ? 'delivery' : inv.delivery_method;
  const { stockRuleProblem } = await import('./stock-reconcile');
  const stockWrong = await stockRuleProblem(lines, { previous: edit.stored }).catch(() => null);
  if (stockWrong) return { error: stockWrong };
  const { setProblem } = await import('./set-only');
  const apart = setProblem(lines.filter((l) => isUnitLine(l.kind)).map((l) => l.sku));
  if (apart) return { error: apart };
  const first = await totalOf(edit, lines);
  if (first.error) return first;
  const { consignmentFloorProblem } = await import('./consignment');
  const floor = await consignmentFloorProblem(first.lineItems).catch(() => '');
  if (floor && !belowFloorOk) return { error: `${floor} If he wants it anyway, he has to say so.`, belowFloor: true };
  const { withFreeDelivery } = await import('./free-delivery-server');
  const free = await withFreeDelivery(lines, {
    deliveryMethod: method, address: inv.address, city: inv.city, postal: inv.postal, addHst, taxInclusive, onDate: inv.day, previous: edit.stored
  });
  const { deliveryLineProblem } = await import('./delivery-line');
  const noLine = deliveryLineProblem(free.items, method, { date: inv.day, free: free.applied });
  if (noLine) return { error: noLine };
  const priced = await totalOf(edit, free.items);
  if (priced.error) return priced;
  return { items: free.items, total: priced.total, floor };
}

function moneyAfter(edit, total, sendEmail) {
  const paid = round2(Number(edit.inv.paid) || 0);
  const owing = round2(total - paid);
  return `total goes from ${money(edit.inv.total)} to ${money(total)}`
    + (paid > 0 ? (owing < -0.005 ? `, which is ${money(-owing)} LESS than they already paid, so they are owed that` : `, ${money(Math.max(0, owing))} still owing`) : '')
    + (sendEmail && owing > 0.005 ? ', and email them the new invoice' : ', without emailing them');
}

const editHead = (edit) => `${edit.inv.number} (${edit.inv.name || 'no name'})`;
const terms = (edit) => (edit.taxInclusive ? 'tax included' : edit.addHst ? 'plus HST' : 'no tax');

function lineFor(lines, search) {
  const units = lines.filter((l) => isUnitLine(l.kind));
  const pool = units.length ? units : lines.filter((l) => !isCreditLine(l.kind));
  const q = text(search);
  let hits = pool;
  if (q) {
    const exact = pool.filter((l) => text(l.sku).toUpperCase() === q.toUpperCase());
    const found = searchStockUnits(pool.map((l, i) => ({ id: String(i), description: l.description, search: `${l.description} ${l.sku || ''}`.toLowerCase() })), q, { limit: 20 });
    hits = exact.length ? exact : found.units.map((u) => pool[Number(u.id)]);
  }
  if (hits.length !== 1) return { error: `Which line? ${pool.map((l) => `${l.description} at ${money(l.amount)}`).join('; ')}.` };
  return { line: hits[0] };
}

async function planPrice(input) {
  const price = round2(Number(input.price));
  if (!(price > 0)) return { error: 'What price?' };
  const edit = await openForEdit(input);
  if (edit.error) return edit;
  const pick = lineFor(edit.lines, input.item);
  if (pick.error) return pick;
  const target = pick.line;
  const withAmount = (amount) => edit.lines.map((l) => (l === target ? { ...l, amount } : l));
  if (!['item', 'total'].includes(input.means)) {
    return { error: `Is ${money(price)} the price of ${target.description} (${terms(edit)}, it is ${money(target.amount)} now), or the whole invoice total, all in (it is ${money(edit.inv.total)} now)?` };
  }
  let amount = price;
  if (input.means === 'total') {
    // Move this one line until the total lands. Some cent values have no exact 13% split, so the closest wins.
    const gap = price - Number(edit.inv.total);
    const base = round2(target.amount + (edit.addHst && !edit.taxInclusive ? gap / (1 + HST_RATE) : gap));
    let best = null;
    for (const nudge of [0, -0.01, 0.01]) {
      const a = round2(base + nudge);
      if (!(a > 0)) continue;
      const r = await totalOf(edit, withAmount(a));
      if (!r.error && (best === null || Math.abs(r.total - price) < Math.abs(best.total - price))) best = { a, total: r.total };
    }
    if (!best) return { error: `A total of ${money(price)} would leave nothing for ${target.description}.` };
    amount = best.a;
  }
  if (amount === target.amount) return { error: `${editHead(edit)} already has that price.` };
  const lines = withAmount(amount);
  const checked = await checkEdit(edit, lines, { belowFloorOk: !!input.below_floor_ok });
  if (checked.error) return checked;
  const sendEmail = !!input.send_email;
  const summary = `change ${editHead(edit)}: ${target.description} from ${money(target.amount)} to ${money(amount)} ${terms(edit)}; ${moneyAfter(edit, checked.total, sendEmail)}`
    + (checked.floor ? '. This is UNDER what we owe the vendor for it' : '');
  return { edit, items: checked.items, sendEmail, summary };
}

const serviceName = (v) => {
  const key = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '').replace(/install(ation)?/, 'installation');
  return INVOICE_SERVICES.find((s) => key(s) === key(v)) || text(v).slice(0, 120);
};

async function planService(input) {
  const service = serviceName(input.service);
  if (!service) return { error: 'Which service?' };
  const price = round2(Number(input.price));
  if (!(price > 0)) return { error: `What price for ${service.toLowerCase()}?` };
  const edit = await openForEdit(input);
  if (edit.error) return edit;
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z]/g, '');
  const there = edit.lines.find((l) => l.kind === 'service' && norm(l.description) === norm(service));
  if (there && !input.again) return { error: `${editHead(edit)} already has ${there.description} at ${money(there.amount)}. Add a second one, or change that price?` };
  const delivery = service === 'Delivery' && edit.inv.delivery_method !== 'delivery';
  if (delivery && !(edit.inv.address && edit.inv.city && edit.inv.postal)) {
    return { error: `${editHead(edit)} is a pickup with no full address. Put the address on the invoice screen and switch it to delivery.` };
  }
  const lines = [...edit.lines, { description: service, amount: price, kind: 'service', sku: null, warrantyMonths: null }];
  // Vendor cost is about appliance lines; adding a service never lowers one.
  const checked = await checkEdit(edit, lines, { delivery, belowFloorOk: true });
  if (checked.error) return checked;
  const sendEmail = !!input.send_email;
  const summary = `add ${service} at ${money(price)} to ${editHead(edit)}${delivery ? `, switching it to delivery to ${edit.inv.address}, ${edit.inv.city}` : ''}; ${moneyAfter(edit, checked.total, sendEmail)}`;
  return { edit, items: checked.items, sendEmail, delivery, summary };
}

// ── Stock ───────────────────────────────────────────────────────────────────
async function holdsOn(skus) {
  const out = new Map();
  if (!skus.length) return out;
  const { unavailableSkus } = await import('./reservations');
  for (const sku of await unavailableSkus(skus)) out.set(sku, { sku });
  const { rows } = await query(
    `SELECT sku, order_id, held_by, hold_note FROM reservations WHERE sku = ANY($1) AND expires_at > now()`, [skus]);
  for (const r of rows) out.set(r.sku, r);
  return out;
}
const heldFor = (h, name) => {
  if (!h || h.order_id || !h.held_by) return false;
  const noted = words(h.hold_note).filter((w) => w !== 'for');
  const theirs = new Set(words(name));
  return noted.length > 0 && noted.every((w) => theirs.has(w));
};

// What he said → one unit out of a list, or the question to ask.
function matchUnits(list, said, { used = new Set() } = {}) {
  const q = text(said);
  if (q.length < 2) return { error: 'Which appliance?' };
  const exact = list.filter((u) => String(u.id).toUpperCase() === q.toUpperCase() && !used.has(u.id));
  if (exact.length) return { hits: exact };
  const r = searchStockUnits(list, q, { exclude: used, limit: 25 });
  if (r.ignored.length && r.units.length) {
    return { error: `Nothing says "${r.ignored.join(' ')}". The closest are: ${r.units.slice(0, 4).map((u) => u.description).join('; ')}. Is it one of those?` };
  }
  return { hits: r.units };
}
const many = (q, list) => ({ error: `${list.length} units match "${q}": ${list.slice(0, 5).map((u) => `${u.description}${u.price ? ` at ${money(u.price)}` : ''}`).join('; ')}. Which one?` });

async function planSwap(input) {
  const edit = await openForEdit(input);
  if (edit.error) return edit;
  const pick = lineFor(edit.lines, input.old_unit);
  if (pick.error) return pick;
  const old = pick.line;
  if (!isUnitLine(old.kind)) return { error: `${editHead(edit)} has no appliance line to swap.` };

  const { sellingCatalog } = await import('./selling-catalog');
  const { stockForInvoicing } = await import('./stock-reconcile');
  const stock = (await stockForInvoicing({ catalog: await sellingCatalog() }))
    .filter((u) => !edit.lines.some((l) => l.sku === u.id));
  const found = matchUnits(stock, input.new_unit);
  if (found.error) return found;
  const holds = await holdsOn(found.hits.map((u) => u.id));
  const free = found.hits.filter((u) => !holds.has(u.id) || heldFor(holds.get(u.id), edit.inv.name));
  if (!free.length) return { error: found.hits.length ? `${found.hits[0].description} is already held or sold.` : `I cannot find "${input.new_unit}" in unsold stock.` };
  if (free.length > 1) return many(input.new_unit, free);
  const unit = free[0];

  const price = input.price === undefined || input.price === null ? old.amount : round2(Number(input.price));
  if (!(price > 0)) return { error: `What price for ${unit.description}?` };
  const fresh = { description: unit.description, sku: unit.id, amount: price, kind: 'unit', warrantyMonths: unit.warrantyMonths || null };
  const checked = await checkEdit(edit, edit.lines.map((l) => (l === old ? fresh : l)), { belowFloorOk: !!input.below_floor_ok });
  if (checked.error) return checked;
  const sendEmail = !!input.send_email;
  const summary = `on ${editHead(edit)}, take off ${old.description} and put on ${unit.description} at ${money(price)} ${terms(edit)}`
    + `${old.sku ? `, ${old.sku} goes back on sale` : ''}; ${moneyAfter(edit, checked.total, sendEmail)}`
    + (/^tested working/i.test(unit.status || '') ? '' : `. Note ${unit.id} is marked ${unit.status}`)
    + (checked.floor ? '. This is UNDER what we owe the vendor for it' : '');
  return { edit, items: checked.items, sendEmail, summary, hold: holds.get(unit.id) || null };
}

async function saveEdit(kind, plan, ctx, said) {
  const { edit, items, sendEmail, delivery, hold } = plan;
  const { updateInvoice, resendInvoice } = await import('./invoices');
  // Their own hold comes off so the invoice can take the unit; put back if the save fails.
  let released = [];
  if (hold) {
    ({ rows: released } = await query(
      'DELETE FROM reservations WHERE sku = $1 AND order_id IS NULL AND held_by IS NOT NULL RETURNING sku, expires_at, held_by, hold_note', [hold.sku]));
  }
  let r;
  try {
    r = await updateInvoice(edit.inv.id, {
      items, addHst: edit.addHst, taxInclusive: edit.taxInclusive, memo: edit.inv.memo ?? undefined, invoiceDate: '',
      ...(delivery ? { deliveryMethod: 'delivery' } : {})
    });
  } catch (e) {
    for (const h of released) {
      await query('INSERT INTO reservations (sku, order_id, expires_at, held_by, hold_note) VALUES ($1,NULL,$2,$3,$4) ON CONFLICT (sku) DO NOTHING',
        [h.sku, h.expires_at, h.held_by, h.hold_note]).catch(() => {});
    }
    return { error: e.message || 'The invoice could not be changed.' };
  }
  let mail = '';
  if (sendEmail && r.balance > 0) {
    try { await resendInvoice(edit.inv.id); mail = ' and emailed to them'; } catch (e) { mail = `, but the email did NOT go (${e.message})`; }
  }
  const { audit } = await import('./audit');
  await audit(BY(ctx), { action: 'invoice.edit', entity: 'invoice', entityId: r.number, summary: `Invoice edited by the Manager on instruction, total now ${r.total}`, detail: { total: r.total, tool: kind } });
  const line = `${r.number} is changed, total now ${money(r.total)}${mail}`
    + (r.overpaid ? `. They have paid ${money(r.overpaid)} more than that and I have not refunded anything` : '')
    + (r.contested?.length ? `. Careful: ${r.contested.join(', ')} was already held or sold elsewhere` : '');
  await said(ctx.callId, ctx.dept, kind, line, { invoice: r.number, total: r.total });
  return { ok: true, said: line };
}

// ── Payment plan ────────────────────────────────────────────────────────────
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const at = (d) => new Date(`${d}T12:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
function nthDate(start, every, n) {
  const d = at(start);
  if (every === 'month') {
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 0, 12)).getUTCDate();
    return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, Math.min(d.getUTCDate(), last), 12)));
  }
  d.setUTCDate(d.getUTCDate() + n * (every === 'week' ? 7 : 14));
  return iso(d);
}
function nextWeekday(name) {
  const want = WEEKDAYS.indexOf(text(name).toLowerCase().replace(/s$/, ''));
  if (want < 0) return '';
  const d = at(torontoToday());
  do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() !== want);
  return iso(d);
}

async function planPayments(input) {
  const amount = round2(Number(input.amount));
  if (!(amount > 0)) return { error: 'How much each time?' };
  if (!['week', 'two_weeks', 'month'].includes(input.every)) return { error: 'How often: every week, every two weeks or every month?' };
  const f = await findInvoice(input, ['open', 'partial']);
  if (f.error) return f;
  const inv = f.inv;
  const balance = round2(Number(inv.total) - Number(inv.paid));
  if (!(balance > 0)) return { error: `${inv.number} owes nothing.` };
  const start = text(input.start) || nextWeekday(input.weekday);
  if (!isDay(start) || start < torontoToday()) return { error: 'Starting when? A day of the week, or a date from today on.' };
  const count = Math.ceil(round2(balance / amount) - 0.000001);
  if (count > 52) return { error: `At ${money(amount)} that is ${count} payments. I will not write more than 52; a bigger amount?` };
  if (!(inv.email && !isQuickSaleEmail(inv.email)) && !phoneKey(inv.phone)) {
    return { error: `${inv.number} has no email or phone, so there is no customer to hang the follow-ups on.` };
  }
  const { rows: old } = await query(
    `SELECT id FROM customer_tasks WHERE done_at IS NULL AND title LIKE $1`, [`Payment plan ${inv.number}:%`]);
  if (old.length && !input.replace) return { error: `${inv.number} already has a plan with ${old.length} payments still open. Replace it?` };
  const dates = Array.from({ length: count }, (_, i) => nthDate(start, input.every, i));
  const parts = dates.map((date, i) => ({ date, amount: i === count - 1 ? round2(balance - amount * (count - 1)) : amount }));
  const summary = `write down a payment plan on ${inv.number} (${inv.name}), ${money(balance)} owing: ${count} payment${count === 1 ? '' : 's'} of ${money(amount)}`
    + `, first ${dayWords(start)}${count > 1 ? `, last ${dayWords(dates[count - 1])} for ${money(parts[count - 1].amount)}` : ''}`
    + `${old.length ? ', replacing the old plan' : ''}. These are reminders to us only; nothing is charged or sent`;
  return { inv, parts, old, summary };
}

async function setPlan(plan, ctx, said) {
  const { inv, parts, old } = plan;
  const { upsertCustomer } = await import('./customers');
  const { addTask, completeTask, logActivity } = await import('./crm');
  const customerId = await upsertCustomer({ email: isQuickSaleEmail(inv.email) ? '' : inv.email, name: inv.name, phone: inv.phone });
  if (!customerId) return { error: 'I could not find or make the customer record, so nothing was written.' };
  for (const t of old) await completeTask(t.id, { by: MANAGER_EMAIL, outcome: 'replaced by a new plan' });
  for (let i = 0; i < parts.length; i++) {
    await addTask({
      customerId, title: `Payment plan ${inv.number}: ${money(parts[i].amount)} due (${i + 1} of ${parts.length})`,
      note: 'Check it arrived. Nothing charges the customer automatically.', dueOn: parts[i].date, ownerEmail: MANAGER_EMAIL, createdBy: MANAGER_EMAIL
    });
  }
  await logActivity({ customerId, kind: 'system', body: `Payment plan on ${inv.number}: ${parts.map((p) => `${p.date} ${money(p.amount)}`).join(', ')}`, byEmail: MANAGER_EMAIL });
  const line = `payment plan written on ${inv.number}: ${parts.length} follow-up${parts.length === 1 ? '' : 's'}, first ${dayWords(parts[0].date)}`;
  await said(ctx.callId, ctx.dept, 'set_payment_plan', line, { invoice: inv.number, parts });
  return { ok: true, said: line };
}

// ── Address and phone ───────────────────────────────────────────────────────
// Records that share an email or a phone are one person; a bare name joins only if there is just one such person.
async function peopleFor(who) {
  const mail = who.includes('@') ? who.toLowerCase() : '';
  const phone = !mail && who.replace(/\D/g, '').length >= 10 ? phoneKey(who) : '';
  const like = mail || (phone ? `%${phone.slice(-4)}` : likeFirst(who));
  const where = (nameCol) => (mail ? `lower(coalesce(email,'')) = $1` : phone ? `regexp_replace(coalesce(phone,''), '[^0-9]', '', 'g') LIKE $1` : `lower(coalesce(${nameCol},'')) LIKE $1`);
  const OPEN_ORDER = `status NOT IN ('delivered','cancelled','refunded')`;
  const [cust, orders, jobs] = await Promise.all([
    query(`SELECT id, name, email, phone, address, city, postal, notes FROM customers WHERE ${where('name')} LIMIT 100`, [like]),
    query(`SELECT id, order_number, name, email, phone, address, city, postal, delivery_method, ${OPEN_ORDER} AS open FROM orders WHERE ${where('name')} ORDER BY id DESC LIMIT 100`, [like]),
    query(`SELECT id, job_number, order_id, customer_name AS name, email, phone, address, city, postal FROM jobs
            WHERE status NOT IN ('done','failed','cancelled') AND ${where('customer_name')} ORDER BY id DESC LIMIT 100`, [like])
  ]);
  const all = [
    ...cust.rows.map((r) => ({ type: 'customer', ...r })),
    ...orders.rows.map((r) => ({ type: 'order', ...r })),
    ...jobs.rows.map((r) => ({ type: 'job', ...r }))
  ].filter((r) => (mail ? true : phone ? phoneKey(r.phone) === phone : nameMatches(r.name, who)));

  const people = [];
  const keys = (r) => [r.email && !isQuickSaleEmail(r.email) ? `e:${String(r.email).toLowerCase()}` : '', phoneKey(r.phone) ? `p:${phoneKey(r.phone)}` : ''].filter(Boolean);
  const bare = [];
  for (const r of all) {
    const k = keys(r);
    if (!k.length) { bare.push(r); continue; }
    const hits = people.filter((p) => k.some((x) => p.keys.has(x)));
    const home = hits[0] || { keys: new Set(), records: [] };
    if (!hits.length) people.push(home);
    for (const other of hits.slice(1)) {
      other.keys.forEach((x) => home.keys.add(x));
      home.records.push(...other.records);
      people.splice(people.indexOf(other), 1);
    }
    k.forEach((x) => home.keys.add(x));
    home.records.push(r);
  }
  if (bare.length) {
    if (people.length === 1) people[0].records.push(...bare);
    else people.push({ keys: new Set(), records: bare });
  }
  return people;
}

async function planContact(input) {
  const who = text(input.who);
  if (who.length < 2) return { error: 'Which customer?' };
  const address = text(input.address);
  const city = text(input.city);
  const postal = text(input.postal).toUpperCase();
  const rawPhone = text(input.phone);
  if (!address && !rawPhone) return { error: 'What is changing, the address or the phone number?' };
  if (address && !(city && postal)) return { error: 'I need the whole address: street, city and postal code.' };
  const key = rawPhone ? phoneKey(rawPhone) : '';
  if (rawPhone && (!key || key.length < 12)) return { error: `"${rawPhone}" is not a full phone number.` };

  let people = await peopleFor(who);
  if (!people.length) return { error: `I cannot find a customer called ${who}.` };
  const best = await likeliest(people.map((p) => ({ name: p.records[0].name, email: p.records[0].email })));
  if (best) people = [people[best.index]];
  if (people.length > 1) {
    return { error: `More than one customer matches ${who}: ${people.slice(0, 5).map((p) => { const r = p.records[0]; return [r.name, r.phone ? formatPhone(r.phone) : r.email, r.city].filter(Boolean).join(', '); }).join('; ')}. Which one? A phone number or email settles it.` };
  }
  const recs = people[0].records;
  const customers = recs.filter((r) => r.type === 'customer');
  let jobs = recs.filter((r) => r.type === 'job');
  let orders = recs.filter((r) => r.type === 'order' && r.open);
  const name = recs[0].name || who;

  const places = new Map();
  for (const r of [...jobs, ...orders.filter((o) => o.delivery_method === 'delivery' && !jobs.some((j) => j.order_id === o.id))]) {
    places.set(words(`${r.address} ${r.city}`).join(' '), `${r.job_number || r.order_number} at ${r.address}, ${r.city}`);
  }
  const stop = text(input.stop);
  if (stop && stop.toLowerCase() !== 'all') {
    const picked = orders.find((o) => o.order_number.toUpperCase() === stop.toUpperCase());
    jobs = jobs.filter((j) => j.job_number.toUpperCase() === stop.toUpperCase() || (picked && j.order_id === picked.id));
    if (!jobs.length && !picked) return { error: `${stop} is not one of ${name}'s open deliveries.` };
    orders = orders.filter((o) => o === picked || jobs.some((j) => j.order_id === o.id));
  } else if (address && places.size > 1 && !stop) {
    return { error: `${name} has deliveries at different addresses: ${[...places.values()].join('; ')}. Which one, or all?` };
  }
  if (!customers.length && !jobs.length && !orders.length) return { error: `${name} has no record or open delivery I can change.` };

  const what = [address ? `address to ${address}, ${city} ${postal}` : '', rawPhone ? `phone to ${formatPhone(key)}` : ''].filter(Boolean).join(' and ');
  const where = [
    customers.length ? 'their customer record' : '',
    ...jobs.map((j) => `stop ${j.job_number}`),
    ...orders.filter((o) => !jobs.some((j) => j.order_id === o.id)).map((o) => `order ${o.order_number}`)
  ].filter(Boolean);
  return {
    name, customers, jobs, orders,
    patch: { ...(address ? { address, city, postal } : {}), ...(rawPhone ? { phone: formatPhone(key) } : {}) },
    summary: `change ${name}'s ${what} on ${where.join(', ')}${jobs.length || orders.length ? '' : ' (they have no open delivery)'}`
  };
}

async function changeContact(plan, ctx, said) {
  const { name, customers, jobs, orders, patch } = plan;
  const done = [];
  const failed = [];
  const attempt = async (label, fn) => { try { await fn(); done.push(label); } catch (e) { failed.push(`${label} (${e.message})`); } };
  const { updateCustomerDetails } = await import('./customers');
  const { updateOrderContact } = await import('./orders');
  const { updateJob } = await import('./jobs');
  for (const c of customers) await attempt('their record', () => updateCustomerDetails(c.id, { ...c, ...patch }));
  for (const o of orders) {
    await attempt(`order ${o.order_number}`, async () => {
      await updateOrderContact(o.id, patch);
      // The invoice behind it prints the packing slip, and a later invoice edit would copy the old address back.
      const cols = Object.entries(patch);
      await query(`UPDATE invoices SET ${cols.map(([k], i) => `${k} = $${i + 2}`).join(', ')} WHERE order_id = $1 AND status IN ('open','partial','paid')`,
        [o.id, ...cols.map(([, v]) => v)]);
    });
  }
  for (const j of jobs) await attempt(`stop ${j.job_number}`, () => updateJob(j.id, patch, { name: 'Manager' }));
  if (!done.length) return { error: `Nothing was changed: ${failed.join('; ')}.` };
  const line = `${name}'s ${patch.address ? 'address' : 'phone'} is changed on ${done.join(', ')}${failed.length ? `. NOT changed: ${failed.join('; ')}` : ''}`;
  await said(ctx.callId, ctx.dept, 'change_customer_contact', line, { patch });
  return { ok: true, said: line };
}

// ── Pickup time ─────────────────────────────────────────────────────────────
async function planPickup(input) {
  const who = text(input.who);
  if (who.length < 2) return { error: 'Whose pickup?' };
  const date = text(input.date);
  const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(text(input.time));
  if (!isDay(date) || !m) return { error: 'What day and time?' };
  const slot = `${date}T${m[1].padStart(2, '0')}:${m[2] || '00'}`;
  const number = /^(BB|INV)-?\d+$/i.test(who);
  const { rows } = await query(
    `SELECT id, order_number, name, phone, status, delivery_method, pickup_slot FROM orders
      WHERE status NOT IN ('delivered','cancelled','refunded')
        AND (lower(coalesce(name,'')) LIKE $1 OR upper(order_number) = upper($2) OR id IN (SELECT order_id FROM invoices WHERE upper(number) = upper($2)))
      ORDER BY id DESC LIMIT 60`, [number ? '~none~' : likeFirst(who), who]);
  const mine = rows.filter((r) => number || nameMatches(r.name, who));
  const pickups = mine.filter((r) => r.delivery_method === 'pickup');
  if (!pickups.length) {
    return { error: mine.length ? `${mine[0].order_number} is down as a delivery, not a pickup.` : `I cannot find an open order for ${who}.` };
  }
  if (pickups.length > 1) return { error: `More than one pickup order matches ${who}: ${pickups.slice(0, 6).map((r) => `${r.order_number}, ${r.name}`).join('; ')}. Which one?` };
  const order = pickups[0];
  const { availableSlots, pickupLabel } = await import('./pickup');
  const same = order.pickup_slot === slot;
  if (!same) {
    const open = await availableSlots();
    if (!open.some((s) => s.value === slot)) {
      const that = open.filter((s) => s.value.startsWith(date)).slice(0, 4).map((s) => s.label);
      return { error: `That time cannot be booked (pickups are 10 to 7:30 on the half hour, within two weeks, one per slot). ${that.length ? `Free that day: ${that.join('; ')}.` : 'Nothing is free that day.'}` };
    }
  }
  let sms = null;
  let noText = '';
  if (input.tell_customer) {
    const phone = phoneKey(order.phone);
    if (!phone || phone.length < 12) noText = 'There is no usable phone number, so I cannot text them';
    else {
      try {
        const { consentStatus } = await import('./consent');
        if ((await consentStatus([phone], 'sms')).get(phone)?.basis === 'withdrawn') noText = 'They have opted out of texts, so I will not text them';
      } catch { noText = 'I could not check whether they opted out of texts, so I will not text them'; }
    }
    if (!noText) {
      const first = text(order.name).split(/\s+/)[0] || 'there';
      sms = { to: phone, body: `Bargain Bay: Hi ${first}, your pickup for order ${order.order_number} is booked for ${pickupLabel(slot)} at ${PICKUP_ADDRESS}. Questions? ${SALES_PHONE}.` };
    }
  }
  const summary = `book ${order.name}'s pickup (${order.order_number}) for ${pickupLabel(slot)}`
    + (sms ? `, and text ${formatPhone(sms.to)}: "${sms.body}"` : input.tell_customer ? `. ${noText}` : ', without texting them')
    + (order.status === 'ready' ? '' : '. Note the order is not marked ready yet');
  return { order, slot, same, sms, noText, summary, label: pickupLabel(slot) };
}

async function bookPickup(plan, ctx, said) {
  const { order, slot, same, sms, noText, label } = plan;
  if (!same) {
    // Checked again in the write itself, so a customer booking online at the same moment cannot share the slot.
    const { rowCount } = await query(
      `UPDATE orders SET pickup_slot = $2 WHERE id = $1
          AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.pickup_slot = $2 AND o.id <> $1 AND o.status <> 'cancelled')`, [order.id, slot]);
    if (!rowCount) return { error: 'That time was just taken. Another one?' };
  }
  let told = noText ? `. ${noText}` : '';
  if (sms) {
    const { listNotes, addNote } = await import('./order-notes');
    const note = `Texted the customer: ${sms.body}`;
    const notes = await listNotes({ orderId: order.id }).catch(() => []);
    if (notes.some((n) => n.body === note)) told = '. They were already texted exactly that, so I did not send it again';
    else {
      const { sendSms } = await import('./sms');
      const r = await sendSms(sms);
      if (r.ok) {
        await addNote({ orderId: order.id, body: note, by: MANAGER_EMAIL }).catch(() => {});
        told = ' and they have been texted';
      } else told = `. The text did NOT go (${r.reason || r.error || 'send failed'}), so ring them`;
    }
  }
  const line = `${order.name}'s pickup of ${order.order_number} is booked for ${label}${told}`;
  await said(ctx.callId, ctx.dept, 'book_pickup_time', line, { order: order.order_number, slot });
  return { ok: true, said: line };
}

// ── Receipt and warranty ────────────────────────────────────────────────────
async function planReceipt(input) {
  const f = await findInvoice(input, ['paid', 'partial']);
  if (f.error) return f;
  const inv = f.inv;
  if (!inv.email || isQuickSaleEmail(inv.email) || /\.invalid$/i.test(inv.email)) return { error: `${inv.number} has no email address on it.` };
  const { rows: items } = await query(
    'SELECT description, amount, kind, warranty_months, final_sale FROM invoice_items WHERE invoice_id = $1 AND refunded_at IS NULL ORDER BY id', [inv.id]);
  const bare = items.filter((i) => isUnitLine(i.kind) && !warrantyLabel(i.warranty_months));
  const paid = round2(Number(inv.paid) || (inv.status === 'paid' ? Number(inv.total) : 0));
  const balance = inv.status === 'paid' ? 0 : round2(Math.max(0, Number(inv.total) - paid));
  const summary = `email ${inv.name} at ${inv.email} the receipt and warranty for ${inv.number}: ${money(paid)} paid${balance ? `, ${money(balance)} still owing` : ''}`
    + (bare.length ? `. Note no warranty is recorded on ${bare.map((i) => i.description).join(', ')}` : '');
  return { inv, items, paid, balance, summary };
}

async function sendReceipt(plan, ctx, said) {
  const { inv, items, paid, balance } = plan;
  const { sendEmail, esc } = await import('./email');
  const { brandFor } = await import('./brands');
  const { linkToken } = await import('./links');
  const B = brandFor(inv.brand);
  const url = `${B.url()}/invoice/${encodeURIComponent(inv.number)}?t=${linkToken('invoice', inv.number)}`;
  const row = (a, b) => `<tr><td style="padding:6px 0;border-bottom:1px solid #eee">${a}</td><td style="padding:6px 0;border-bottom:1px solid #eee;text-align:right;white-space:nowrap">${b}</td></tr>`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:580px;margin:0 auto;color:#2e2d2b">
    <h2>Your receipt and warranty</h2>
    <p>Hi ${esc(text(inv.name).split(/\s+/)[0] || 'there')}, here is your receipt for ${esc(inv.number)} from ${esc(B.name)}.</p>
    <table style="width:100%;border-collapse:collapse">
      ${items.map((i) => row(`${esc(i.description)}${warrantyLabel(i.warranty_months) ? `<br/><span style="font-size:12px;color:#0f6e56">${esc(warrantyLabel(i.warranty_months))}</span>` : ''}${i.final_sale ? '<br/><span style="font-size:12px">Final sale</span>' : ''}`, money(i.amount))).join('')}
      ${row('Subtotal', money(inv.subtotal))}${Number(inv.hst) ? row('HST (13%)', money(inv.hst)) : ''}${row('<b>Total</b>', `<b>${money(inv.total)}</b>`)}${row('Paid', money(paid))}${balance ? row('<b>Balance owing</b>', `<b>${money(balance)}</b>`) : ''}
    </table>
    <p><a href="${url}">View or print it online</a></p>
    <div style="font-size:12px;color:#666"><b>Returns and warranty</b><ul>${returnTermsFor(inv.created_at).summary.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
    Claims: ${esc(SERVICE_EMAIL)}, with your invoice number, model, the issue and photos.</div>
    <p style="font-size:12px;color:#666">${esc(B.legal)}${inv.hide_hst_number ? '' : ` · GST/HST# ${esc(B.hst)}`}</p>
  </div>`;
  const r = await sendEmail({ to: inv.email, brand: B.key, subject: `Your receipt and warranty: ${inv.number}`, html });
  if (!r?.ok) return { error: `The email did NOT go (${r?.reason || r?.error || 'send failed'}).` };
  const line = `receipt and warranty for ${inv.number} sent to ${inv.name} at ${inv.email}`;
  await said(ctx.callId, ctx.dept, 'send_receipt', line, { invoice: inv.number });
  return { ok: true, said: line };
}

// ── Off the website ─────────────────────────────────────────────────────────
async function listedUnits() {
  const { getAvailable } = await import('./inventory');
  const { decorate } = await import('./pricing');
  const units = (await decorate(await getAvailable(), null)).filter((u) => !/^(VS|MP)-/i.test(u.id));
  return units.map((u) => ({
    id: u.id, description: `${u.title || `${u.make} ${u.model}`} (${u.id})`, model: u.model, price: Number(u.price) || 0,
    search: `${u.make || ''} ${u.model || ''} ${u.title || ''} ${u.category || ''} ${u.id}`.toLowerCase()
  }));
}

async function oneListed(said, used = new Set()) {
  const found = matchUnits(await listedUnits(), said, { used });
  if (found.error) return found;
  if (!found.hits.length) return { error: `I cannot find "${said}" for sale on the website. It may already be off, held or sold.` };
  if (found.hits.length > 1) return many(said, found.hits);
  return { unit: found.hits[0] };
}

async function unlist(input, ctx, said) {
  const r = await oneListed(text(input.unit));
  if (r.error) return r;
  const why = text(input.why);
  const line = `${r.unit.description} is off the website for up to 90 days${why ? ` (${why})` : ''}`;
  if (ctx.dry) return { ok: true, said: `would take it down: ${line}` };
  const { holdForRep, MAX_ADMIN_HOLD_HOURS } = await import('./rep-holds');
  try {
    await holdForRep(r.unit.id, { hours: MAX_ADMIN_HOLD_HOURS, note: `Off the website${why ? `: ${why}` : ''}` }, { admin: true, email: SERVICE_EMAIL });
  } catch (e) { return { error: e.message }; }
  await said(ctx.callId, ctx.dept, 'unlist_unit', line, { sku: r.unit.id });
  return { ok: true, said: `${line}. Say put it back when you want it listed again` };
}

// ── Salvage ─────────────────────────────────────────────────────────────────
const SALVAGE = 'Salvage For Parts Only';

async function planScrap(input) {
  const t = await tracker();
  if (!t.configured()) return { error: 'I cannot reach the tracker from here, so nothing can be marked salvage.' };
  const rows = await t.readRows();
  const list = rows.map((r) => ({
    id: r.sku, row: r, model: r.model, description: `${r.description || [r.make, r.model].filter(Boolean).join(' ')} (${r.sku})`,
    search: `${r.make} ${r.model} ${r.description} ${r.category} ${r.sku} ${r.serial}`.toLowerCase()
  }));
  const gone = (s) => /^(sold$|salvage|returned to vendor)/i.test(text(s));
  const exact = list.filter((u) => u.id.toUpperCase() === text(input.unit).toUpperCase());
  const found = exact.length ? { hits: exact } : matchUnits(list.filter((u) => !gone(u.row.status)), input.unit);
  if (found.error) return found;
  if (!found.hits.length) return { error: `I cannot find "${input.unit}" among the units we still hold.` };
  if (found.hits.length > 1) return many(input.unit, found.hits);
  const unit = found.hits[0];
  if (gone(unit.row.status)) return { error: `${unit.id} is already marked ${unit.row.status}.` };
  const { rows: sale } = await query(
    `SELECT i.number FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id
      WHERE upper(it.sku) = upper($1) AND it.refunded_at IS NULL AND i.status IN ('open','partial','paid') LIMIT 1`, [unit.id]);
  if (sale[0]) return { error: `${unit.id} is on invoice ${sale[0].number}. Take it off that sale first.` };
  const { rows: held } = await query('SELECT hold_note FROM reservations WHERE upper(sku) = upper($1) AND expires_at > now()', [unit.id]);
  if (held[0] && !/^off the website/i.test(held[0].hold_note || '')) return { error: `${unit.id} is on hold or in a checkout. Release it first.` };
  const { rows: theirs } = await query('SELECT vendor FROM consignment_units WHERE upper(sku) = upper($1)', [unit.id]).catch(() => ({ rows: [] }));
  if (theirs[0]) return { error: `${unit.id} is ${theirs[0].vendor || 'a vendor'}'s drop-off stock, not ours to scrap. Sort it out with them first.` };
  const status = rows.map((r) => r.status).find((s) => text(s).toLowerCase() === SALVAGE.toLowerCase()) || SALVAGE;
  return { t, unit, status, summary: `scrap ${unit.description} for parts (it is "${unit.row.status || 'blank'}" now): mark it ${status} on the tracker and take it off the website` };
}

async function scrap(plan, ctx, said) {
  const { t, unit, status } = plan;
  try {
    const r = await t.setStatus(unit.id, { status });
    if (r && r.changed === false) return { error: r.error || 'The tracker did not take it.' };
  } catch (e) { return { error: `The tracker did not take it: ${e.message}` }; }
  let note = '';
  // The two things the scheduled runs would do later: off the shop, onto the salvage list.
  await query('UPDATE products SET active = false, synced_at = now() WHERE upper(sku) = upper($1) AND sold_at IS NULL', [unit.id]);
  await t.delist().catch(() => {});
  try { await t.syncSalvage(); } catch (e) { note = '. It is not on the salvage list yet; press sync there'; console.error('salvage sync failed', e?.message || e); }
  const line = `${unit.description} is marked salvage and off the website${note}`;
  await said(ctx.callId, ctx.dept, 'scrap_unit', line, { sku: unit.id, before: unit.row.status });
  return { ok: true, said: line };
}

// ── Package ─────────────────────────────────────────────────────────────────
async function planPackage(input) {
  const wanted = (Array.isArray(input.units) ? input.units : []).map(text).filter(Boolean);
  if (wanted.length < 2) return { error: 'A package needs at least two units. Which ones?' };
  const price = round2(Number(input.price));
  if (!(price > 0)) return { error: 'What price for the package?' };
  const used = new Set();
  const units = [];
  const questions = [];
  for (const w of wanted) {
    const r = await oneListed(w, used);
    if (r.error) { questions.push(r.error); continue; }
    used.add(r.unit.id);
    units.push(r.unit);
  }
  if (questions.length) return { error: questions.join(' ') };
  const skus = units.map((u) => u.id);
  const regular = round2(units.reduce((a, u) => a + u.price, 0));
  const shown = charmPrice(price);
  if (shown >= regular) return { error: `Those already come to ${money(regular)} separately, so ${money(price)} is no saving and the package would not show.` };
  // The same floor saveBundle holds, asked now so he is not told no after saying yes.
  const { consignmentFloors } = await import('./consignment');
  const { rows } = await query('SELECT sku, cost FROM products WHERE sku = ANY($1)', [skus]);
  const floors = await consignmentFloors(skus);
  const floor = round2(rows.reduce((a, r) => a + Math.max(Number(r.cost) || 0, floors.get(r.sku)?.floor || 0), 0));
  if (floor > 0 && price < floor) return { error: `${money(price)} is under the floor for those units, ${money(floor)}.` };
  const { listBundles } = await import('./bundles');
  const key = [...skus].sort().join('|');
  const existing = (await listBundles()).find((b) => [...b.skus].sort().join('|') === key) || null;
  const title = text(input.name) || existing?.title || `${units.map((u) => u.description.replace(/\s*\([^()]*\)$/, '')).join(' + ')} package`.slice(0, 140);
  const summary = `${existing ? `change the package already there ("${existing.title}", ${money(existing.price)}) to` : 'put a package on the website:'} ${units.map((u) => `${u.description} at ${money(u.price)}`).join(' and ')} together for ${money(shown)} plus HST`
    + `, ${money(round2(regular - shown))} less than separately`;
  return { id: existing?.id || null, title, blurb: existing?.blurb || '', price, shown, skus, summary };
}

async function makePackage(plan, ctx, said) {
  const { saveBundle } = await import('./bundles');
  try {
    await saveBundle({ id: plan.id, title: plan.title, blurb: plan.blurb, price: plan.price, skus: plan.skus, active: true }, SERVICE_EMAIL);
  } catch (e) { return { error: e.message }; }
  const line = `the package "${plan.title}" is on the website at ${money(plan.shown)}`;
  await said(ctx.callId, ctx.dept, 'make_package', line, { skus: plan.skus, price: plan.price });
  return { ok: true, said: line };
}

// ── The doors the Manager comes through ─────────────────────────────────────
const COMMANDS = {
  change_invoice_price: [planPrice, (p, c, s) => saveEdit('change_invoice_price', p, c, s)],
  add_invoice_service: [planService, (p, c, s) => saveEdit('add_invoice_service', p, c, s)],
  swap_invoice_unit: [planSwap, (p, c, s) => saveEdit('swap_invoice_unit', p, c, s)],
  set_payment_plan: [planPayments, setPlan],
  change_customer_contact: [planContact, changeContact],
  book_pickup_time: [planPickup, bookPickup],
  send_receipt: [planReceipt, sendReceipt],
  scrap_unit: [planScrap, scrap],
  make_package: [planPackage, makePackage]
};

const planned = async (name, input) => {
  try { return await COMMANDS[name][0](input); } catch (e) { return { error: e.message || 'I could not work that out.' }; }
};

export async function precheckI(name, input = {}) {
  if (!COMMANDS[name]) return null;
  const plan = await planned(name, input);
  return plan.error ? { error: plan.error } : null;
}

export async function readBackI(name, input = {}) {
  if (!COMMANDS[name]) return name;
  const plan = await planned(name, input);
  return plan.error ? `nothing yet, because I need an answer first. ${plan.error}` : plan.summary;
}

export async function runToolI(name, input = {}, ctx = {}, said = async () => {}) {
  if (name === 'unlist_unit') return unlist(input, ctx, said);
  if (!COMMANDS[name]) return { error: 'Unknown tool.' };
  const plan = await planned(name, input);
  if (plan.error) return { error: plan.error };
  if (ctx.dry) return { ok: true, said: `would ${plan.summary}` };
  try { return await COMMANDS[name][1](plan, ctx, said); } catch (e) { return { error: e.message || 'That did not work.' }; }
}
