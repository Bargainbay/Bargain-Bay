// Stock and selling gaps: units sold without a sticker, rows with blanks, ageing
// stock, intake with no spot or photo, sold units still on a shelf, leads for
// whoever is in, quote and pace reminders, and the small selling helpers.
//
// TWO tools. `stockroom_look` only reads. `stockroom_do` writes, after a yes.
//
// Rules that must hold:
//   · Nothing here messages a customer or changes a price or stock. Scheduled
//     jobs write to staff or the owner only.
//   · No cost or profit is ever returned. A price suggestion uses cost only as a
//     floor, and is only given to the owner.
//   · Multani Homes is owner-only: it never goes on anything staff receive.
//   · A source that cannot be read is said so, never counted as zero.
//
// Do NOT import manager-tools.js / manager-auto* from here: they merge these in.
import { query, hasDb } from './db';
import { ensureJobSchema } from './jobs';
import {
  torontoToday, money, round2, phoneKey, SERVICE_EMAIL, QUOTE_LOST_REASONS, isHaulAwayLine
} from './constants';
import { LOST_REASONS } from './lead-rules';
import { ageDays } from './manager-policy';

const REPORTS = ['unlinked_sales', 'blanks', 'price_drops', 'intake_gaps', 'waiting_parts', 'sold_on_shelf',
  'cheaper_options', 'match_pair', 'quotes_due', 'missed_extras', 'answer_sheet', 'noon_pace'];
const ACTIONS = ['ask_sticker', 'hand_clocked_in', 'record_lost'];
const DROPS = [[90, 0.20], [60, 0.10], [30, 0.05]];
const OPEN_STAGES = `('new','contacted','conversation','meeting','proposal')`;
const BY = 'manager@bargainbay.ca';
const REASON_KEYS = [...new Set([...Object.keys(QUOTE_LOST_REASONS), ...LOST_REASONS.map((r) => r[0])])];

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description = '') => ({ type: 'string', description });

export const TOOLS = [
  {
    name: 'stockroom_look',
    description: 'Read only. Use for: sales with no SKU, tracker rows with no cost, retail or condition, 30/60/90 day price drop suggestions, booked in with no shelf spot or photo, units waiting for parts, sold units still on a shelf, two cheaper options for a sold unit, the matching washer or dryer, quotes 1 and 4 days old, sales with no delivery, install or haul-away, the objection answer sheet, each rep against target.',
    input_schema: S({ report: { type: 'string', enum: REPORTS }, unit: str('cheaper_options, match_pair: SKU or model.') }, ['report'])
  },
  {
    name: 'stockroom_do',
    description: 'After a yes. Use to: text the delivery drivers for a sticker photo where a sale has no SKU, hand waiting leads to the reps clocked in now, or record why a quote or lead was lost.',
    input_schema: S({
      action: { type: 'string', enum: ACTIONS },
      ref: str('record_lost: quote number (Q-1001), or lead number or name.'),
      reason: { type: 'string', enum: REASON_KEYS }, note: str('record_lost on a quote: his words.')
    }, ['action'])
  }
];
export const NAMES = new Set(TOOLS.map((t) => t.name));
export const GATED = new Set(['stockroom_do']);

export const JOBS = {
  'h-stock_sticker_ask': { label: 'Ask the driver for a sticker photo when a sold unit has no SKU', audience: 'staff', defaultOn: false, hours: [9, 19], cap: 5 },
  'h-stock_blanks': { label: 'Morning: units with no cost, retail or condition', audience: 'owner', defaultOn: false, hours: [8, 11], cap: 1 },
  'h-stock_price_drops': { label: 'Monday: price drops to consider at 30, 60 and 90 days', audience: 'owner', defaultOn: false, hours: [9, 13], cap: 1, weekday: 'Mon' },
  'h-stock_intake_ask': { label: 'Booked in with no shelf spot or no photo', audience: 'office', defaultOn: false, hours: [11, 18], cap: 1 },
  'h-stock_sold_shelf': { label: 'Sold units still recorded on a shelf', audience: 'office', defaultOn: false, hours: [9, 12], cap: 1 },
  'h-stock_wish_arrived': { label: 'A watched model has arrived', audience: 'staff', defaultOn: false, hours: [9, 19], cap: 5 },
  'h-stock_new_leads': { label: 'New lead: tell the rep on shift, or you if nobody has it', audience: 'staff', defaultOn: false, hours: [8, 21], cap: 10 },
  'h-stock_quote_1_4': { label: 'Quotes one day and four days old', audience: 'office', defaultOn: false, hours: [10, 17], cap: 10 },
  'h-stock_extras': { label: 'Yesterday\'s sales with no delivery, install or haul-away', audience: 'office', defaultOn: false, hours: [9, 12], cap: 1 },
  'h-stock_noon_pace': { label: 'Noon: each rep their pace against target', audience: 'staff', defaultOn: false, hours: [12, 14], cap: 20 }
};

export const IDEAS = {
  21: { how: 'job', use: 'h-stock_sticker_ask', note: 'Texts the driver on the stop; also a report (unlinked_sales) and an action (ask_sticker).' },
  22: { how: 'job', use: 'h-stock_blanks', note: 'Morning list to you of unsold tracker units with no cost, retail or condition.' },
  23: { how: 'job', use: 'h-stock_price_drops', note: 'Suggests 5, 10 and 20 percent at 30, 60 and 90 days, never under your minimums or cost plus 10 percent; changes nothing.' },
  24: { how: 'existing', use: 'service_serial_twice', note: 'The scheduled check for one serial on two unsold units already runs.' },
  25: { how: 'job', use: 'h-stock_intake_ask', note: 'Lists units booked in over the last three days with no spot recorded.' },
  26: { how: 'job', use: 'h-stock_intake_ask', note: 'The same notice flags the ones with no photo while they are still here.' },
  27: { how: 'report', use: 'waiting_parts', note: 'Lists units waiting for parts; RS Ops does not send part names yet, so I cannot pick out the ones needing only one.' },
  28: { how: 'existing', use: 'shop_check', note: 'Report count (job gf_count) already names one spot to count today.' },
  29: { how: 'job', use: 'h-stock_sold_shelf', note: 'Sold three days or more, still on a shelf, with no stop booked.' },
  30: { how: 'existing', use: 'buying_insight', note: 'Report days_to_sell; fill_look buy_or_stop says what to buy more or less of.' },
  31: { how: 'job', use: 'h-stock_new_leads', note: 'Runs every ten minutes; texts the rep who has it, tells you if nobody does, and hand_clocked_in assigns after your yes.' },
  32: { how: 'existing', use: 'selling_desk', note: 'Report fb_reply already drafts the answer to a pasted price question.' },
  33: { how: 'report', use: 'cheaper_options', note: 'Two units of the same kind priced below the sold one, with a draft line.' },
  34: { how: 'job', use: 'h-stock_quote_1_4', note: 'Reminds the office about open quotes at one day and at four days.' },
  35: { how: 'report', use: 'match_pair', note: 'Names the matching washer or dryer in stock, same brand, series and colour.' },
  36: { how: 'job', use: 'h-stock_extras', note: 'Flags staff invoices with a missing delivery, install or haul-away line; the website checkout already offers add-ons.' },
  37: { how: 'job', use: 'h-stock_wish_arrived', note: 'Tells whoever saved the wishlist entry when a match is received.' },
  38: { how: 'action', use: 'record_lost', note: 'One reason from the list, on a quote or a lead.' },
  39: { how: 'report', use: 'answer_sheet', note: 'Your saved answers by topic; add one with sales_help_act save_answer.' },
  40: { how: 'job', use: 'h-stock_noon_pace', note: 'Emails each rep with a target their own figure at noon.' }
};

// ── Small helpers ───────────────────────────────────────────────────────────
class Plain extends Error {}
const text = (v) => String(v ?? '').trim();
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fold = (v) => text(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const up = (v) => text(v).toUpperCase();
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nowOf = (ctx) => ctx.now || new Date();
const todayOf = (ctx) => torontoToday(nowOf(ctx));
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const first = (name) => text(name).split(/\s+/)[0] || 'there';
const staffSafe = (...v) => !/multani/i.test(v.join(' '));
const out = (headline, list = [], extra = {}, max = 12) => ({ say: headline, headline, rows: list.slice(0, max), more: Math.max(0, list.length - max), ...extra });
const ownerOnly = (ctx, what) => { if (ctx.caller !== 'Owner') throw new Plain(`Only the owner, on his own line, can ${what}.`); };
const item = (ref, to, subject, body) => ({ ref, channel: 'email', to, subject, label: subject, body, html: `<p>${esc(body).replace(/\n/g, '<br>')}</p>` });
const textItem = (ref, to, body) => ({ ref, channel: 'sms', to, subject: body.slice(0, 80), label: body.slice(0, 80), body });
const digest = (ref, to, subject, lines) => (lines.length ? [item(ref, to, subject, lines.slice(0, 40).join('\n') + (lines.length > 40 ? `\nAnd ${lines.length - 40} more.` : ''))] : []);

async function tracker(ctx) {
  let rows;
  try {
    if (ctx.readTracker) rows = await ctx.readTracker();
    else {
      const s = await import('./sheets');
      if (!s.sheetsConfigured()) throw new Error('it is not connected');
      rows = await s.readTrackerRows();
    }
  } catch (e) { throw new Plain(`I could not read the tracker (${e?.message || 'no reason given'}).`); }
  if (!rows?.length) throw new Plain('The tracker came back empty, so I cannot answer that.');
  return rows;
}
const GONE = /sold|salvage|scrap|return|dispos|part(ed)? ?out/i;
const unsold = (r) => !GONE.test(text(r.status)) && !text(r.dateSold);
const unitName = (r) => [r.make, r.model].map(text).filter(Boolean).join(' ') || text(r.description) || 'unnamed';

// ── 21. Sold with no SKU ────────────────────────────────────────────────────
async function unlinked() {
  const { unlinkedSaleLines } = await import('./stock-reconcile');
  const lines = (await unlinkedSaleLines({ days: 30, stock: [] })).filter((l) => !l.linkedSku);
  if (!lines.length) return [];
  const { rows } = await query(
    `SELECT DISTINCT ON (i.id) i.id AS invoice_id, j.job_number, j.job_date::text AS day, u.name, u.email, u.phone
       FROM invoices i JOIN jobs j ON j.order_id = i.order_id AND j.status <> 'cancelled' AND j.driver_id IS NOT NULL
       JOIN users u ON u.id = j.driver_id
      WHERE i.id = ANY($1::int[]) ORDER BY i.id, j.id DESC`, [lines.map((l) => l.invoiceId)]);
  const by = new Map(rows.map((r) => [r.invoice_id, r]));
  return lines.map((l) => ({ ...l, driver: by.get(l.invoiceId) || null }));
}
const unlinkedLine = (l) => `${l.number} ${text(l.description).slice(0, 60)}: ${l.driver ? `${l.driver.name || l.driver.email}, ${l.driver.job_number}${l.driver.day ? ` on ${l.driver.day}` : ''}` : 'no driver on it'}`;
const stickerText = (l) => `Hi ${first(l.driver.name)}, Bargain Bay manager here. ${l.driver.job_number} (${l.number}, ${text(l.description).slice(0, 60)}) has no SKU. Please send the office a photo of the sticker on the unit.`;

async function unlinkedReport() {
  const list = await unlinked();
  return out(list.length ? `${plural(list.length, 'sale')} in the last 30 days with no SKU, ${list.filter((l) => l.driver).length} with a driver to ask.` : 'Every sale in the last 30 days names its unit.',
    list.map(unlinkedLine));
}

// ── 22. Blanks ──────────────────────────────────────────────────────────────
async function blanks(ctx) {
  const found = [];
  for (const r of await tracker(ctx)) {
    if (!unsold(r)) continue;
    const miss = [];
    if (!text(r.totalCost) && !text(r.cost)) miss.push(/needs invoice/i.test(r.invoice || '') ? 'cost (waiting for its invoice)' : 'cost');
    if (!text(r.retail)) miss.push('retail');
    if (!text(r.condition)) miss.push('condition');
    if (miss.length) found.push({ sku: r.sku, miss, line: `${r.sku} ${unitName(r)}: no ${miss.join(', ')}` });
  }
  return found.sort((a, b) => b.miss.length - a.miss.length);
}
async function blanksReport(input, ctx) {
  ownerOnly(ctx, 'hear which units have no cost');
  const list = await blanks(ctx);
  const n = (w) => list.filter((x) => x.miss.some((m) => m.startsWith(w))).length;
  return out(list.length ? `${plural(list.length, 'unsold unit')} with a blank: ${n('cost')} no cost, ${n('retail')} no retail, ${n('condition')} no condition.` : 'Every unsold unit has a cost, retail and condition.',
    list.map((x) => x.line));
}

// ── Live stock at today's public price (cost never leaves this file) ────────
async function liveUnits(ctx) {
  if (ctx.liveUnits) return ctx.liveUnits();
  const { getAvailable } = await import('./inventory');
  const { unitPrices } = await import('./pricing');
  const { clearanceMap } = await import('./clearance');
  const { consignmentFloors } = await import('./consignment');
  const units = (await getAvailable()).filter((u) => !u.comingSoon && !u.marketplace && !u.vesta);
  const [cmap, floors] = await Promise.all([clearanceMap(), consignmentFloors(units.map((u) => u.id))]);
  return units.map((u) => {
    const floor = floors.get(u.id)?.floor || 0;
    return { ...u, listed: Number(u.price) || 0, floor, price: Number(unitPrices(u, { cl: cmap.get(u.id), floor }).clientPrice) || 0 };
  });
}

// ── 23. Ageing stock ────────────────────────────────────────────────────────
async function priceDrops(ctx) {
  const rows = await tracker(ctx);
  const age = new Map(rows.map((r) => [up(r.sku), ageDays(r.dateReceived, nowOf(ctx).getTime())]));
  const { minimumFor } = await import('./price-minimums');
  const found = [];
  let undated = 0;
  for (const u of await liveUnits(ctx)) {
    if (!(u.price > 0)) continue;
    const days = age.get(up(u.id));
    if (days == null) { undated += 1; continue; }
    const step = DROPS.find(([d]) => days >= d);
    if (!step) continue;
    const cost = Number(u.cost) || 0;
    const min = Math.max(minimumFor(u)?.public || 0, u.floor || 0, cost * 1.1);
    const to = Math.ceil(Math.max(min, (u.listed || u.price) * (1 - step[1])));
    if (to > u.price - 10) continue;
    found.push({ sku: u.id, step: step[0], days, from: u.price, to, line: `${u.id} ${unitName(u)}: ${days} days, ${money(u.price)} to ${money(to)}` });
  }
  return { found: found.sort((a, b) => b.days - a.days), undated };
}
async function priceDropReport(input, ctx) {
  ownerOnly(ctx, 'hear price suggestions');
  const { found, undated } = await priceDrops(ctx);
  const n = (s) => found.filter((x) => x.step === s).length;
  return out(found.length ? `${plural(found.length, 'unit')} could come down: ${n(90)} over 90 days, ${n(60)} over 60, ${n(30)} over 30. Nothing has changed.` : 'No unit is due a price drop that your minimums allow.',
    found.map((x) => x.line), { note: `Suggestions only.${undated ? ` ${plural(undated, 'unit')} with no received date are not judged.` : ''}` });
}

// ── 25, 26. Booked in: spot and photo ───────────────────────────────────────
async function intakeGaps(ctx) {
  const today = todayOf(ctx);
  const fresh = (await tracker(ctx)).filter((r) => {
    if (!unsold(r)) return false;
    const a = ageDays(r.dateReceived, Date.parse(`${today}T23:59:59Z`));
    return a != null && a >= 0 && a <= 3;
  });
  if (!fresh.length) return [];
  const { canonicalSkus, currentLocations } = await import('./locations');
  const skus = await canonicalSkus(fresh.map((r) => r.sku));
  const spots = await currentLocations(skus);
  const spotted = new Set([...spots].filter(([, v]) => v.code).map(([k]) => up(k)));
  const { rows: photos } = await query('SELECT DISTINCT upper(sku) AS sku FROM unit_photos WHERE upper(sku) = ANY($1)', [fresh.map((r) => up(r.sku))]);
  const shot = new Set(photos.map((p) => p.sku));
  try {
    const { withRsopsPhotos } = await import('./rsops');
    for (const u of await withRsopsPhotos(fresh.map((r) => ({ id: r.sku })))) if (u.rsopsPhotos?.length) shot.add(up(u.id));
  } catch { /* RS Ops pictures unread: the unit is listed as needing one */ }
  return fresh.map((r) => {
    const need = [!spotted.has(up(r.sku)) && 'a shelf spot', !shot.has(up(r.sku)) && 'a photo'].filter(Boolean);
    return need.length ? { sku: r.sku, need, line: `${r.sku} ${unitName(r)}: needs ${need.join(' and ')}` } : null;
  }).filter(Boolean);
}
async function intakeReport(input, ctx) {
  const list = await intakeGaps(ctx);
  return out(list.length ? `${plural(list.length, 'unit')} booked in over the last three days still need a spot or a photo.` : 'Everything booked in over the last three days has a spot and a photo, or nothing was booked in.',
    list.map((x) => x.line));
}

// ── 27. Waiting for parts ───────────────────────────────────────────────────
async function waitingParts(input, ctx) {
  const f = ctx.floor ? await ctx.floor() : await (await import('./exec-data')).fetchFloor(ctx.fetcher || fetch, 2);
  if (!f.ok) throw new Plain(`I could not read the workshop in RS Ops (${f.error || 'no reason'}).`);
  const waiting = f.units.filter((u) => u.status === 'parts' && u.own !== false);
  const named = waiting.filter((u) => Array.isArray(u.partsNeeded) && u.partsNeeded.length);
  const one = named.filter((u) => u.partsNeeded.length === 1);
  const days = (u) => (Number.isFinite(Date.parse(u.since || '')) ? Math.floor((nowOf(ctx).getTime() - Date.parse(u.since)) / 86400_000) : null);
  const shown = (named.length ? one : waiting).sort((a, b) => (days(b) ?? 0) - (days(a) ?? 0));
  return out(!waiting.length ? 'No unit of ours is waiting for parts.'
    : named.length ? `${plural(one.length, 'unit')} waiting on just one part, out of ${waiting.length} waiting for parts.`
      : `${plural(waiting.length, 'unit')} waiting for parts. I am not told which parts, so I cannot say which need only one.`,
  shown.map((u) => `${u.id} ${text(u.model)}${days(u) == null ? '' : `: ${days(u)} days`}${named.length ? `, ${u.partsNeeded[0]?.name || u.partsNeeded[0]}` : ''}`));
}

// ── 29. Sold, still on a shelf ──────────────────────────────────────────────
async function soldOnShelf(ctx) {
  const today = todayOf(ctx);
  const sold = new Map();
  const day = (v) => (ageDays(v, Date.parse(`${today}T23:59:59Z`)) ?? -1);
  for (const r of await tracker(ctx)) {
    if (/^sold/i.test(text(r.status)) && day(r.dateSold) >= 3) sold.set(up(r.sku), { sku: r.sku, name: unitName(r), days: day(r.dateSold) });
  }
  const { rows: web } = await query(
    `SELECT sku, concat_ws(' ', make, model) AS name, ($1::date - (sold_at AT TIME ZONE 'America/Toronto')::date)::int AS days
       FROM products WHERE sold_at IS NOT NULL AND sold_at > now() - interval '120 days'`, [today]);
  for (const r of web) if (r.days >= 3 && !sold.has(up(r.sku))) sold.set(up(r.sku), { sku: r.sku, name: r.name, days: r.days });
  if (!sold.size) return [];
  const { canonicalSkus, currentLocations } = await import('./locations');
  const spots = await currentLocations(await canonicalSkus([...sold.values()].map((x) => x.sku)));
  const { rows: booked } = await query(
    `SELECT DISTINCT upper(oi.sku) AS sku FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN jobs j ON j.order_id = o.id
      WHERE oi.sku IS NOT NULL AND o.status NOT IN ('cancelled','refunded') AND j.status NOT IN ('done','failed','cancelled')`);
  const waiting = new Set(booked.map((b) => b.sku));
  return [...spots].filter(([sku, v]) => v.code && sold.has(up(sku)) && !waiting.has(up(sku)))
    .map(([sku, v]) => ({ ...sold.get(up(sku)), spot: v.code }))
    .sort((a, b) => b.days - a.days)
    .map((x) => ({ ...x, line: `${x.sku} ${x.name}: at ${x.spot}, sold ${x.days} days ago, no stop booked` }));
}
async function shelfReport(input, ctx) {
  const list = await soldOnShelf(ctx);
  return out(list.length ? `${plural(list.length, 'sold unit')} still recorded on a shelf with no stop booked.` : 'No sold unit is left on a shelf without a stop.',
    list.map((x) => x.line), { note: 'A unit awaiting customer pickup can show here. Check the shelf before moving anything.' });
}

// ── 33, 35. Cheaper options and matching pairs ──────────────────────────────
async function findUnit(q, ctx) {
  const term = text(q);
  if (term.length < 3) throw new Plain('Which unit? Give me the SKU or model.');
  const { rows } = await query(
    `SELECT sku AS id, make, model, category, title, price::float AS price, active, sold_at FROM products
      WHERE upper(sku) = upper($1) OR upper(model) = upper($1) ORDER BY (upper(sku) = upper($1)) DESC, sold_at DESC NULLS LAST LIMIT 1`, [term]);
  if (rows.length) return rows[0];
  const r = (await tracker(ctx)).find((x) => up(x.sku) === up(term) || up(x.model) === up(term));
  if (!r) throw new Plain(`I find no unit for ${term}.`);
  return { id: r.sku, make: r.make, model: r.model, category: r.category, title: r.description, price: Number(text(r.price).replace(/[^0-9.]/g, '')) || 0 };
}

async function cheaperOptions(input, ctx) {
  const u = await findUnit(input.unit, ctx);
  const { kindOf } = await import('./build-bundle-rules');
  const kind = kindOf(u);
  if (!kind) throw new Plain(`I cannot tell what kind of appliance ${u.id} is.`);
  const price = Number(u.price) || 0;
  const same = (await liveUnits(ctx)).filter((x) => x.id !== u.id && x.price > 0 && kindOf(x) === kind);
  const picks = (price > 0 ? same.filter((x) => x.price < price).sort((a, b) => b.price - a.price) : same.sort((a, b) => a.price - b.price)).slice(0, 2);
  const lines = picks.map((x) => `${x.id} ${unitName(x)}: ${money(x.price)}, ${x.condition || 'tested'}`);
  return out(!picks.length ? `Nothing cheaper of that kind is in stock than ${unitName(u)}.`
    : `${plural(picks.length, 'option')}${price > 0 ? ` under ${money(price)}` : ''} instead of ${unitName(u)}.`, lines,
  picks.length ? { draft: `That one has gone, but I have ${picks.map((x) => `a ${unitName(x)} for ${money(x.price)}`).join(' or ')}, plus tax. Want me to hold one?` } : {});
}

async function matchPair(input, ctx) {
  const u = await findUnit(input.unit, ctx);
  const { kindOf } = await import('./build-bundle-rules');
  const kind = kindOf(u);
  if (kind !== 'washer' && kind !== 'dryer') throw new Plain(`${u.id} is not a washer or a dryer.`);
  const { findPairs } = await import('./laundry-sets');
  const other = kind === 'washer' ? 'dryer' : 'washer';
  const pool = (await liveUnits(ctx)).filter((x) => x.id !== u.id && kindOf(x) === other);
  const pair = findPairs([{ ...u, price: Number(u.price) || 0 }, ...pool])[0];
  const mate = pair?.[other];
  return out(mate ? `Matching ${other} for ${unitName(u)}: ${unitName(mate)} at ${money(mate.price)}.` : `No matching ${other} for ${unitName(u)} is in stock.`,
    mate ? [`${mate.id} ${unitName(mate)}: ${money(mate.price)}`] : [], { note: 'Matching means same brand, model series and colour letter.' });
}

// ── 34. Quotes at one and four days ─────────────────────────────────────────
async function quotesDue(ctx) {
  const today = todayOf(ctx);
  const { rows } = await query(
    `SELECT q.number, q.name, q.email, q.total::float AS total, ($1::date - (q.created_at AT TIME ZONE 'America/Toronto')::date)::int AS days
       FROM quotes q
      WHERE q.status = 'open' AND (q.expires_at IS NULL OR q.expires_at >= $1::date)
        AND (q.created_at AT TIME ZONE 'America/Toronto')::date BETWEEN $1::date - 6 AND $1::date - 1
        AND NOT EXISTS (SELECT 1 FROM orders o WHERE lower(o.email) = lower(q.email) AND o.created_at >= q.created_at AND o.status NOT IN ('cancelled','refunded','pending_payment'))
      ORDER BY q.total DESC NULLS LAST`, [today]);
  return rows.map((r) => {
    const stage = r.days >= 4 ? 4 : 1;
    return { ...r, stage, line: `${r.number} ${r.name || r.email}: ${money(r.total)}, ${r.days} days, the day ${stage} follow-up` };
  });
}
async function quotesReport(input, ctx) {
  const list = await quotesDue(ctx);
  return out(list.length ? `${plural(list.length, 'open quote')} to follow up: ${list.filter((q) => q.stage === 1).length} new, ${list.filter((q) => q.stage === 4).length} at four days or more.` : 'No open quote is one to six days old.',
    list.map((q) => q.line));
}

// ── 36. Sales with no delivery, install or haul-away ────────────────────────
async function missedExtras(ctx, days) {
  const today = todayOf(ctx);
  const { rows } = await query(
    `SELECT i.number, i.name, ii.kind, ii.description FROM invoices i JOIN invoice_items ii ON ii.invoice_id = i.id
      WHERE i.status IN ('open','partial','paid') AND COALESCE(i.channel,'manual') <> 'web'
        AND (i.created_at AT TIME ZONE 'America/Toronto')::date >= $1::date AND ii.refunded_at IS NULL ORDER BY i.id, ii.id`, [addDays(today, -days)]);
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.number)) by.set(r.number, { number: r.number, name: r.name, lines: [] });
    by.get(r.number).lines.push({ kind: r.kind || 'unit', d: text(r.description) });
  }
  const found = [];
  for (const inv of by.values()) {
    if (!inv.lines.some((l) => l.kind === 'unit')) continue;
    const has = (re) => inv.lines.some((l) => l.kind === 'service' && re.test(l.d));
    const miss = [!has(/deliver/i) && 'delivery', !has(/install/i) && 'install',
      !inv.lines.some((l) => isHaulAwayLine(l.kind, l.d)) && 'haul-away'].filter(Boolean);
    if (miss.length) found.push({ number: inv.number, name: inv.name, miss, line: `${inv.number} ${inv.name || ''}: no ${miss.join(', ')}` });
  }
  return found.sort((a, b) => b.miss.length - a.miss.length);
}
async function extrasReport(input, ctx) {
  const list = await missedExtras(ctx, 7);
  return out(list.length ? `${plural(list.length, 'sale')} in the last week went without delivery, install or haul-away on the invoice.` : 'Every sale in the last week has all three, or there were none.',
    list.map((x) => x.line), { note: 'A pickup has no delivery line by design. This cannot tell whether it was offered and refused.' });
}

// ── 39. The answer sheet ────────────────────────────────────────────────────
async function answerSheet() {
  const { ensureSalesHelpSchema } = await import('./manager-more-customers');
  await ensureSalesHelpSchema();
  const { rows } = await query('SELECT topic, answer FROM manager_sales_answers ORDER BY topic');
  return out(rows.length ? `${plural(rows.length, 'saved answer')} on the sheet.` : 'The answer sheet is empty. Give me an answer for a topic and I will save it.',
    rows.map((r) => `${r.topic}: ${r.answer}`), {}, 15);
}

// ── 40. Pace against target ─────────────────────────────────────────────────
async function pace(ctx) {
  const run = ctx.scorecard || (await import('./analytics')).repScorecard;
  const q = (await run('month'))?.quota;
  if (!q?.ready) throw new Plain('I could not read the sales targets.');
  const left = q.daysInMonth - q.day + 1;
  return q.rows.filter((r) => Number(r.quota?.revenue) > 0).map((r) => {
    const target = Number(r.quota.revenue);
    const have = Number(r.actual?.revenue) || 0;
    const due = Math.round((target * (q.day - 1)) / q.daysInMonth);
    const gap = round2(have - due);
    const need = Math.max(0, Math.round((target - have) / Math.max(1, left)));
    return {
      key: r.key, name: r.name, month: q.monthStart,
      line: `${r.name}: ${money(have)} of ${money(target)} this month, ${money(Math.abs(gap))} ${gap >= 0 ? 'ahead of' : 'behind'} pace${need ? `, needs ${money(need)} a day from today` : ', target reached'}`
    };
  });
}
async function paceReport(input, ctx) {
  const list = await pace(ctx);
  return out(list.length ? `${plural(list.length, 'rep')} with a revenue target this month.` : 'No rep has a revenue target this month.', list.map((x) => x.line));
}

const READ = {
  unlinked_sales: unlinkedReport, blanks: blanksReport, price_drops: priceDropReport, intake_gaps: intakeReport,
  waiting_parts: waitingParts, sold_on_shelf: shelfReport, cheaper_options: cheaperOptions, match_pair: matchPair,
  quotes_due: quotesReport, missed_extras: extrasReport, answer_sheet: answerSheet, noon_pace: paceReport
};

// ── Leads and reps ──────────────────────────────────────────────────────────
async function repEmails() {
  const env = String(process.env.SALES_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  const { rows } = await query(
    `SELECT lower(email) AS email FROM staff_access WHERE revoked_at IS NULL AND role IN ('sales','sales_rep')
     UNION SELECT lower(owner_email) FROM leads WHERE owner_email IS NOT NULL`);
  return new Set([...env, ...rows.map((r) => r.email)]);
}
async function repsOnShift() {
  const reps = await repEmails();
  const { rows } = await query(
    `SELECT DISTINCT lower(e.email) AS email, e.name, e.phone FROM staff_shifts s JOIN employees e ON e.id = s.employee_id
      WHERE s.ended_at IS NULL AND s.started_at > now() - interval '16 hours' ORDER BY 1`);
  return rows.filter((r) => reps.has(r.email));
}
async function newLeads(hours) {
  const { rows } = await query(
    `SELECT id, company, contact_name, COALESCE(contact_name, company, phone, email, 'a lead') AS who, lower(owner_email) AS owner,
            (assigned_at > now() - interval '2 hours') AS just_assigned
       FROM leads WHERE stage IN ${OPEN_STAGES} AND first_touch_at IS NULL
        AND (created_at > now() - ($1 || ' hours')::interval OR assigned_at > now() - interval '2 hours')
      ORDER BY created_at LIMIT 50`, [String(hours)]);
  return rows.filter((r) => staffSafe(r.company, r.contact_name, r.who));
}

// ── Actions ─────────────────────────────────────────────────────────────────
async function planAskSticker(input, ctx) {
  const by = new Map();
  for (const l of await unlinked()) {
    if (!l.driver || !phoneKey(l.driver.phone) || !staffSafe(l.description)) continue;
    if (!by.has(l.driver.email)) by.set(l.driver.email, l);
  }
  const list = [...by.values()];
  if (!list.length) throw new Plain('No sale without a SKU has a driver with a phone number to ask.');
  return {
    verb: `text ${list.map((l) => `${l.driver.name || l.driver.email} (${l.driver.job_number})`).join(', ')} for a sticker photo`,
    run: async () => {
      const send = ctx.sendText || (await import('./staff-texts')).sendStaffText;
      const sent = [];
      for (const l of list) {
        const to = { name: l.driver.name, email: l.driver.email, phoneKey: phoneKey(l.driver.phone) };
        const r = await send({ to, body: stickerText(l), kind: 'sticker' }).catch(() => ({ ok: false }));
        if (r?.ok) sent.push(l.driver.name || l.driver.email);
      }
      if (!sent.length) throw new Plain('None of the texts went.');
      return { line: `Texted ${sent.join(', ')} for a sticker photo${sent.length < list.length ? `; ${list.length - sent.length} did not go` : ''}`, detail: {} };
    }
  };
}

async function planHandClockedIn() {
  const reps = await repsOnShift();
  if (!reps.length) throw new Plain('No sales rep is clocked in right now.');
  const waiting = (await newLeads(168)).filter((l) => !l.owner);
  if (!waiting.length) throw new Plain('No new lead is waiting for somebody.');
  const moves = waiting.slice(0, 30).map((lead, i) => ({ lead, to: reps[i % reps.length] }));
  const tally = reps.map((r) => `${moves.filter((m) => m.to === r).length} to ${r.name || r.email}`).join(', ');
  return {
    verb: `hand out ${plural(moves.length, 'new lead')} to who is clocked in: ${tally}`,
    run: async () => {
      const { assignLead } = await import('./leads');
      for (const m of moves) await assignLead(m.lead.id, m.to.email, BY);
      return { line: `${plural(moves.length, 'lead')} handed out: ${tally}`, detail: { leads: moves.map((m) => m.lead.id) } };
    }
  };
}

async function planRecordLost(input) {
  const ref = text(input.ref);
  const reason = text(input.reason);
  if (!ref) throw new Plain('Which quote or lead?');
  const q = ref.match(/^q[\s-]?(\d+)$/i);
  if (q) {
    const { rows } = await query(`SELECT id, number, status FROM quotes WHERE upper(number) = $1`, [`Q-${q[1]}`]);
    if (!rows.length) throw new Plain(`I find no quote ${ref}.`);
    if (rows[0].status === 'converted') throw new Plain(`${rows[0].number} became a sale.`);
    if (!Object.hasOwn(QUOTE_LOST_REASONS, reason)) throw new Plain(`Why? ${Object.values(QUOTE_LOST_REASONS).join(', ')}.`);
    return {
      verb: `record ${rows[0].number} as lost: ${QUOTE_LOST_REASONS[reason]}`,
      run: async () => {
        const { setQuoteLostReason } = await import('./quotes');
        await setQuoteLostReason(rows[0].id, { reason, note: text(input.note).slice(0, 300) || null, by: BY });
        return { line: `${rows[0].number} recorded as lost: ${QUOTE_LOST_REASONS[reason]}`, detail: { quote: rows[0].number, reason } };
      }
    };
  }
  const num = ref.match(/^(?:lead\s*#?\s*)?(\d+)$/i);
  const { rows } = await query(
    `SELECT id, COALESCE(contact_name, company, email, phone) AS who FROM leads
      WHERE stage IN ${OPEN_STAGES} AND ${num ? 'id = $1' : `lower(concat_ws(' ', contact_name, company)) LIKE '%' || lower($1) || '%'`} LIMIT 6`,
    [num ? Number(num[1]) : ref]);
  if (rows.length !== 1) throw new Plain(rows.length ? `Which one: ${rows.map((r) => `lead ${r.id} ${r.who}`).join('; ')}?` : `I find no open lead for ${ref}.`);
  const label = LOST_REASONS.find((r) => r[0] === reason)?.[1];
  if (!label) throw new Plain(`Why? ${LOST_REASONS.map((r) => r[1]).join(', ')}.`);
  return {
    verb: `mark the lead ${rows[0].who} lost: ${label}`,
    run: async () => {
      const { setLeadStage } = await import('./leads');
      await setLeadStage(rows[0].id, 'lost', { lostReason: reason }, { email: BY, admin: true });
      return { line: `${rows[0].who} marked lost: ${label}`, detail: { lead: rows[0].id, reason } };
    }
  };
}

const PLAN = { ask_sticker: planAskSticker, hand_clocked_in: planHandClockedIn, record_lost: planRecordLost };

// ── Scheduled ───────────────────────────────────────────────────────────────
async function stickerJob() {
  await ensureJobSchema();
  return (await unlinked()).filter((l) => l.driver && phoneKey(l.driver.phone) && staffSafe(l.description))
    .map((l) => textItem(`line:${l.number}:${l.itemId}`, phoneKey(l.driver.phone), stickerText(l)));
}

async function blanksJob(deps = {}) {
  const list = await blanks(deps);
  return digest(todayOf(deps), SERVICE_EMAIL, `${plural(list.length, 'unit')} with no cost, retail or condition`, list.map((x) => x.line));
}

async function dropsJob(deps = {}) {
  const { found } = await priceDrops(deps);
  return digest(todayOf(deps), SERVICE_EMAIL, `${plural(found.length, 'price drop')} to consider`,
    found.length ? [...found.map((x) => x.line), 'Nothing has changed. Each price needs your yes.'] : []);
}

async function intakeJob(deps = {}) {
  await ensureJobSchema();
  const list = await intakeGaps(deps);
  return digest(todayOf(deps), SERVICE_EMAIL, `${plural(list.length, 'new unit')} needing a shelf spot or photo`, list.map((x) => x.line));
}

async function shelfJob(deps = {}) {
  await ensureJobSchema();
  const list = await soldOnShelf(deps);
  return digest(todayOf(deps), SERVICE_EMAIL, `${plural(list.length, 'sold unit')} still on a shelf`, list.map((x) => x.line));
}

async function wishJob(deps = {}) {
  const { runToolBUY } = await import('./manager-brain-buying');
  const r = await runToolBUY('buying_insight', { report: 'wishlist' }, deps);
  if (r?.error) throw new Plain(r.error);
  const hits = (r.rows || []).filter((w) => w.matches?.some((m) => m.arrivedSinceAsked) && staffSafe(w.who, w.wants));
  if (!hits.length) return [];
  const { rows } = await query('SELECT id, created_by FROM manager_wishlist WHERE id = ANY($1::int[])', [hits.map((w) => w.id)]);
  const saved = new Map(rows.map((x) => [x.id, x.created_by]));
  const items = [];
  for (const w of hits) {
    const by = text(saved.get(w.id));
    const { rows: emp } = await query('SELECT lower(email) AS email FROM employees WHERE active = true AND (lower(email) = lower($1) OR lower(name) = lower($1))', [by]);
    const fresh = w.matches.filter((m) => m.arrivedSinceAsked);
    items.push(item(`wish:${w.id}:${fresh.map((m) => m.sku).sort().join(',')}`, emp.length === 1 ? emp[0].email : SERVICE_EMAIL,
      `Arrived for ${w.who}: ${w.wants}`,
      `${w.who} was waiting for ${w.wants}${w.contact ? ` (${w.contact})` : ''}. Now in: ${fresh.map((m) => `${m.sku} ${m.what}`).join('; ')}. Please get in touch.`));
  }
  return items;
}

async function leadsJob() {
  const leads = await newLeads(24);
  if (!leads.length) return [];
  const on = await repsOnShift();
  const items = [];
  for (const l of leads) {
    if (!l.owner) {
      items.push(item(`unowned:${l.id}`, SERVICE_EMAIL, `New lead with nobody: ${l.who}`,
        `${l.who} has no rep yet. ${on.length ? `Clocked in now: ${on.map((r) => r.name || r.email).join(', ')}. Tell the Manager to hand it out.` : 'No rep is clocked in.'}`));
      continue;
    }
    const rep = l.just_assigned && on.find((r) => r.email === l.owner);
    if (!rep) continue;
    const body = `Hi ${first(rep.name)}, a new lead is yours: ${l.who}. Please make first contact now. It is in the Sales Hub.`;
    const key = phoneKey(rep.phone);
    items.push(key ? textItem(`new:${l.id}:${rep.email}`, key, body) : item(`new:${l.id}:${rep.email}`, rep.email, `New lead: ${l.who}`, body));
  }
  return items;
}

async function quoteJob(deps = {}) {
  return (await quotesDue(deps)).filter((q) => staffSafe(q.name, q.email))
    .map((q) => item(`q:${q.number}:${q.stage}`, SERVICE_EMAIL, `Follow up ${q.number}`, `${q.line}. Ring or write today; nothing has been sent to them.`));
}

async function extrasJob(deps = {}) {
  const list = (await missedExtras(deps, 1)).filter((x) => staffSafe(x.name));
  return digest(todayOf(deps), SERVICE_EMAIL, `${plural(list.length, 'sale')} without delivery, install or haul-away`, list.map((x) => x.line));
}

async function paceJob(deps = {}) {
  const list = await pace(deps);
  if (!list.length) return [];
  const reps = await repEmails();
  const { rows: people } = await query(
    `SELECT name, lower(email) AS email FROM users WHERE COALESCE(is_driver, false) = false
     UNION SELECT name, lower(email) FROM employees WHERE active = true`);
  const items = [];
  for (const r of list) {
    const mine = people.filter((p) => reps.has(p.email) && p.name);
    let hit = [...new Set(mine.filter((p) => fold(p.name) === fold(r.name)).map((p) => p.email))];
    if (!hit.length) hit = [...new Set(mine.filter((p) => fold(first(p.name)) === fold(r.name)).map((p) => p.email))];
    // No certain match means no email: somebody else's figures are worse than none.
    if (hit.length === 1) items.push(item(`${todayOf(deps)}:${r.key}`, hit[0], 'Your pace this month', r.line));
  }
  return items;
}

// A job that cannot read the tracker sends nothing and says so in the log: the
// inventory sync's own alarm is what reports a tracker that stays unreadable.
const quiet = (job) => async (args) => {
  try { return await job(args); }
  catch (e) { if (!(e instanceof Plain)) throw e; console.error('stockroom job skipped', e.message); return []; }
};

export const PLANS = {
  'h-stock_sticker_ask': quiet(stickerJob), 'h-stock_blanks': quiet(blanksJob), 'h-stock_price_drops': quiet(dropsJob),
  'h-stock_intake_ask': quiet(intakeJob), 'h-stock_sold_shelf': quiet(shelfJob), 'h-stock_wish_arrived': quiet(wishJob),
  'h-stock_new_leads': quiet(leadsJob), 'h-stock_quote_1_4': quiet(quoteJob), 'h-stock_extras': quiet(extrasJob), 'h-stock_noon_pace': quiet(paceJob)
};

// ── Doors ───────────────────────────────────────────────────────────────────
const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('stockroom failed', e?.message || e);
  return { error: `I could not do that (${e?.message || 'unknown error'}).` };
};
const ready = async () => { await ensureJobSchema(); };

async function planAction(input, ctx) {
  const plan = Object.hasOwn(PLAN, input.action) ? PLAN[input.action] : null;
  if (!plan) throw new Plain(`Which one? ${ACTIONS.join(', ')}.`);
  if (!hasDb()) throw new Plain('I cannot reach the records right now.');
  ownerOnly(ctx, 'do that');
  await ready();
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
    if (name === 'stockroom_look') {
      const report = Object.hasOwn(READ, input.report) ? READ[input.report] : null;
      if (!report) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      if (!hasDb()) return { error: 'I cannot reach the records right now.' };
      await ready();
      return { report: input.report, ...(await report(input, ctx)) };
    }
    if (GATED.has(name)) {
      const plan = await planAction(input, ctx);
      if (ctx.dry) return { ok: true, said: `I would ${plan.verb}` };
      const r = await plan.run();
      await said(ctx.callId, ctx.dept, name, r.line, r.detail);
      return { ok: true, said: r.line };
    }
    return { error: 'Unknown tool.' };
  } catch (e) { return failed(e); }
}
