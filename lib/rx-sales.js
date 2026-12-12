// Receptionist ideas 101-123: selling like a good rep, and getting paid.
//
// Same rules as lib/receptionist.js, plus:
//  - What a number was shopping for is read and written ONLY against the
//    platform's caller id (caller_phone), never a number somebody recites.
//  - Texts go to the caller id or the number on the order, never a new one.
//  - Nothing here moves money, holds a unit or promises a price.
import { hasDb, query } from './db';
import { upsertCustomer } from './customers';
import { addTask, logActivity } from './crm';
import { sendSms, marketingFrom } from './sms';
import { getAvailable, getById } from './inventory';
import { decorate } from './pricing';
import { consentStatus, grantConsent, filterAudience } from './consent';
import { getStoreCredit, normalizeCreditCode } from './store-credit';
import { balancesForOrders } from './jobs';
import { modelsMatch } from './stock-match';
import { specFor } from './model-specs';
import { attributesFor } from './shop-attributes';
import { unitWidth } from './widths-server';
import { linkToken } from './links';
import { brandFor } from './brands';
import { SITE_URL } from './site';
import { phoneKey, formatPhone, money, productPath, CONDITIONS, ETRANSFER_EMAIL } from './constants';
import {
  clean, cleanPhone, cleanEmail, smsWindowOpen, verifiedOrder, NO_MATCH_SAY,
  postToTeam, consultStock, unitMatches, normalizeOrderNumber
} from './receptionist';
import { logEvent, claim, countRecent } from './receptionist-log';

const BY = 'phone receptionist';
const yes = (v) => v === true || v === 'true';
const me = (b) => cleanPhone(b.caller_phone);
const fmt = (p) => { try { return p ? formatPhone(p) : ''; } catch { return p || ''; } };
const priceOf = (u) => Number(u.clientPrice ?? u.price) || 0;
const label = (u) => [u.make, u.model, u.category].filter(Boolean).join(' ');
const skuOf = (v) => clean(v, 60).toUpperCase();
const attrs = (u) => attributesFor(u, specFor(u), unitWidth(u));
const torontoDay = (d) => d.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const torontoHour = (d) => Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(d));
const addDays = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const niceDate = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const rows = async (sql, params) => {
  if (!hasDb()) return [];
  try { return (await query(sql, params)).rows; } catch (e) { console.error('rx-sales', e.message); return []; }
};
const stock = async () => { try { return await decorate(await getAvailable(), null); } catch (e) { console.error('rx-sales stock', e.message); return []; } };
const unitBySku = async (sku) => { try { return await getById(sku); } catch { return null; } };

// ---------------------------------------------------------------- what a number was looking at
async function memory(phone) {
  const key = phoneKey(phone || '');
  const out = { skus: [], budget: 0, finish: '' };
  if (!key) return out;
  const list = await rows(
    `SELECT kind, detail FROM receptionist_events WHERE phone_key = $1 AND kind IN ('shop_sku','shop_drop','shop_budget','shop_finish')
       AND at > now() - interval '90 days' ORDER BY id`, [key]);
  const skus = new Set();
  for (const r of list) {
    if (r.kind === 'shop_sku') { skus.delete(r.detail); skus.add(r.detail); }
    else if (r.kind === 'shop_drop') skus.delete(r.detail);
    else if (r.kind === 'shop_budget') out.budget = Number(r.detail) || 0;
    else out.finish = r.detail;
  }
  out.skus = [...skus].slice(-8);
  return out;
}

const FINISHES = [[/black stainless/, 'Black Stainless'], [/stainless/, 'Stainless Steel'], [/white/, 'White'], [/black/, 'Black'], [/panel/, 'Panel Ready']];
const finishWord = (s) => (FINISHES.find(([re]) => re.test(clean(s, 60).toLowerCase())) || [])[1] || '';

async function shoppingList(body) {
  const phone = me(body);
  if (!phone) return { ok: false, say: "I can't save a list without caller ID, but I'll keep track while we talk." };
  const sku = skuOf(body.sku);
  if (sku && body.reason === 'remove') await logEvent('shop_drop', { phone, detail: sku });
  else if (sku) {
    const unit = (await stock()).find((u) => skuOf(u.id) === sku);
    if (!unit) return { ok: false, gone: true, say: "That one isn't available any more. Let me find you the closest.", next: `Call closest_match with sku=${sku}.` };
    await logEvent('shop_sku', { phone, detail: unit.id });
  }
  const max = Number(body.max_price) || 0;
  if (max > 0) await logEvent('shop_budget', { phone, detail: String(Math.round(max)) });
  const wantFinish = finishWord(body.interest);
  if (wantFinish) await logEvent('shop_finish', { phone, detail: wantFinish });

  const m = await memory(phone);
  const avail = await stock();
  const items = [], gone = [];
  for (const s of m.skus) {
    const u = avail.find((x) => skuOf(x.id) === skuOf(s));
    if (u) items.push(u);
    else { const old = await unitBySku(s); gone.push(old ? `${label(old)} (reference ${s})` : s); }
  }
  const total = items.reduce((t, u) => t + priceOf(u), 0);
  const finishes = [...new Set([m.finish, ...items.map((u) => attrs(u).finish)].filter(Boolean))];
  const have = new Set(items.map((u) => u.category));
  const kitchen = [['Refrigerator', ['Refrigerator']], ['Range or cooktop', ['Range', 'Cooktop']], ['Dishwasher', ['Dishwasher']], ['Microwave or hood', ['Microwave', 'Range Hood']]];
  const isKitchen = kitchen.some(([, c]) => c.some((x) => have.has(x)));
  const arrived = [];
  for (const w of await watches(phone)) {
    const hit = avail.find((u) => u.model && modelsMatch(u.model, w.model));
    if (hit) arrived.push(`The ${w.model} they asked about is in: ${label(hit)}, ${money(priceOf(hit))}, reference ${hit.id}.`);
  }
  return {
    ok: true,
    items: items.map((u) => `${label(u)}, ${u.condition}, ${money(priceOf(u))}. Reference ${u.id}.`),
    gone,
    budget: m.budget || null,
    over_budget: m.budget > 0 && total > m.budget,
    finish_warning: finishes.length > 1 ? `The finishes do not all match: ${finishes.join(', ')}. Say so.` : '',
    still_to_pick: isKitchen ? kitchen.filter(([, c]) => !c.some((x) => have.has(x))).map(([n]) => n) : [],
    arrived,
    say: items.length
      ? `On your list: ${items.map((u) => `the ${u.make} ${String(u.category).toLowerCase()} at ${money(priceOf(u))}`).join(', ')}. That comes to ${money(total)} before tax and delivery. Nothing is held, and prices can change.`
      : 'Your list is empty so far.',
    say_how: 'Never pitch above the budget without saying it is above. Do not announce the budget unless they ask. Mention anything in gone and offer the closest match.'
  };
}

// ---------------------------------------------------------------- three choices
const TYPES = ['refrigerator', 'fridge', 'freezer', 'range', 'stove', 'cooktop', 'oven', 'washer', 'dryer', 'dishwasher', 'microwave', 'hood'];

async function threeChoices(body, { now = new Date() } = {}) {
  const phone = me(body);
  const m = phone ? await memory(phone) : { budget: 0, finish: '' };
  const max = Number(body.max_price) || m.budget || 0;
  const q = clean(body.interest ?? body.question ?? body.topic, 120).toLowerCase();
  const all = await stock();
  const asked = consultStock(all, { query: q, maxPrice: max });
  if (asked.ask_first) return { ok: false, ask_first: asked.ask_first, say: '' };
  const words = q.split(/[^a-z]+/);
  const type = TYPES.find((t) => words.includes(t) || words.includes(`${t}s`));
  if (!type) return { ok: false, say: 'Which appliance should I put choices together for?' };
  let pool = all.filter((u) => unitMatches(u, type));
  const finish = finishWord(q) || m.finish;
  const sameFinish = finish ? pool.filter((u) => attrs(u).finish === finish) : [];
  if (sameFinish.length) pool = sameFinish;
  if (max) pool = pool.filter((u) => priceOf(u) <= max);
  pool.sort((a, b) => priceOf(a) - priceOf(b));
  const seen = new Set();
  pool = pool.filter((u) => { const k = `${u.make} ${u.model || u.id}`; return seen.has(k) ? false : seen.add(k); });
  if (!pool.length) return { ok: false, say: max ? "I don't have one inside that budget right now. Could you go a little higher, or shall someone call you when one comes in?" : "I don't have one of those in right now." };
  const picks = pool.length <= 3 ? pool : [pool[0], pool[Math.floor((pool.length - 1) / 2)], pool[pool.length - 1]];
  const names = picks.length === 3 ? ['Good', 'Better', 'Best'] : picks.map((_, i) => `Choice ${i + 1}`);
  const choices = picks.map((u, i) => `${names[i]}: ${label(u)}, ${u.condition}, ${money(priceOf(u))}. Reference ${u.id}.`);

  let texted = false, textNote = `Ask: "Want me to text you these with photos?" Only call again with agreed=true after a yes.`;
  if (yes(body.agreed)) {
    if (!phone) textNote = 'No caller ID, so nothing can be texted.';
    else if (!smsWindowOpen(now)) textNote = 'It is too late to text now. Say so and offer a call-back.';
    else if (await countRecent('choices_text', phone) >= 2) textNote = 'Already texted choices today. Say so.';
    else {
      const sms = `Bargain Bay, from our call. Photos at each link:\n${picks.map((u, i) => `${names[i]}: ${label(u)} ${money(priceOf(u))} ${SITE_URL}${productPath(u)}`).join('\n')}\nNothing is held; prices can change.`;
      const r = await sendSms({ to: phone, body: sms }).catch(() => ({ ok: false }));
      texted = !!r.ok;
      if (texted) {
        await logEvent('choices_text', { phone });
        for (const u of picks) await logEvent('shop_sku', { phone, detail: u.id });
      }
      textNote = texted ? 'Texted. Tell them.' : 'The text did not go. Say so.';
    }
  }
  return { ok: true, choices, texted, text_note: textNote, say: texted ? "I've texted you all of them with a photo link for each." : '' };
}

// ---------------------------------------------------------------- the closest to the one that sold
async function closestMatch(body) {
  const sku = skuOf(body.sku);
  const old = sku ? await unitBySku(sku) : null;
  if (!old) return { ok: false, say: "I can't find that reference. What kind of appliance was it, and what size?" };
  const all = await stock();
  if (all.some((u) => skuOf(u.id) === skuOf(old.id))) return { ok: true, still_available: true, say: 'Good news, that one is still available right now.' };
  const phone = me(body);
  const max = Number(body.max_price) || (phone ? (await memory(phone)).budget : 0);
  let pool = all.filter((u) => u.category === old.category);
  if (!pool.length) return { ok: false, say: "That one is gone, and I don't have another of its kind in right now." };
  const within = max ? pool.filter((u) => priceOf(u) <= max) : pool;
  const over = !!max && !within.length;
  if (within.length) pool = within;
  const a = attrs(old);
  const score = (u) => {
    const b = attrs(u);
    let n = 0;
    if (old.model && u.model && modelsMatch(old.model, u.model)) n += 10;
    if (u.make === old.make) n += 2;
    if (a.widthIn && b.widthIn && Math.abs(a.widthIn - b.widthIn) <= 1) n += 4;
    for (const k of ['style', 'fuel', 'finish']) if (a[k] && a[k] === b[k]) n += 2;
    return n - Math.abs(priceOf(u) - priceOf(old)) / Math.max(1, priceOf(old));
  };
  const hit = [...pool].sort((x, y) => score(y) - score(x))[0];
  const b = attrs(hit);
  const diffs = [], same = [], unknown = [];
  const cmp = (name, x, y) => {
    if (!x || !y) { if (x || y) unknown.push(name); return; }
    if (String(x) === String(y)) same.push(name); else diffs.push(`${name}: ${y} instead of ${x}`);
  };
  cmp('brand', old.make, hit.make);
  cmp('condition', old.condition, hit.condition);
  cmp('width', a.widthIn && `${a.widthIn} inches`, b.widthIn && `${b.widthIn} inches`);
  cmp('style', a.style, b.style);
  cmp('fuel', a.fuel, b.fuel);
  cmp('finish', a.finish, b.finish);
  const gap = Math.round((priceOf(hit) - priceOf(old)) * 100) / 100;
  if (gap) diffs.push(`price: ${money(Math.abs(gap))} ${gap > 0 ? 'more' : 'less'}`);
  return {
    ok: true,
    closest: `${label(hit)}, ${hit.condition}, ${money(priceOf(hit))}. Reference ${hit.id}.`,
    differences: diffs, same, not_listed: unknown, over_budget: over,
    say: `That one isn't available any more. The closest is a ${label(hit)} at ${money(priceOf(hit))}.${diffs.length ? ` The differences: ${diffs.join('; ')}.` : ''}${over ? ' It is above the budget you gave me.' : ''}`,
    say_how: 'Do not claim anything in not_listed is the same.'
  };
}

// ---------------------------------------------------------------- one unit, honestly
async function unitFacts(body) {
  const sku = skuOf(body.sku);
  const all = await stock();
  const u = all.find((x) => skuOf(x.id) === sku);
  if (!u) return { ok: false, gone: true, say: "That one isn't available any more.", next: `Call closest_match with sku=${sku}.` };
  const only = !!u.model && all.filter((x) => x.make === u.make && x.model && modelsMatch(x.model, u.model)).length === 1;
  const photos = (u.photos?.length || 0) + (u.rsopsPhotos?.length || 0);
  const off = Number(u.compareAt) - priceOf(u);
  return {
    ok: true,
    unit: `${label(u)}, ${money(priceOf(u))}`,
    condition: u.condition || null,
    condition_means: CONDITIONS[u.condition] || null,
    photos_of_this_unit: photos,
    below_retail: off > 0 ? `${money(off)} below the listed retail price` : '',
    reason_today: only ? "It's the only one of that model we have in stock right now." : '',
    inspection_notes: "This unit's own inspection notes are not available to you. If asked about a particular mark, say you will have someone check it and call note_gap.",
    say: `${u.condition ? `This one is ${u.condition}. ${CONDITIONS[u.condition] || ''}` : ''}`.trim(),
    say_how: 'Give reason_today only as written. If it is empty, do not push them to buy today.'
  };
}

// ---------------------------------------------------------------- dates they give us
const PROMISES = { callback: 'Call back', deposit: 'Deposit promised', move_in: 'Move-in', renovation: 'Renovation' };

async function followUpDate(body, { now = new Date() } = {}) {
  const phone = cleanPhone(body.phone) || me(body);
  const topic = PROMISES[body.topic] ? body.topic : 'callback';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? body.date : '';
  const today = torontoDay(now);
  if (!phone) return { ok: false, say: 'What number can we reach you on?' };
  if (!date || Number.isNaN(Date.parse(date)) || date < today || date > addDays(today, 400)) {
    return { ok: false, say: topic === 'deposit' ? 'What day will you send the deposit?' : topic === 'callback' ? 'What day should we call you?' : 'What date are you working towards?' };
  }
  const name = clean(body.name, 80);
  const note = clean(body.note ?? body.reason ?? body.interest, 240);
  const early = topic === 'move_in' || topic === 'renovation';
  let due = early ? addDays(date, -14) : date;
  if (due < today) due = today;
  let saved = false;
  if (hasDb()) {
    try {
      const customerId = await upsertCustomer({ phone, name: name || null });
      if (customerId) {
        const title = clean(`Promised: ${PROMISES[topic]} ${date}${note ? ` - ${note}` : ''}`, 280);
        const open = await rows('SELECT 1 FROM customer_tasks WHERE customer_id=$1 AND title=$2 AND done_at IS NULL LIMIT 1', [customerId, title]);
        if (!open.length) {
          await addTask({ customerId, title, note: `Phone: ${fmt(phone)}\n${early ? `Delivery should be planned around ${date}.\n` : ''}${body.order_number ? `Order given: ${normalizeOrderNumber(body.order_number)}\n` : ''}Taken by the phone receptionist.`, dueOn: due, ownerEmail: null, createdBy: BY });
          await logActivity({ customerId, kind: 'call', byName: 'Phone receptionist', body: title });
          if (topic === 'deposit') await postToTeam({ kind: 'sales', handoff: true, title: `Deposit promised for ${date}`, lines: [`${name || 'Caller'}, ${fmt(phone)}`, note, 'Nothing is held and no money has been received on this call.'] });
        }
        saved = true;
      }
    } catch (e) { console.error('rx-sales follow up', e.message); }
  }
  if (!saved) return { ok: false, say: "I couldn't save that date from here, so please expect to confirm it with our team." };
  return {
    ok: true, due,
    say: topic === 'deposit'
      ? `I've noted the deposit for ${niceDate(date)}, and someone will follow up then. Nothing is held until the team confirms it.`
      : early ? `I've noted ${niceDate(date)}. Someone will be in touch ahead of it to plan things.`
        : `I've put down a call to you for ${niceDate(date)}.`
  };
}

// ---------------------------------------------------------------- "tell me when that model comes in"
const modelKey = (s) => clean(s, 40).toUpperCase().replace(/[^A-Z0-9/-]/g, '');

async function watches(phone) {
  const key = phoneKey(phone || '');
  if (!key) return [];
  return (await rows(`SELECT id, detail FROM receptionist_events WHERE kind='sales_watch' AND phone_key=$1 AND at > now() - interval '60 days' ORDER BY id`, [key]))
    .map((r) => ({ id: r.id, model: r.detail }));
}

async function watchModel(body) {
  const phone = me(body);
  if (!phone) return { ok: false, say: 'I need caller ID to text you, so let me have someone note it instead.', next: 'Use take_message.' };
  let model = modelKey(body.interest);
  if (!model && body.sku) model = modelKey((await unitBySku(skuOf(body.sku)))?.model);
  if (model.length < 5 || !/\d/.test(model)) return { ok: false, say: 'What is the model number?' };
  const hit = (await stock()).find((u) => u.model && modelsMatch(u.model, model));
  if (hit) return { ok: true, in_stock: true, say: `We have it now: ${label(hit)} at ${money(priceOf(hit))}.`, reference: hit.id };
  if (!yes(body.agreed)) {
    return { ok: false, ask_consent: `Ask: "Want me to text ${fmt(phone)} if a ${model} comes in? You can reply STOP any time." Only call again with agreed=true after a clear yes.`, say: '' };
  }
  const have = await watches(phone);
  if (have.some((w) => modelsMatch(w.model, model))) return { ok: true, say: "You're already on the list for that model." };
  if (have.length >= 5) return { ok: false, say: "You've already got five models on the list, so I'll have the team look after this one." };
  if (!await logEvent('sales_watch', { phone, detail: model })) return { ok: false, say: "I couldn't save that here, so I'll have the team keep an eye out." };
  let textable = false;
  try {
    const s = (await consentStatus([phone], 'sms')).get(phone);
    if (s?.basis !== 'withdrawn') {
      await grantConsent({ channel: 'sms', phone, source: 'phone_call', evidence: `Said yes on a phone call to "Want me to text you if a ${model} comes in? You can reply STOP any time."`, actor: BY });
      textable = true;
    }
  } catch (e) { console.error('rx-sales consent', e.message); }
  return { ok: true, say: textable ? "Done. If that model comes in within two months, we'll text you." : "I've noted it. You've opted out of our texts, so someone will call instead." };
}

// ---------------------------------------------------------------- the invoice
async function orderInvoice(orderId) {
  const [inv] = await rows(
    `SELECT id, number, status, brand, subtotal::float8 AS subtotal, hst::float8 AS hst, total::float8 AS total
       FROM invoices WHERE order_id = $1 AND status IN ('open','partial','paid') ORDER BY id DESC LIMIT 1`, [orderId]);
  if (!inv) return null;
  const [p] = await rows('SELECT coalesce(sum(amount),0)::float8 AS paid FROM invoice_payments WHERE invoice_id = $1', [inv.id]);
  inv.paid = inv.status === 'paid' ? inv.total : Number(p?.paid) || 0;
  inv.balance = Math.max(0, Math.round((inv.total - inv.paid) * 100) / 100);
  return inv;
}

function invoiceUrl(inv) {
  const t = linkToken('invoice', inv.number);
  return t ? `${brandFor(inv.brand).url()}/invoice/${encodeURIComponent(inv.number)}?t=${t}` : '';
}

async function invoiceHelp(body, { now = new Date() } = {}) {
  const phone = cleanPhone(body.phone) || me(body);
  const v = await verifiedOrder(body.order_number, phone);
  if (!v.ok) return { ok: false, verified: false, say: NO_MATCH_SAY };
  const order = v.order;
  const inv = await orderInvoice(order.id);
  if (!inv) return { ok: false, verified: true, say: "I can't see an invoice for that order, so I'll have the team send it to you.", next: 'Use take_message.' };
  const topic = ['explain', 'send_link', 'paid', 'other_email'].includes(body.topic) ? body.topic : 'explain';
  const to = cleanPhone(order.phone);

  if (topic === 'explain') {
    const items = await rows('SELECT description, amount::float8 AS amount, refunded_at FROM invoice_items WHERE invoice_id=$1 ORDER BY id', [inv.id]);
    const lines = items.map((i) => `${clean(i.description, 90)}: ${i.amount < 0 ? `${money(-i.amount)} off` : money(i.amount)}${i.refunded_at ? ' (refunded)' : ''}`);
    return {
      ok: true, verified: true, invoice: inv.number, lines,
      tax: money(inv.hst || 0), total: money(inv.total), paid: money(inv.paid), balance: money(inv.balance),
      say: `Invoice ${inv.number} totals ${money(inv.total)}, including ${money(inv.hst || 0)} tax. ${inv.balance > 0 ? `${money(inv.balance)} is still owing.` : 'It is paid.'}`,
      say_how: 'Go through the lines one at a time. Line amounts are before tax. Do not explain a charge beyond what its line says.'
    };
  }

  if (topic === 'send_link') {
    const url = invoiceUrl(inv);
    if (!url || !to) return { ok: false, say: "I can't text it from here, so I'll have the team send it." };
    if (!smsWindowOpen(now)) return { ok: false, say: "It's late to text, so the team will send it in the morning.", next: 'Use take_message.' };
    if (await countRecent('invoice_text', to)) return { ok: false, say: 'I already texted that link today. It should be on your phone.' };
    const r = await sendSms({ to, body: `Bargain Bay: invoice ${inv.number} for order ${order.order_number}${inv.balance > 0 ? `, ${money(inv.balance)} owing` : ''}. View it and how to pay: ${url}` }).catch(() => ({ ok: false }));
    if (!r.ok) return { ok: false, say: "That text didn't go through, so I'll have the team send it." };
    await logEvent('invoice_text', { phone: to, detail: inv.number });
    return { ok: true, verified: true, say: "I've just texted a secure link to the number on your order. We never take card numbers over the phone." };
  }

  if (topic === 'paid') {
    if (inv.balance <= 0) return { ok: true, verified: true, say: `Our books show invoice ${inv.number} is paid in full. Thank you.` };
    if (await claim('paycheck', `${inv.number}:${torontoDay(now)}`)) {
      await logEvent('sales_paycheck', { phone: to, detail: `${inv.id}|${inv.paid}` });
      await followTask(to, order.name, `Check e-transfer: ${order.order_number} ${inv.number}`, `Caller says they have paid. ${money(inv.balance)} shows as owing. Check the bank and record it.`, torontoDay(now));
      await postToTeam({ kind: 'sales', handoff: true, title: `Check a payment: ${inv.number}`, lines: [`${order.order_number} says they have paid. ${money(inv.balance)} still shows owing.`, `Check ${ETRANSFER_EMAIL} and record it on the invoice. The customer is texted once it is recorded.`] });
    }
    return { ok: true, verified: true, received: false, say: `${inv.paid > 0 ? `We have ${money(inv.paid)} recorded, with ${money(inv.balance)} still showing as owing.` : "I don't see that payment recorded yet."} I've asked the team to check, and you'll hear from us once it's in our books.` };
  }

  const second = cleanEmail(body.email);
  await followTask(to, order.name, `Invoice copy to a second email: ${order.order_number} ${inv.number}`,
    `Caller asked for a copy${second ? ` to ${second} (given on the phone, NOT checked)` : ''}. Confirm with the address on the order before sending.`, torontoDay(now));
  return { ok: true, verified: true, sent: false, say: "For your safety I only send invoices to the address already on the order. I can send it there now for you to forward, and I've asked the team about the second address.", next: 'If they want the copy now, use resend_invoice.' };
}

async function followTask(phone, name, title, note, dueOn) {
  if (!hasDb() || !phone) return;
  try {
    const customerId = await upsertCustomer({ phone, name: clean(name, 80) || null });
    if (!customerId) return;
    const t = clean(title, 280);
    const open = await rows('SELECT 1 FROM customer_tasks WHERE customer_id=$1 AND title=$2 AND done_at IS NULL LIMIT 1', [customerId, t]);
    if (!open.length) await addTask({ customerId, title: t, note: `Phone: ${fmt(phone)}\n${note}`, dueOn, ownerEmail: null, createdBy: BY });
  } catch (e) { console.error('rx-sales task', e.message); }
}

// ---------------------------------------------------------------- store credit
const NO_CREDIT = "I don't find a balance on that code. Could you check the letters and numbers?";

async function creditBalance(body) {
  const phone = me(body);
  if (!phone) return { ok: false, say: 'I can only check a code when your number shows on the call. You can also check it at checkout on our website.' };
  if (!normalizeCreditCode(body.code)) return { ok: false, say: 'The code starts with S C and has eight more letters or numbers. Could you read it to me?' };
  const [all] = await rows(`SELECT count(*)::int AS n FROM receptionist_events WHERE kind='credit_try' AND at > now() - interval '1 hour'`);
  if (await countRecent('credit_try', phone) >= 5 || (all?.n || 0) >= 30) return { ok: false, say: "I can't check any more codes right now, so I'll have someone call you." };
  await logEvent('credit_try', { phone });
  let credit = null;
  try { credit = await getStoreCredit(body.code); } catch (e) { console.error('rx-sales credit', e.message); return { ok: false, say: "I can't check it just now, so I'll have someone confirm it." }; }
  if (!credit || credit.balance <= 0.004) return { ok: false, say: NO_CREDIT };
  return { ok: true, balance: credit.balance, say: `That code has ${money(credit.balance)} left on it.` };
}

export const ACTIONS = {
  shopping_list: { use: 'Call when they like a unit, give a budget or finish, or ask where the list stands (whole kitchen, or a returning shopper). reason="remove" takes one off.', params: ['caller_phone', 'sku', 'max_price', 'interest', 'reason'], handler: shoppingList },
  three_choices: { use: 'Call to offer good, better and best of one appliance type. agreed=true only after they say yes to a text.', params: ['caller_phone', 'interest', 'max_price', 'agreed'], handler: threeChoices },
  closest_match: { use: 'Call when the unit they wanted is gone, with its reference.', params: ['caller_phone', 'sku', 'max_price'], handler: closestMatch },
  unit_facts: { use: 'Call when they ask about the condition of one unit, or whether to buy today.', params: ['sku'], handler: unitFacts },
  follow_up_date: { use: 'Call when they say "I will think about it" and agree a day, mention a move-in or renovation date, or promise a deposit. topic = callback, deposit, move_in or renovation; date = YYYY-MM-DD.', params: ['phone', 'caller_phone', 'name', 'topic', 'date', 'note', 'order_number'], handler: followUpDate },
  watch_model: { use: 'Call when they want a particular model number we do not have. interest = the model number.', params: ['caller_phone', 'interest', 'sku', 'agreed'], handler: watchModel },
  invoice_help: { use: 'Call about an invoice or a payment: topic = explain, send_link, paid (they say they sent an e-transfer) or other_email. Needs order number and the phone on the order.', params: ['order_number', 'phone', 'caller_phone', 'topic', 'email'], handler: invoiceHelp },
  credit_balance: { use: 'Call when they want the balance on a store credit code they read to you.', params: ['caller_phone', 'code'], handler: creditBalance }
};

export const PROMPT = `SELLING
- Before suggesting anything, find out who the appliance is for (household size, their own home, tenants or a rental) and let that shape the suggestion: capacity for big families, plain and hard-wearing for rentals.
- If they mention only a washer or only a dryer, offer the matching one once (matching_items). Drop it if they are not interested.
- Use shopping_list as they choose things. Keep finishes matched. If it returns a budget, pass it as max_price when searching and never pitch above it without saying it is above.
- When a unit is gone, say so and use closest_match. State the differences exactly; never say something matches if it is not listed.
- For a visit, put the references they liked in visit_request's interest so staff can pull them to the front.
- "I'll think about it": ask which day to call, then follow_up_date. Also use it for a move-in or renovation date.
- If they say they are a contractor, landlord or buy in quantity, put that word at the start of the sales_lead interest.
- Never invent a reason to hurry. Only the reason_today from unit_facts, and never promise a delivery day.
PAYMENTS
- Invoices, balances and payments need the order number and the phone on the order (invoice_help). Never take card numbers. Never say a payment arrived unless the tool says so.`;

// ---------------------------------------------------------------- every ten minutes

/** The morning of a booked visit: what to have at the front. */
async function pullLists(now) {
  if (torontoHour(now) < 8 || torontoHour(now) >= 20) return 0;
  const today = torontoDay(now);
  const visits = await rows(
    `SELECT t.id, t.title, c.name, c.phone FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE t.created_by = $1 AND t.done_at IS NULL AND t.title LIKE $2 ORDER BY t.title LIMIT 20`, [BY, `Showroom visit ${today} %`]);
  if (!visits.length) return 0;
  const { currentLocations } = await import('./locations');
  const avail = await stock();
  let posted = 0;
  for (const v of visits) {
    const m = await memory(v.phone);
    const said = (v.title.toUpperCase().match(/[A-Z0-9][A-Z0-9._-]{4,}/g) || []).filter((s) => avail.some((u) => skuOf(u.id) === s));
    const skus = [...new Set([...said, ...m.skus.map(skuOf)])];
    if (!skus.length || !await claim('pull_list', v.id)) continue;
    let where = new Map();
    try { where = await currentLocations(skus); } catch { /* spots are a convenience */ }
    const lines = skus.map((s) => {
      const u = avail.find((x) => skuOf(x.id) === s);
      return u ? `${u.id}: ${label(u)}, spot ${where.get(u.id)?.code || 'not recorded'}` : `${s}: NO LONGER AVAILABLE, tell them before they drive`;
    });
    await postToTeam({ kind: 'warehouse', handoff: true, title: `Pull for ${v.title.slice(15, 31)} visit: ${v.name || 'Caller'}`, lines: [`${v.name || 'Caller'} ${fmt(v.phone)}. Have these clean and reachable:`, ...lines] });
    posted++;
  }
  return posted;
}

/** A lead from someone who buys in quantity is pointed out, with who served them last. */
async function repeatBuyers(now) {
  const leads = await rows(
    `SELECT t.id, t.title, c.name, c.phone FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE t.created_by = $1 AND t.done_at IS NULL AND t.title LIKE '%(phone lead)%'
        AND t.created_at > $2::timestamptz - interval '24 hours' ORDER BY t.id LIMIT 30`, [BY, now.toISOString()]);
  let flagged = 0;
  for (const l of leads) {
    const digits = String(l.phone || '').replace(/\D/g, '').slice(-10);
    const orders = digits.length === 10 ? await rows(
      `SELECT to_jsonb(o)->>'sales_rep' AS rep,
              (SELECT count(*) FROM order_items i WHERE i.order_id = o.id AND coalesce(i.kind,'unit') = 'unit')::int AS units
         FROM orders o WHERE right(regexp_replace(coalesce(o.phone,''), '\\D', '', 'g'), 10) = $1
          AND o.status NOT IN ('cancelled','refunded','pending_payment') AND o.created_at > $2::timestamptz - interval '365 days'
        ORDER BY o.created_at DESC`, [digits, now.toISOString()]) : [];
    const units = orders.reduce((t, o) => t + o.units, 0);
    const trade = /contractor|landlord|property manag|builder/i.test(l.title);
    if (!trade && orders.length < 3 && units < 5) continue;
    if (!await claim('bulk_buyer', l.id)) continue;
    const rep = orders.find((o) => o.rep)?.rep;
    const line = `${l.name || 'Caller'} ${fmt(l.phone)} looks like a ${trade ? 'trade' : 'repeat bulk'} buyer (${orders.length} orders, ${units} units in a year).${rep ? ` ${rep} served them last: please hand it to ${rep}.` : ''}`;
    await rows('UPDATE customer_tasks SET note = left(coalesce(note, \'\') || $2, 2000) WHERE id = $1', [l.id, `\n${line}`]);
    await postToTeam({ kind: 'sales', handoff: true, title: 'Trade or bulk buyer waiting', lines: [line] });
    flagged++;
  }
  return flagged;
}

async function watchArrivals(now) {
  if (!smsWindowOpen(now)) return 0;
  const list = await rows(`SELECT id, phone_key AS phone, detail AS model FROM receptionist_events
    WHERE kind='sales_watch' AND at > $1::timestamptz - interval '60 days' AND phone_key IS NOT NULL ORDER BY id`, [now.toISOString()]);
  if (!list.length) return 0;
  const avail = await stock();
  let told = 0;
  for (const w of list) {
    const u = avail.find((x) => x.model && modelsMatch(x.model, w.model));
    if (!u || !await claim('watch_hit', w.id)) continue;
    const { allowed } = await filterAudience([{ phone: w.phone }], 'sms');
    let texted = false;
    if (allowed.length) {
      const r = await sendSms({ to: w.phone, from: marketingFrom(), body: `Bargain Bay: the ${w.model} you asked about is in, ${money(priceOf(u))}. ${SITE_URL}${productPath(u)} Reply STOP to unsubscribe.` }).catch(() => ({ ok: false }));
      texted = !!r.ok;
    }
    await followTask(w.phone, '', `Model arrived: ${w.model} (${u.id})`, texted ? 'They have been texted. Follow up.' : 'NOT texted. Call them.', torontoDay(now));
    await postToTeam({ kind: 'sales', handoff: !texted, title: `Model a caller wanted is in: ${w.model}`, lines: [`${fmt(w.phone)} asked for it. ${texted ? 'Texted.' : 'Not texted, please call.'} Unit ${u.id}.`] });
    told++;
  }
  return told;
}

/** "You'll hear from us once it's in our books": kept here. */
async function paidTexts(now) {
  if (!smsWindowOpen(now)) return 0;
  const list = await rows(`SELECT id, phone_key AS phone, detail FROM receptionist_events
    WHERE kind='sales_paycheck' AND at > $1::timestamptz - interval '72 hours' AND phone_key IS NOT NULL`, [now.toISOString()]);
  let sent = 0;
  for (const e of list) {
    const [id, before] = String(e.detail).split('|');
    const [inv] = await rows(
      `SELECT i.number, i.status, (SELECT coalesce(sum(amount),0) FROM invoice_payments p WHERE p.invoice_id = i.id)::float8 AS paid
         FROM invoices i WHERE i.id = $1 AND i.status IN ('partial','paid')`, [Number(id)]);
    if (!inv || (inv.status !== 'paid' && inv.paid <= Number(before) + 0.005)) continue;
    if (!await claim('paid_text', e.id)) continue;
    const r = await sendSms({ to: e.phone, body: `Bargain Bay: your payment on invoice ${inv.number} is now recorded${inv.status === 'paid' ? ' and it is paid in full' : ''}. Thank you.` }).catch(() => ({ ok: false }));
    if (r.ok) sent++;
  }
  return sent;
}

/** The day before delivery, one polite reminder to the number on the order. */
async function balanceReminders(now) {
  if (torontoHour(now) < 9 || torontoHour(now) >= 20) return 0;
  const tomorrow = addDays(torontoDay(now), 1);
  const jobs = await rows(
    `SELECT j.id, o.id AS order_id, o.order_number, o.phone FROM jobs j JOIN orders o ON o.id = j.order_id
      WHERE j.type = 'delivery' AND j.job_date = $1::date AND j.status NOT IN ('done','failed','cancelled')
        AND o.status NOT IN ('cancelled','refunded') ORDER BY j.id`, [tomorrow]);
  if (!jobs.length) return 0;
  const owing = await balancesForOrders(jobs.map((j) => j.order_id));
  let sent = 0;
  for (const j of jobs) {
    const b = owing.get(j.order_id);
    const to = cleanPhone(j.phone);
    if (!b || !(b.balanceDue > 0) || !to) continue;
    if (!await claim('balance_remind', `${j.order_id}:${tomorrow}`)) continue;
    const [inv] = await rows('SELECT number, brand FROM invoices WHERE number = $1', [b.invoiceNumber]);
    const url = inv ? invoiceUrl(inv) : '';
    const r = await sendSms({ to, body: `Bargain Bay: a friendly reminder that ${money(b.balanceDue)} is still owing on order ${j.order_number}, with delivery booked for tomorrow.${url ? ` Details and how to pay: ${url}` : ''} Already paid? Thank you, no need to reply.` }).catch(() => ({ ok: false }));
    if (r.ok) sent++;
  }
  return sent;
}

/** Looks like the same thing twice. A person decides; nothing is changed. */
export async function likelyDuplicates({ now = new Date(), days = 3 } = {}) {
  const since = new Date(now.getTime() - days * 86400000).toISOString();
  const [orders, payments, over] = await Promise.all([
    rows(`SELECT a.order_number AS x, b.order_number AS y, a.total::float8 AS total FROM orders a JOIN orders b
            ON b.id > a.id AND b.total = a.total AND b.created_at - a.created_at BETWEEN interval '-48 hours' AND interval '48 hours'
           AND right(regexp_replace(coalesce(b.phone,''), '\\D', '', 'g'), 10) = right(regexp_replace(coalesce(a.phone,''), '\\D', '', 'g'), 10)
         WHERE length(regexp_replace(coalesce(a.phone,''), '\\D', '', 'g')) >= 10 AND a.total > 0
           AND a.status NOT IN ('cancelled','refunded') AND b.status NOT IN ('cancelled','refunded') AND b.created_at > $1
         ORDER BY b.id DESC LIMIT 15`, [since]),
    rows(`SELECT i.number, p.amount::float8 AS amount, count(*)::int AS n FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id
         WHERE i.status <> 'void' AND p.paid_at > $1
         GROUP BY i.number, p.amount, p.method, (p.paid_at AT TIME ZONE 'America/Toronto')::date HAVING count(*) > 1 LIMIT 15`, [since]),
    rows(`SELECT i.number, i.total::float8 AS total, sum(p.amount)::float8 AS paid FROM invoices i JOIN invoice_payments p ON p.invoice_id = i.id
         WHERE i.status <> 'void' GROUP BY i.id, i.number, i.total HAVING sum(p.amount) > i.total + 0.01 AND max(p.paid_at) > $1 LIMIT 15`, [since])
  ]);
  return [
    ...orders.map((r) => ({ ref: `o:${r.x}:${r.y}`, line: `${r.x} and ${r.y}: same phone, same total ${money(r.total)}, within two days. Possible duplicate order.` })),
    ...payments.map((r) => ({ ref: `p:${r.number}:${r.amount}`, line: `${r.number}: ${money(r.amount)} recorded ${r.n} times on one day. Possible double entry.` })),
    ...over.map((r) => ({ ref: `v:${r.number}:${r.paid}`, line: `${r.number}: ${money(r.paid)} recorded against a total of ${money(r.total)}. Possible double payment.` }))
  ];
}

async function flagDuplicates(now) {
  const fresh = [];
  for (const d of await likelyDuplicates({ now })) if (await claim('dup', d.ref)) fresh.push(d.line);
  if (fresh.length) await postToTeam({ kind: 'sales', handoff: true, title: 'Check: possible duplicate order or payment', lines: fresh.slice(0, 10) });
  return fresh.length;
}

export async function cronTick({ now = new Date() } = {}) {
  const out = {};
  if (!hasDb()) return out;
  const jobs = { pull_lists: pullLists, repeat_buyers: repeatBuyers, arrivals: watchArrivals, paid_texts: paidTexts, balance_reminders: balanceReminders, duplicates: flagDuplicates };
  for (const [name, fn] of Object.entries(jobs)) {
    try { out[name] = await fn(now); } catch (e) { console.error(`rx-sales cron ${name}`, e.message); out[name] = 'failed'; }
  }
  return out;
}

export async function reportSections({ now = new Date(), days = 1 } = {}) {
  const out = [];
  const dups = await likelyDuplicates({ now, days: Math.max(days, 1) });
  if (dups.length) out.push({ title: 'Possible duplicate orders or payments (check)', lines: dups.map((d) => d.line) });
  const due = await rows(
    `SELECT t.title, c.name, c.phone FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE t.created_by = $1 AND t.done_at IS NULL AND t.title LIKE 'Promised:%' AND t.due_on <= $2::date ORDER BY t.due_on LIMIT 20`, [BY, torontoDay(now)]);
  if (due.length) out.push({ title: 'Dates promised on the phone, due now', lines: due.map((d) => `${d.name || 'Caller'} ${fmt(d.phone)}: ${d.title.replace(/^Promised: /, '')}`) });
  const wanted = await rows(`SELECT detail AS model, count(*)::int AS n FROM receptionist_events w WHERE kind='sales_watch' AND at > $1::timestamptz - interval '60 days'
      AND NOT EXISTS (SELECT 1 FROM receptionist_events h WHERE h.kind='watch_hit' AND h.ref = w.id::text)
      GROUP BY detail ORDER BY n DESC, detail LIMIT 15`, [now.toISOString()]);
  if (wanted.length) out.push({ title: 'Models callers are waiting for', lines: wanted.map((w) => `${w.model}${w.n > 1 ? ` (${w.n} callers)` : ''}`) });
  return out;
}
