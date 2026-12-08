// The sales commands he can just say (owner, 2026-12-07): invoice somebody, send
// a quote, hold a unit, book a delivery and tell the customer, open a service call.
//
// Every write goes through the function the screen calls, and the same checks the
// screen's API route runs (stock rule, vendor cost floor, delivery line, free
// delivery) run here first. A name or a unit that matches more than one record is
// a question back. Planning is one function per command, used by BOTH the
// read-back and the write, so what he says yes to is what runs.
import { likeliest } from './manager-likely';
import { query } from './db';
import {
  torontoToday, money, phoneKey, formatPhone, SERVICE_EMAIL, SALES_PHONE, DELIVERY_FEE,
  LEAD_SOURCES, LEAD_SENDER_REQUIRED, normalizeLeadSource, isQuickSaleEmail
} from './constants';
import { searchStockUnits, parseStockQuery } from './stock-match';

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description) => ({ type: 'string', description });
const numb = (description) => ({ type: 'number', description });
const bool = (description) => ({ type: 'boolean', description });
const T = (name, description, input_schema = S()) => ({ name, description, input_schema });

const LINES = (what) => ({
  type: 'array', description: what,
  items: S({
    search: str('What he called it, e.g. "LG fridge" or a model number. One appliance per entry.'),
    sku: str('The stock number, once he has picked one.'),
    price: numb('The price he said for this appliance.'),
    not_in_stock: bool('Quotes only: it is not in our stock, quote it as described.')
  })
});

export const TOOLS_F = [
  T('raise_invoice', 'Raise an invoice and email it to the customer: "invoice Peter for the LG fridge, $900 plus delivery". Picks the appliance from stock. If it needs something (which unit, which Peter, email, address, where the lead came from) it says so: ask him. Prices are before tax unless he says tax is included. Proposed first, runs after his yes.',
    S({
      who: str('Customer name.'), email: str('Their email, if he gives it or to say which customer.'), phone: str(''),
      units: LINES('The appliances sold, each with his price.'),
      tax_included: bool('True only if he said the price includes tax / is out the door.'),
      delivery: bool('True if it is being delivered.'), delivery_fee: numb('Only if he named a delivery price.'),
      address: str(''), city: str(''), postal: str(''),
      lead_source: str(`How they reached us: ${Object.keys(LEAD_SOURCES).join(', ')}. Never guess; ask.`),
      lead_by: str('Who sent them, for a referral or a contractor.'),
      send_email: bool('False only if he says not to email it.'),
      below_floor_ok: bool('True only after he has been told it is under what we owe the vendor and said to do it anyway.')
    }, ['who', 'units'])),
  T('send_quote', 'Email a customer a quote: "send Maria a quote for a washer and dryer". Picks each appliance from stock; the website price is used unless he names one. Proposed first, runs after his yes.',
    S({
      who: str('Customer name.'), email: str(''), items: LINES('One entry per appliance, e.g. a washer, then a dryer.'),
      bundle_pct: numb('Percent off the package, only if he said.'), free_delivery: bool(''), note: str('A line to put on the quote.'),
      lead_source: str(`Optional: ${Object.keys(LEAD_SOURCES).join(', ')}.`), lead_by: str('')
    }, ['who', 'items'])),
  T('hold_unit', 'Take one unit off the website for a customer until a day: "hold that stove for Ahmed until Friday". Nobody else can buy it while held. Done at once.',
    S({ unit: str('What he called it, or the stock number.'), sku: str(''), for_whom: str('Customer name.'), until: str('YYYY-MM-DD, the last day it is held.') }, ['for_whom', 'until'])),
  T('release_hold', 'Put a held unit back on sale. Say who it was held for, or the unit. Done at once.',
    S({ for_whom: str(''), unit: str('What he called it, or the stock number.'), sku: str('') })),
  T('book_delivery', 'Set the day and time window of a customer\'s delivery and, if he said to, text them the window: "book Ariel for Thursday, 12 to 4, and tell them". Keeps whoever is already driving it. Proposed first, runs after his yes.',
    S({
      who: str('Customer name, or a BB- order, INV- invoice or RS- stop number.'), date: str('YYYY-MM-DD.'),
      from: str('Window start, 24-hour HH:MM.'), to: str('Window end, 24-hour HH:MM.'),
      tell_customer: bool('True if he said to tell or text them.')
    }, ['who', 'date', 'from', 'to'])),
  T('open_service_call', 'Open a service call: "open a service call, Lara\'s dryer isn\'t heating". Finds what we sold them and links it. Texts nobody. Done at once.',
    S({
      who: str('Customer name, phone, email or BB- order number.'), problem: str('What is wrong, in his words.'),
      appliance: str('e.g. dryer.'), order_number: str('Which past order, if he says.'),
      address: str('Only if we do not have it.'), city: str(''), postal: str(''), phone: str(''),
      date: str('YYYY-MM-DD if he gave a visit day.'), from: str('HH:MM'), to: str('HH:MM'),
      urgent: bool(''), revisit: bool('True to add another visit to the call already open.'), new_ticket: bool('True when it is a different fault from the call already open.')
    }, ['who', 'problem']))
];

export const NAMES_F = new Set(TOOLS_F.map((t) => t.name));

// For lib/manager-policy: which need his yes. The rest are done at once.
export const TIERS_F = { raise_invoice: 'gated', send_quote: 'gated', book_delivery: 'gated' };
export const DEPTS_F = {
  sales: ['raise_invoice', 'send_quote', 'hold_unit', 'release_hold', 'book_delivery', 'open_service_call'],
  delivery: ['book_delivery', 'open_service_call'],
  tech: ['open_service_call']
};

// The figure the "that is over $50" flag is judged on.
export function amountOfF(name, input = {}) {
  const lines = name === 'raise_invoice' ? input.units : name === 'send_quote' ? input.items : null;
  if (!Array.isArray(lines)) return 0;
  return lines.reduce((a, l) => a + (Number(l?.price) || 0), 0);
}

// A bare "LG fridge" or a SKU instead of { search } is still a line.
const asLine = (l) => (typeof l === 'string' ? { search: l } : l || {});
const BY = (ctx) => ({ email: SERVICE_EMAIL, name: ctx?.caller || 'Owner' });
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const text = (v) => String(v ?? '').trim();

// ── Names ───────────────────────────────────────────────────────────────────
// Whole words only: "Peter" must never quietly mean "Peterson".
const words = (s) => String(s || '').toLowerCase().replace(/['’]s\b/g, '').split(/[^a-z0-9]+/).filter(Boolean);
export function nameMatches(name, who) {
  const have = new Set(words(name));
  const want = words(who);
  return want.length > 0 && want.every((w) => have.has(w));
}
const likeFirst = (who) => `%${words(who)[0] || '~none~'}%`;

// Everybody "who" could be: the customer list, plus buyers not folded into it yet.
async function findPeople(who, email) {
  const mail = text(email).toLowerCase();
  const asMail = mail || (who.includes('@') ? who.toLowerCase() : '');
  const like = asMail || likeFirst(who);
  const by = asMail ? 'lower(coalesce(email,\'\')) = $1' : 'lower(coalesce(name,\'\')) LIKE $1';
  const { rows: cust } = await query(`SELECT id, email, name, phone, address, city, postal FROM customers WHERE ${by} ORDER BY id LIMIT 200`, [like]);
  const { rows: ords } = await query(`SELECT email, name, phone, address, city, postal FROM orders WHERE ${by} ORDER BY created_at DESC LIMIT 200`, [like]);
  const { rows: aliases } = await query(`SELECT customer_id, value FROM customer_aliases WHERE kind = 'email'`).catch(() => ({ rows: [] }));
  const alias = new Map(aliases.map((a) => [String(a.value).toLowerCase(), a.customer_id]));

  const people = new Map();
  const keyFor = (r) => {
    const e = text(r.email).toLowerCase();
    if (e && !isQuickSaleEmail(e)) return e;
    return phoneKey(r.phone) || `name:${words(r.name).join(' ')}`;
  };
  const add = (key, r) => {
    const had = people.get(key);
    if (!had) {
      const e = text(r.email).toLowerCase();
      people.set(key, { name: text(r.name), email: e && !isQuickSaleEmail(e) ? e : '', phone: text(r.phone), address: text(r.address), city: text(r.city), postal: text(r.postal) });
      return;
    }
    // An address is taken whole: a street from one record and a town from another is a wrong door.
    if (!had.address && r.address) Object.assign(had, { address: text(r.address), city: text(r.city), postal: text(r.postal) });
    if (!had.phone) had.phone = text(r.phone);
  };
  const ids = new Map();
  for (const c of cust) {
    if (!asMail && !nameMatches(c.name, who)) continue;
    const k = keyFor(c);
    add(k, c); ids.set(c.id, k);
  }
  for (const o of ords) {
    if (!asMail && !nameMatches(o.name, who)) continue;
    const e = text(o.email).toLowerCase();
    add(ids.get(alias.get(e)) || keyFor(o), o);
  }
  return [...people.values()];
}

const personLabel = (p) => [p.name || 'no name', p.email || (p.phone ? formatPhone(p.phone) : ''), p.city].filter(Boolean).join(', ');

async function oneCustomer(input) {
  const who = text(input.who);
  if (who.length < 2) return { error: 'Which customer?' };
  const email = text(input.email).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: `"${input.email}" is not a full email address. Ask him to spell it.` };
  let found = await findPeople(who, email);
  const best = await likeliest(found);
  if (best) found = [found[best.index]];
  if (found.length > 1) return { error: `More than one customer matches ${who}: ${found.map(personLabel).join('; ')}. Which one?` };
  const hit = found[0] || null;
  const person = {
    name: hit?.name || who, email: email || hit?.email || '', phone: text(input.phone) || hit?.phone || '',
    address: text(input.address) || hit?.address || '',
    city: text(input.city) || (input.address ? '' : hit?.city || ''),
    postal: text(input.postal) || (input.address ? '' : hit?.postal || ''),
    known: !!hit
  };
  if (!person.email) {
    return { error: hit ? `I have no email for ${person.name}. What is it?` : `I have no customer called ${who}. What is their email address?` };
  }
  return { person };
}

// ── Stock ───────────────────────────────────────────────────────────────────
async function loadStock() {
  const { sellingCatalog } = await import('./selling-catalog');
  const { stockForInvoicing } = await import('./stock-reconcile');
  return stockForInvoicing({ catalog: await sellingCatalog() });
}

// What is stopping each of these being sold right now: a hold, a checkout or a sale.
async function holdsOn(skus) {
  const { unavailableSkus } = await import('./reservations');
  const out = new Map();
  if (!skus.length) return out;
  for (const sku of await unavailableSkus(skus)) out.set(sku, { sku, taken: true });
  const { rows } = await query(
    `SELECT sku, order_id, held_by, hold_note, to_char(expires_at AT TIME ZONE 'America/Toronto', 'YYYY-MM-DD') AS until
       FROM reservations WHERE sku = ANY($1) AND expires_at > now()`, [skus]);
  for (const r of rows) out.set(r.sku, { ...r, taken: true });
  return out;
}
// A hold a person placed (no order behind it) for this same customer is theirs to buy.
// Every name on the note must be theirs: a hold "For Peter Singh" is not Peter Jones's.
const heldFor = (h, name) => {
  if (!h || h.order_id || !h.held_by) return false;
  const noted = words(h.hold_note).filter((w) => w !== 'for');
  const theirs = new Set(words(name));
  return noted.length > 0 && noted.every((w) => theirs.has(w));
};
const holdSays = (h) => (h?.held_by && !h.order_id
  ? `is on hold until ${h.until}${h.hold_note ? ` (${h.hold_note})` : ''}`
  : 'is already sold or in somebody\'s checkout');

const unitLabel = (u) => `${u.description}${u.price ? ` at ${money(u.price)}` : ''}${/^tested working$/i.test(u.status || '') ? '' : `, ${u.status}`}`;

// One line he said → one stock unit, or the question to ask him.
async function pickUnit(stock, line, { customer = '', used = new Set() } = {}) {
  const sku = text(line?.sku);
  const q = text(line?.search);
  const exact = (sku || q) && stock.find((u) => u.id.toUpperCase() === (sku || q).toUpperCase());
  if (sku && !exact) return { error: `I have no unsold unit numbered ${sku}.` };
  let list = exact ? [exact] : [];
  if (!exact) {
    if (q.length < 2) return { error: 'Which appliance?' };
    const r = searchStockUnits(stock, q, { exclude: used, limit: 25 });
    // A word nothing in stock has ("Samsung" when there is none) must not be dropped and a different brand picked.
    if (r.ignored.length && r.units.length) {
      return { error: `Nothing in stock says "${r.ignored.join(' ')}". The closest are: ${r.units.slice(0, 4).map(unitLabel).join('; ')}. Is it one of those?` };
    }
    list = r.units;
  }
  if (!list.length) return { error: `I cannot find "${q}" in unsold stock.` };
  const holds = await holdsOn(list.map((u) => u.id));
  const free = list.filter((u) => !holds.has(u.id) || heldFor(holds.get(u.id), customer));
  // "That stove" for Ahmed is the one already held for Ahmed.
  const theirs = free.filter((u) => holds.has(u.id));
  if (theirs.length === 1) return { unit: theirs[0], hold: holds.get(theirs[0].id) };
  if (!free.length) return { error: `${list[0].description} ${holdSays(holds.get(list[0].id))}.${list.length > 1 ? ' So are the others like it.' : ''}` };
  if (free.length > 1) {
    return { error: `${free.length} units match "${q}": ${free.slice(0, 5).map(unitLabel).join('; ')}${free.length > 5 ? '; and more' : ''}. Which one?` };
  }
  return { unit: free[0], hold: holds.get(free[0].id) || null };
}

// ── Invoice ─────────────────────────────────────────────────────────────────
async function planInvoice(input) {
  const lines = (Array.isArray(input.units) ? input.units : []).map(asLine);
  if (!lines.length) return { error: 'What are they buying?' };
  const c = await oneCustomer(input);
  if (c.error) return c;
  const p = c.person;

  const stock = await loadStock();
  const used = new Set();
  const items = [];
  const holds = [];
  const picked = [];
  for (const line of lines) {
    const r = await pickUnit(stock, line, { customer: p.name, used });
    if (r.error) return r;
    if (used.has(r.unit.id)) return { error: `${r.unit.description} is on there twice.` };
    used.add(r.unit.id);
    const price = Number(line.price);
    if (!(price > 0)) return { error: `What price for ${r.unit.description}?${r.unit.price ? ` The website has it at ${money(r.unit.price)}.` : ''}` };
    items.push({ description: r.unit.description, sku: r.unit.id, amount: round2(price), kind: 'unit', warrantyMonths: r.unit.warrantyMonths || null });
    if (r.hold) holds.push(r.hold);
    picked.push(r.unit);
  }

  const source = normalizeLeadSource(input.lead_source);
  if (!source) return { error: `Where did ${p.name} come from? ${Object.values(LEAD_SOURCES).join(', ')}.` };
  const leadBy = text(input.lead_by);
  if (LEAD_SENDER_REQUIRED.includes(source) && !leadBy) return { error: `Who sent them? A ${LEAD_SOURCES[source].toLowerCase()} needs a name.` };

  const taxInclusive = !!input.tax_included;
  const deliveryMethod = input.delivery || Number(input.delivery_fee) > 0 ? 'delivery' : 'pickup';
  let deliveryNote = '';
  if (deliveryMethod === 'delivery') {
    if (!p.address || !p.city || !p.postal) {
      return { error: `For delivery I need ${p.name}'s street address, city and postal code.${p.address ? ` I only have ${[p.address, p.city, p.postal].filter(Boolean).join(', ')}.` : ''}` };
    }
    let fee = Number(input.delivery_fee);
    if (!(fee > 0)) {
      const { quoteDelivery } = await import('./delivery-fee');
      const quote = await quoteDelivery({ address: p.address, city: p.city, postal: p.postal }).catch(() => null);
      fee = quote?.fee > 0 ? quote.fee : DELIVERY_FEE;
      if (!quote?.verified) deliveryNote = ' The distance is not checked, so that is the local delivery price.';
    }
    items.push({ description: 'Delivery', amount: round2(fee), kind: 'service' });
  }

  const { stockRuleProblem } = await import('./stock-reconcile');
  const stockWrong = await stockRuleProblem(items).catch(() => null);
  if (stockWrong) return { error: stockWrong };

  const { priceInvoice } = await import('./invoices');
  const { setProblem } = await import('./set-only');
  const apart = setProblem(items.filter((i) => i.sku).map((i) => i.sku));
  if (apart) return { error: apart };

  const { withFreeDelivery } = await import('./free-delivery-server');
  const free = await withFreeDelivery(items, { deliveryMethod, address: p.address, city: p.city, postal: p.postal, addHst: true, taxInclusive });
  let money_;
  try { money_ = priceInvoice(free.items, { addHst: true, taxInclusive }); } catch (e) { return { error: e.message }; }

  // The vendor's drop-off cost, judged on the pre-tax lines that will be stored.
  const { consignmentFloorProblem } = await import('./consignment');
  const floor = await consignmentFloorProblem(money_.lineItems).catch(() => '');
  if (floor && !input.below_floor_ok) return { error: `${floor} If he wants it anyway, he has to say so.`, belowFloor: true };

  const { deliveryLineProblem } = await import('./delivery-line');
  const noLine = deliveryLineProblem(free.items, deliveryMethod, { free: free.applied });
  if (noLine) return { error: noLine };

  const sendEmail = input.send_email !== false;
  const summary = `invoice ${p.name} (${p.email}) for ${picked.map((u, i) => `${u.description} at ${money(Number(lines[i].price))}`).join(' and ')}`
    + `${taxInclusive ? ', tax included' : ' plus HST'}`
    + `${deliveryMethod === 'delivery' ? `, delivered to ${p.address}, ${p.city}${free.applied ? ' with delivery included free' : `, delivery ${money(free.items.find((i) => i.kind === 'service')?.amount || 0)}`}` : ', picked up'}`
    + `. Total ${money(money_.total)}, ${sendEmail ? 'emailed to them' : 'not emailed'}, lead ${LEAD_SOURCES[source]}${leadBy ? ` from ${leadBy}` : ''}.`
    + deliveryNote
    + (floor ? ' This is UNDER what we owe the vendor for it.' : '')
    + picked.filter((u) => !/^tested working/i.test(u.status || '')).map((u) => ` Note ${u.id} is marked ${u.status}.`).join('');

  return {
    person: p, holds, summary, total: money_.total,
    payload: {
      name: p.name, email: p.email, phone: p.phone, items: free.items, addHst: true, taxInclusive, deliveryMethod,
      address: p.address, city: p.city, postal: p.postal, sendEmail, leadSource: source, leadBy
    }
  };
}

async function raiseInvoice(input, ctx, said) {
  const plan = await planInvoice(input);
  if (plan.error) return { error: plan.error };
  if (ctx.dry) return { ok: true, said: `would ${plan.summary}` };
  const { createAndSendInvoice } = await import('./invoices');
  // Their own hold comes off so the invoice can take the unit; put back if the invoice fails.
  const released = [];
  for (const h of plan.holds) {
    const { rows } = await query(
      `DELETE FROM reservations WHERE sku = $1 AND order_id IS NULL AND held_by IS NOT NULL RETURNING sku, expires_at, held_by, hold_note`, [h.sku]);
    released.push(...rows);
  }
  let inv;
  try {
    inv = await createAndSendInvoice({ ...plan.payload, createdBy: BY(ctx) });
  } catch (e) {
    for (const r of released) {
      await query(`INSERT INTO reservations (sku, order_id, expires_at, held_by, hold_note) VALUES ($1,NULL,$2,$3,$4) ON CONFLICT (sku) DO NOTHING`,
        [r.sku, r.expires_at, r.held_by, r.hold_note]).catch(() => {});
    }
    return { error: e.message || 'The invoice could not be raised.' };
  }
  const { audit } = await import('./audit');
  await audit(BY(ctx), { action: 'invoice.create', entity: 'invoice', entityId: inv.number, summary: `Invoice raised by the Manager on instruction, total ${inv.total}`, detail: { total: inv.total } });
  const line = `${inv.number} raised to ${plan.person.name} for ${money(inv.total)}${plan.payload.sendEmail ? ` and emailed to ${plan.person.email}` : ''}`
    + (inv.contested?.length ? `. Careful: ${inv.contested.join(', ')} was already held or sold elsewhere` : '')
    + (inv.orderNumber ? '' : '. The order behind it did not get created, so check Invoices');
  await said(ctx.callId, ctx.dept, 'raise_invoice', line, { invoice: inv.number, total: inv.total });
  return { ok: true, said: line, invoice: inv.number };
}

// ── Quote ───────────────────────────────────────────────────────────────────
async function planQuote(input) {
  const lines = (Array.isArray(input.items) ? input.items : []).map(asLine);
  if (!lines.length) return { error: 'A quote for what?' };
  const c = await oneCustomer(input);
  if (c.error) return c;
  const p = c.person;
  const stock = await loadStock();
  const used = new Set();
  const items = [];
  const questions = [];
  for (const line of lines) {
    const price = Number(line.price);
    if (line.not_in_stock) {
      const description = text(line.search);
      if (!description || !(price > 0)) { questions.push(`For ${description || 'the item we do not stock'} I need a description and a price.`); continue; }
      items.push({ description, amount: round2(price), retail: 0, sku: null });
      continue;
    }
    const r = await pickUnit(stock, line, { customer: p.name, used });
    if (r.error) { questions.push(r.error); continue; }
    used.add(r.unit.id);
    const amount = price > 0 ? price : Number(r.unit.price);
    if (!(amount > 0)) { questions.push(`${r.unit.description} has no website price. What should I quote?`); continue; }
    items.push({ description: r.unit.description, sku: r.unit.id, amount: round2(amount), retail: Number(r.unit.retail) || 0 });
  }
  // Every open question at once, so he answers them in one breath.
  if (questions.length) return { error: questions.join(' ') };

  const bundlePct = Number(input.bundle_pct) > 0 ? Number(input.bundle_pct) : 0;
  const { quotePreTaxLines } = await import('./quotes');
  const { consignmentFloorProblem } = await import('./consignment');
  const pre = quotePreTaxLines(items, { bundlePct, addHst: true });
  const floor = await consignmentFloorProblem(pre).catch(() => '');
  const subtotal = round2(pre.reduce((a, l) => a + l.amount, 0));
  const summary = `email ${p.name} (${p.email}) a quote for ${items.map((i) => `${i.description} at ${money(i.amount)}`).join(' and ')}`
    + `${bundlePct ? `, less ${bundlePct}% for the package` : ''}, ${money(subtotal)} plus HST${input.free_delivery ? ', with free delivery' : ''}.`
    + (floor ? ' Careful: one of these is priced under what we owe the vendor for it.' : '');
  return {
    person: p, summary,
    payload: {
      name: p.name, email: p.email, items, bundlePct, freeDelivery: !!input.free_delivery, addHst: true,
      memo: text(input.note) || undefined, leadSource: input.lead_source || null, leadBy: input.lead_by || null
    }
  };
}

async function sendQuote(input, ctx, said) {
  const plan = await planQuote(input);
  if (plan.error) return { error: plan.error };
  if (ctx.dry) return { ok: true, said: `would ${plan.summary}` };
  const { createAndSendQuote } = await import('./quotes');
  let q;
  try { q = await createAndSendQuote(plan.payload); } catch (e) { return { error: e.message || 'The quote could not be made.' }; }
  const line = `quote ${q.number} for ${money(q.total)} sent to ${plan.person.name} at ${plan.person.email}`;
  await said(ctx.callId, ctx.dept, 'send_quote', line, { quote: q.number, total: q.total });
  return { ok: true, said: line, quote: q.number };
}

// ── Holds ───────────────────────────────────────────────────────────────────
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(`${d}T12:00:00Z`))
  && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
const dayWords = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });

async function holdUnit(input, ctx, said) {
  const who = text(input.for_whom);
  const until = text(input.until);
  if (!who) return { error: 'Hold it for whom?' };
  if (!isDay(until) || until < torontoToday()) return { error: 'Until which day? Today or later.' };
  const stock = await loadStock();
  const r = await pickUnit(stock, { search: input.unit, sku: input.sku }, { customer: who });
  if (r.error) return { error: r.error };
  if (r.hold) return { error: `${r.unit.description} is already on hold for them until ${r.hold.until}. Release it first to change the day.` };

  // To the end of that Toronto day; the database does the clock so DST is not our problem.
  const { rows: [h] } = await query(
    `SELECT ceil(EXTRACT(EPOCH FROM ((($1::date + time '23:59') AT TIME ZONE 'America/Toronto') - now())) / 3600)::int AS hours`, [until]);
  const { holdForRep, MAX_ADMIN_HOLD_HOURS } = await import('./rep-holds');
  if (Number(h.hours) > MAX_ADMIN_HOLD_HOURS) return { error: `The longest hold is ${MAX_ADMIN_HOLD_HOURS / 24} days.` };
  const line = `${r.unit.description} is held for ${who} until the end of ${dayWords(until)}`;
  if (ctx.dry) return { ok: true, said: `would hold it: ${line}` };
  try {
    await holdForRep(r.unit.id, { hours: Number(h.hours), note: `For ${who}` }, { admin: true, email: SERVICE_EMAIL });
  } catch (e) {
    return { error: e.code === 'unavailable' ? `${r.unit.description} is not listed on the website, so there is nothing to take off sale and I cannot hold it.` : e.message };
  }
  await said(ctx.callId, ctx.dept, 'hold_unit', line, { sku: r.unit.id, until });
  return { ok: true, said: line };
}

async function releaseHold(input, ctx, said) {
  const who = text(input.for_whom);
  const unit = text(input.sku) || text(input.unit);
  const { listRepHolds, releaseRepHold } = await import('./rep-holds');
  const all = await listRepHolds({ admin: true });
  if (!all.length) return { error: 'Nothing is on hold.' };
  const asStock = all.map((h) => ({
    id: h.sku, description: `${h.title || [h.make, h.model].filter(Boolean).join(' ')} (${h.sku})`, model: h.model,
    search: `${h.make || ''} ${h.model || ''} ${h.title || ''} ${h.sku}`.toLowerCase(), note: h.hold_note || '', by: h.held_by
  }));
  let hits = who ? asStock.filter((h) => words(who).every((w) => words(`${h.note} ${h.by}`).includes(w))) : asStock;
  if (unit) {
    const exact = hits.filter((h) => h.id.toUpperCase() === unit.toUpperCase());
    hits = exact.length ? exact : searchStockUnits(hits, unit, { limit: 20 }).units;
  }
  const label = (h) => `${h.description}${h.note ? `, ${h.note}` : ''}`;
  if (!hits.length) return { error: `I cannot find that hold. On hold now: ${asStock.slice(0, 6).map(label).join('; ')}.` };
  if (hits.length > 1) return { error: `More than one hold matches: ${hits.slice(0, 6).map(label).join('; ')}. Which one?` };
  const line = `${hits[0].description} is back on sale${hits[0].note ? `, hold ${hits[0].note.replace(/^For /, 'for ')} removed` : ''}`;
  if (ctx.dry) return { ok: true, said: `would release it: ${line}` };
  try { await releaseRepHold(hits[0].id, { admin: true }); } catch (e) { return { error: e.message }; }
  await said(ctx.callId, ctx.dept, 'release_hold', line, { sku: hits[0].id });
  return { ok: true, said: line };
}

// ── Booking a delivery ──────────────────────────────────────────────────────
const hhmm = (v) => {
  const m = /^(\d{1,2})(?::([0-5]\d))?$/.exec(text(v));
  return m && Number(m[1]) < 24 ? `${m[1].padStart(2, '0')}:${m[2] || '00'}` : null;
};
const clock = (t) => {
  const [h, m] = t.split(':').map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`;
};

async function findDelivery(who) {
  const number = /^(BB|INV|RS)-?\d+$/i.test(who);
  const like = number ? '~none~' : likeFirst(who);
  const { rows: jobs } = await query(
    `SELECT j.id, j.job_number, j.customer_name, j.phone, j.city, j.driver_id, j.order_id, j.client_id, j.type,
            o.order_number, o.delivery_method, o.phone AS order_phone, u.name AS driver_name, c.name AS client_name
       FROM jobs j LEFT JOIN orders o ON o.id = j.order_id LEFT JOIN users u ON u.id = j.driver_id LEFT JOIN clients c ON c.id = j.client_id
      WHERE j.status NOT IN ('done','failed','cancelled')
        AND (lower(coalesce(j.customer_name,'')) LIKE $1 OR lower(j.job_number) = lower($2) OR lower(coalesce(o.order_number,'')) = lower($2)
             OR j.order_id IN (SELECT order_id FROM invoices WHERE upper(number) = upper($2)))
      ORDER BY j.id DESC LIMIT 40`, [like, who]);
  const { rows: orders } = await query(
    `SELECT o.id AS order_id, o.order_number, o.name AS customer_name, o.phone, o.city, o.driver_id, o.delivery_method, u.name AS driver_name
       FROM orders o LEFT JOIN users u ON u.id = o.driver_id
      WHERE o.status NOT IN ('delivered','cancelled','refunded')
        AND (lower(coalesce(o.name,'')) LIKE $1 OR lower(o.order_number) = lower($2)
             OR o.id IN (SELECT order_id FROM invoices WHERE upper(number) = upper($2)))
        AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.order_id = o.id AND j.status NOT IN ('done','failed','cancelled'))
      ORDER BY o.id DESC LIMIT 40`, [like, who]);
  const mine = (r) => number || nameMatches(r.customer_name, who);
  const open = jobs.filter(mine);
  const waiting = orders.filter(mine);
  const delivering = waiting.filter((o) => o.delivery_method === 'delivery');
  return { found: [...open, ...delivering], pickups: open.length || delivering.length ? [] : waiting };
}

async function planBooking(input) {
  const who = text(input.who);
  if (who.length < 2) return { error: 'Whose delivery?' };
  const date = text(input.date);
  if (!isDay(date) || date < torontoToday()) return { error: 'Which day? Today or later.' };
  const from = hhmm(input.from);
  const to = hhmm(input.to);
  if (!from || !to || to <= from) return { error: 'What time window? A start and a later end.' };

  const { found, pickups } = await findDelivery(who);
  const label = (f) => `${f.job_number || f.order_number}, ${f.customer_name || 'no name'}${f.city ? `, ${f.city}` : ''}`;
  if (!found.length) {
    if (pickups.length) return { error: `${pickups[0].order_number} for ${pickups[0].customer_name} is down as a pickup, not a delivery. Change it to delivery with an address first.` };
    return { error: `I cannot find an open delivery for ${who}.` };
  }
  if (found.length > 1) return { error: `More than one stop matches ${who}: ${found.slice(0, 6).map(label).join('; ')}. Which one?` };
  const hit = found[0];

  const phone = phoneKey(hit.phone || hit.order_phone);
  const window = `between ${clock(from)} and ${clock(to)}`;
  let sms = null;
  let noText = '';
  if (input.tell_customer) {
    if (!phone || phone.length < 12) noText = 'There is no usable phone number on it, so I cannot text them';
    else {
      try {
        const { consentStatus } = await import('./consent');
        const st = (await consentStatus([phone], 'sms')).get(phone);
        if (st?.basis === 'withdrawn') noText = 'They have opted out of texts, so I will not text them. Ring them';
      } catch {
        noText = 'I could not check whether they have opted out of texts, so I will not text them';
      }
    }
    if (!noText) {
      const brand = hit.client_id ? 'RS Solutions' : 'Bargain Bay';
      const first = String(hit.customer_name || '').trim().split(/\s+/)[0] || 'there';
      const visit = hit.type === 'service_call' ? 'service visit' : 'delivery';
      const body = `${brand}: Hi ${first}, your ${visit} is booked for ${dayWords(date)}, ${window}.`
        + `${hit.order_number ? ` Order ${hit.order_number}.` : ''}`
        + (hit.client_id ? '' : ` Questions? ${SALES_PHONE}.`);
      sms = { to: phone, body };
    }
  }
  const summary = `book ${hit.customer_name || who}'s ${hit.type === 'service_call' ? 'service visit' : 'delivery'} (${hit.job_number || hit.order_number}) for ${dayWords(date)} ${window}`
    + `${hit.driver_name ? ` with ${hit.driver_name}` : ', no driver on it yet'}`
    + (sms ? `, and text ${formatPhone(sms.to)}: "${sms.body}"` : input.tell_customer ? `. ${noText}` : ', without texting them');
  return { hit, date, from, to, sms, noText, summary };
}

async function bookDelivery(input, ctx, said) {
  const plan = await planBooking(input);
  if (plan.error) return { error: plan.error };
  if (ctx.dry) return { ok: true, said: `would ${plan.summary}` };
  const { hit, date, from, to } = plan;
  const by = { name: 'Manager' };
  const jobs = await import('./jobs');

  let stop = hit.job_number || null;
  try {
    if (hit.order_id && hit.delivery_method === 'delivery' && hit.type !== 'service_call') {
      // Same function as "assign" on the Orders screen. The driver is passed back
      // in because leaving it out would take them off the stop.
      const { assignDelivery } = await import('./drivers');
      const r = await assignDelivery(hit.order_id, { deliveryDate: date, driverId: hit.driver_id });
      if (r?.board?.ok) stop = r.board.job;
      else if (!hit.job_number) return { error: r?.board?.reason || 'I could not put that order on the board.' };
      else await jobs.assignJob(hit.id, { jobDate: date }, by);
    } else {
      await jobs.assignJob(hit.id, { jobDate: date }, by);
    }
    const { rows: [j] } = await query('SELECT id FROM jobs WHERE job_number = $1', [stop]);
    await jobs.updateJob(j.id, { windowStart: from, windowEnd: to }, by);
    hit.id = j.id;
  } catch (e) {
    return { error: e.message || 'That did not work.' };
  }

  let told = plan.noText ? `. ${plan.noText}` : '';
  if (plan.sms) {
    const { rows: sent } = await query(`SELECT 1 FROM job_events WHERE job_id = $1 AND event = 'customer_texted' AND detail = $2`, [hit.id, plan.sms.body]);
    if (sent.length) told = '. They were already texted exactly that, so I did not send it again';
    else {
      const { sendSms } = await import('./sms');
      const r = await sendSms(plan.sms);
      if (r.ok) {
        await jobs.noteJobEvent(hit.id, 'customer_texted', plan.sms.body, by);
        told = ' and they have been texted';
      } else {
        told = `. The text did NOT go (${r.reason || r.error || 'send failed'}), so ring them`;
      }
    }
  }
  const line = `${hit.customer_name || input.who} is booked for ${dayWords(date)}, ${clock(from)} to ${clock(to)}, stop ${stop}${told}`;
  await said(ctx.callId, ctx.dept, 'book_delivery', line, { stop, date, from, to });
  return { ok: true, said: line };
}

// ── Service call ────────────────────────────────────────────────────────────
// Past buyers "who" could be, from the same search the dispatch form uses.
async function buyersFor(who) {
  const { findServiceCustomers } = await import('./jobs');
  const byName = !/[@\d]/.test(who);
  const rows = await findServiceCustomers(byName ? words(who).join(' ') : who);
  return byName ? rows.filter((r) => nameMatches(r.name, who)) : rows;
}

async function openCall(input, ctx, said) {
  const who = text(input.who);
  const problem = text(input.problem);
  if (who.length < 2) return { error: 'Whose appliance?' };
  if (!problem) return { error: 'What is wrong with it?' };
  const types = parseStockQuery(input.appliance || problem).types.map((t) => t.key);
  const appliance = text(input.appliance) || types[0] || '';
  const day = text(input.date);
  if (day && (!isDay(day) || day < torontoToday())) return { error: 'Which day for the visit? Today or later.' };
  const from = input.from ? hhmm(input.from) : null;
  const to = input.to ? hhmm(input.to) : null;
  if ((input.from || input.to) && !(from && to && to > from)) return { error: 'What time window? A start and a later end.' };

  const jobs = await import('./jobs');
  await jobs.ensureJobSchema();
  const number = /^BB-?\d+$/i.test(who) || /^BB-?\d+$/i.test(text(input.order_number));
  const found = await buyersFor(text(input.order_number) || who);
  if (found.length > 1) {
    return { error: `More than one past customer matches ${who}: ${found.map((f) => personLabel(f)).join('; ')}. Which one?` };
  }
  const buyer = found[0] || null;
  const name = buyer?.name || (number ? '' : who);

  // Already open? A second ticket would count one problem twice.
  const { rows: tickets } = await query(
    `SELECT id, ticket_number, customer_name, email, appliance, issue FROM service_tickets WHERE status = ANY($1) ORDER BY id DESC LIMIT 300`,
    [jobs.TICKET_OPEN_STATES]);
  const open = tickets.filter((t) => (buyer?.email && !isQuickSaleEmail(buyer.email) && text(t.email).toLowerCase() === buyer.email) || nameMatches(t.customer_name, name || who));
  if (open.length && !input.new_ticket) {
    if (!input.revisit) {
      return { error: `There is already an open call: ${open.map((t) => `${t.ticket_number}, ${t.customer_name}, ${t.appliance || 'appliance not named'}, "${String(t.issue || '').slice(0, 80)}"`).join('; ')}. Another visit on it, or a new fault?` };
    }
    if (open.length > 1) return { error: `More than one call is open: ${open.map((t) => t.ticket_number).join(', ')}. Book that one from the dispatch page.` };
    if (ctx.dry) return { ok: true, said: `would book another visit on ${open[0].ticket_number}` };
    try {
      const j = await jobs.bookRevisit(open[0].id, BY(ctx));
      const jobId = j?.id;
      if (jobId && day) await jobs.assignJob(jobId, { jobDate: day }, BY(ctx));
      if (jobId && from) await jobs.updateJob(jobId, { windowStart: from, windowEnd: to }, BY(ctx));
      const line = `another visit is booked on ${open[0].ticket_number} for ${open[0].customer_name}${day ? `, ${dayWords(day)}` : ', no day yet'}`;
      await said(ctx.callId, ctx.dept, 'open_service_call', line, { ticket: open[0].ticket_number });
      return { ok: true, said: line };
    } catch (e) {
      return { error: e.message || 'That did not work.' };
    }
  }

  // Which sale is it?
  let order = null;
  let orders = buyer ? await jobs.ordersForServiceCall(buyer.email) : [];
  if (buyer && isQuickSaleEmail(buyer.email)) orders = orders.filter((o) => nameMatches(o.name, name));
  const wanted = text(input.order_number) || (/^BB-?\d+$/i.test(who) ? who : '');
  if (wanted) {
    order = orders.find((o) => String(o.orderNumber).toUpperCase() === wanted.toUpperCase()) || null;
    if (!order) return { error: `I cannot find order ${wanted}.` };
  } else if (orders.length && appliance) {
    const has = orders.filter((o) => searchStockUnits(
      o.items.map((i, n) => ({ id: String(n), description: i.title || '', search: String(i.title || '').toLowerCase() })), appliance).units.length);
    if (has.length > 1) return { error: `${name} has bought more than one: ${has.map((o) => `${o.orderNumber} on ${o.date}`).join('; ')}. Which order?` };
    order = has[0] || null;
  }

  const last = order || orders[0] || buyer || {};
  const address = text(input.address) || text(last.address) || text(buyer?.address);
  if (!address) {
    return { error: buyer ? `I have no address for ${name}. Where is it?` : `I cannot find a past sale to ${who}. If it is not one of ours, I need the address.` };
  }
  if (!name) return { error: 'What is the customer\'s name?' };
  const linked = order ? `, linked to ${order.orderNumber}` : buyer ? ', not linked to a sale because I see none with that appliance' : ', not linked to a sale of ours';
  if (ctx.dry) return { ok: true, said: `would open a service call for ${name}, ${appliance || 'appliance'}${linked}` };

  const own = !input.address;
  const stop = {
    type: 'service_call', source: order ? 'bargain_bay' : 'manual', customerName: name,
    phone: text(input.phone) || last.phone || buyer?.phone || '',
    email: buyer && !isQuickSaleEmail(buyer.email) ? buyer.email : '',
    address, city: text(input.city) || (own ? last.city : '') || '', postal: text(input.postal) || (own ? last.postal : '') || '',
    appliance: (order?.items || []).find((i) => parseStockQuery(i.title).types.some((t) => types.includes(t.key)))?.title || appliance,
    issue: problem, jobDate: day || null, windowStart: from, windowEnd: to, createdBy: BY(ctx)
  };
  try {
    // A visit carrying the order id marks that order delivered when it is finished.
    // For a sale not delivered yet, only the ticket points at it.
    let made;
    if (order && order.status !== 'delivered') {
      const ticket = await jobs.openTicket({ ...stop, orderId: order.id, priority: input.urgent ? 'urgent' : 'normal' });
      made = await jobs.createJob({ ...stop, ticketId: ticket.id });
    } else {
      made = await jobs.createJob({ ...stop, orderId: order?.id || null });
    }
    if (input.urgent) await query(`UPDATE service_tickets SET priority = 'urgent' WHERE id = $1`, [made.ticketId]);
    const line = `service call ${made.ticketNumber} is open for ${name}, ${appliance || 'appliance'}, stop ${made.jobNumber}${day ? ` on ${dayWords(day)}` : ' with no day yet'}${linked}`;
    await said(ctx.callId, ctx.dept, 'open_service_call', line, { ticket: made.ticketNumber, stop: made.jobNumber, order: order?.orderNumber || null });
    return { ok: true, said: line, ticket: made.ticketNumber };
  } catch (e) {
    return { error: e.message || 'That did not work.' };
  }
}

// ── The doors the Manager comes through ─────────────────────────────────────
const PLANS = { raise_invoice: planInvoice, send_quote: planQuote, book_delivery: planBooking };

// Ask before asking for a yes: a missing answer or two Peters is a question, not
// a read-back. Returns { error } or null.
export async function precheckF(name, input = {}) {
  if (!PLANS[name]) return null;
  try {
    const plan = await PLANS[name](input);
    return plan.error ? { error: plan.error } : null;
  } catch (e) {
    return { error: e.message || 'I could not work that out.' };
  }
}

// Built from the records, never from the model's strings.
export async function readBackF(name, input = {}) {
  if (!PLANS[name]) return name;
  const plan = await PLANS[name](input).catch((e) => ({ error: e.message }));
  return plan.error ? `nothing yet, because I need an answer first. ${plan.error}` : plan.summary;
}

export async function runToolF(name, input = {}, ctx = {}, said = async () => {}) {
  if (name === 'raise_invoice') return raiseInvoice(input, ctx, said);
  if (name === 'send_quote') return sendQuote(input, ctx, said);
  if (name === 'hold_unit') return holdUnit(input, ctx, said);
  if (name === 'release_hold') return releaseHold(input, ctx, said);
  if (name === 'book_delivery') return bookDelivery(input, ctx, said);
  if (name === 'open_service_call') return openCall(input, ctx, said);
  return { error: 'Unknown tool.' };
}
