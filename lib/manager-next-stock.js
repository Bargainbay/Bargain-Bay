// The Manager and the stock on the floor: buy or pass on a supplier's list, read a
// sticker photo, draft listing text, check Health Canada recalls, say where a unit
// should go, plan the weekly count, and pick what to refurbish first.
//
// TWO tools, so the phone prompt stays small. `stock_insight` only reads.
// `stock_record` writes down the answer to a recall check and nothing else.
// Nothing here writes to the tracker, publishes a listing or messages a customer.
//
// Prices and bid ceilings come from manager-brain-buying; this does not work them
// out a second time. A source that cannot be read is said out loud. In particular
// a recall list that could not be fetched is "could not check", never "no recall".
//
// Do NOT import manager-auto* from here: they merge JOBS_ST and PLANS_ST in.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { readTrackerRows, sheetsConfigured } from './sheets';
import { runToolBUY } from './manager-brain-buying';
import { SALE } from './analytics';
import { SERVICE_EMAIL, torontoToday } from './constants';
import { SITE_URL } from './site';
import { normalizeMake, makeIn } from './make';
import { normalizeCategory } from './category';
import { isSellableStatus } from './csv';
import { modelsMatch, modelTokens, isSoldStatus, isReturnedStatus, searchStockUnits } from './stock-match';
import { sniffDelimiter, cell } from './stop-import';
import { CONDITION_COPY, withWarranty, listedWarrantyMonths, warrantyPhrase } from './specs';
import { specFor, sizeLine, productName } from './model-specs';
import { listLocations, canonicalSkus, currentLocations, describeUnits } from './locations';

const REPORTS = ['lot_list', 'sticker', 'listing', 'recalls', 'put_away', 'count_plan', 'refurb_first'];
const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description = '') => ({ type: 'string', description });
const numb = (description = '') => ({ type: 'number', description });

export const TOOLS_ST = [
  {
    name: 'stock_insight',
    description: 'Read only: buy or pass on a supplier lot list, sticker photo, draft listing text, recall check, where to put units, what to count this week, what to refurbish first.',
    input_schema: S({
      report: { type: 'string', enum: REPORTS },
      unit: str('SKU, model or words for one unit.'),
      make: str(), model: str(), category: str(),
      text: str('lot_list: the pasted list.'),
      email: str('lot_list: words to find the supplier\'s email with the list attached.'),
      total_price: numb('lot_list: one price for the whole lot.'),
      margin_pct: numb('lot_list: margin he wants.'),
      spots: numb('count_plan: how many spots.')
    }, ['report'])
  },
  {
    name: 'stock_record',
    description: 'Write down that a unit was checked against a recall notice: not affected, or affected. Does not change the tracker or the website. Runs after his yes.',
    input_schema: S({
      action: { type: 'string', enum: ['recall_cleared', 'recall_affected'] },
      unit: str('SKU.'), notice: str('Notice number or words from its title.'), note: str()
    }, ['action', 'unit'])
  }
];
export const NAMES_ST = new Set(TOOLS_ST.map((t) => t.name));
export const GATED_ST = new Set(['stock_record']);

export const JOBS_ST = {
  recall_check: { label: 'Weekly: stock that matches a Health Canada appliance recall', audience: 'office', defaultOn: true, hours: [9, 13], cap: 1, weekday: 'Mon' }
};

// ── Small helpers ───────────────────────────────────────────────────────────
class Plain extends Error {}
const text = (v) => String(v ?? '').trim();
const up = (v) => text(v).toUpperCase();
const fold = (v) => text(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const $ = (n) => `${n < 0 ? '-' : ''}$${Math.abs(Math.round(Number(n) || 0)).toLocaleString('en-CA')}`;
const amount = (v) => {
  const s = text(v);
  if (!/\d/.test(s)) return null;
  const n = Number(s.replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};
const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
const labelOf = (u) => [u.make, u.model, u.category].filter(Boolean).join(' ') || u.sku;

async function trackerRows(ctx) {
  try {
    if (ctx.readTracker) return await ctx.readTracker();
    if (!sheetsConfigured()) throw new Error('it is not connected');
    return await readTrackerRows();
  } catch (e) {
    throw new Plain(`I could not read the tracker (${e?.message || 'no reason given'}), so I cannot answer that right now.`);
  }
}

function shape(r) {
  const status = text(r.status);
  const scrap = /salvage|scrap|parts only/i.test(status);
  const state = isReturnedStatus(status) ? 'returned' : scrap ? 'scrap' : isSoldStatus(status) ? 'sold' : 'unsold';
  const make = normalizeMake(text(r.make)) || '';
  const model = text(r.model);
  return {
    sku: text(r.sku), key: up(r.sku), make, model,
    category: normalizeCategory(text(r.category), { title: text(r.description), model }) || '',
    description: text(r.description), status, state, condition: text(r.condition),
    retail: amount(r.retail), price: amount(r.price), partsCost: amount(r.partsCost), notes: text(r.notes)
  };
}

async function stock(ctx) {
  const rows = await trackerRows(ctx);
  if (!rows.length) throw new Plain('The tracker came back empty, so I cannot answer that right now.');
  return rows.map(shape);
}

function pickUnits(units, said, { limit = 6 } = {}) {
  const exact = units.filter((u) => u.key === up(said));
  if (exact.length) return exact;
  const found = searchStockUnits(units.map((u) => ({
    id: u.sku, description: u.description, model: u.model, u,
    search: `${u.make} ${u.model} ${u.category} ${u.description} ${u.sku}`.toLowerCase()
  })), said, { limit });
  return found.ignored.length ? [] : found.units.map((x) => x.u);
}

function oneUnit(units, said) {
  if (!text(said)) throw new Plain('Which unit? Give me a SKU or the model.');
  let hits = pickUnits(units, said);
  const here = hits.filter((u) => u.state === 'unsold');
  if (here.length) hits = here;
  if (!hits.length) throw new Plain(`I cannot find ${text(said)} on the tracker.`);
  if (hits.length > 1) throw new Plain(`More than one unit matches: ${hits.map((u) => `${u.sku} (${labelOf(u)})`).join('; ')}. Which SKU?`);
  return hits[0];
}

// ── 17. A supplier's lot list ───────────────────────────────────────────────
const COLS = [
  ['retail', /^(retail|msrp|list( price)?|retail price|reg(ular)?( price)?)$/],
  ['price', /^(price|cost|ask|asking|asking price|unit price|unit cost|your price|our price|sale price|offer)( ?\(?each\)?)?$/],
  ['qty', /^(qty|quantity|units|count|pcs)$/],
  ['model', /^(model( ?(no|num|number|#))?|sku|item model)$/],
  ['make', /^(make|brand|manufacturer|mfr)$/],
  ['category', /^(category|type|appliance|product type)$/],
  ['description', /^(description|item|product|name|title)$/]
];

function splitCells(line, delim) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch !== '"') cur += ch;
      else if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
    } else if (ch === '"' && !cur.trim()) { quoted = true; cur = ''; }
    else if (ch === delim) { out.push(cell(cur)); cur = ''; }
    else cur += ch;
  }
  out.push(cell(cur));
  return out;
}

const typeIn = (s) => normalizeCategory('', { title: s }) || '';

function freeLine(line) {
  let rest = line.replace(/^\s*(?:[-*•]|\d{1,3}[.)])\s+/, '');
  let qty = 1;
  const q = rest.match(/\bqty\s*[:=]?\s*(\d{1,3})\b|\(\s*x?\s*(\d{1,2})\s*x?\s*\)|(?:^|\s)(\d{1,2})\s*[x×](?=\s)|(?:^|\s)[x×]\s*(\d{1,2})\b/i);
  if (q) { qty = Number(q[1] || q[2] || q[3] || q[4]) || 1; rest = rest.replace(q[0], ' '); }
  let retail = null;
  const r = rest.match(/\b(?:retail|msrp|list|reg)\b\s*[:=]?\s*\$?\s*([\d,]+(?:\.\d{1,2})?)/i);
  if (r) { retail = amount(r[1]); rest = rest.replace(r[0], ' '); }
  const asks = [...rest.matchAll(/(?:\$|@|\b(?:ask(?:ing)?|price|cost)\b\s*[:=]?)\s*\$?\s*([\d,]+(?:\.\d{1,2})?)/gi)].map((m) => amount(m[1])).filter(Boolean);
  const models = modelTokens(rest);
  return {
    model: models[0] || '', make: makeIn(rest), category: typeIn(rest), qty, retail,
    // Two unlabelled amounts: which is the asking price is a guess, so neither is used.
    price: asks.length === 1 ? asks[0] : null, unclear: asks.length > 1
  };
}

export function parseLotList(raw) {
  const lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim());
  if (!lines.length) return [];
  const delim = sniffDelimiter(lines[0]);
  const head = splitCells(lines[0], delim).map((h) => h.toLowerCase().replace(/[^a-z0-9#() ]+/g, ' ').replace(/\s+/g, ' ').trim());
  const map = {};
  head.forEach((h, i) => { const f = COLS.find(([key, re]) => map[key] == null && re.test(h)); if (f) map[f[0]] = i; });
  const table = head.length > 1 && Object.keys(map).length >= 2 && (map.model != null || map.description != null);
  const items = !table ? lines.map(freeLine) : lines.slice(1).map((l) => {
    const c = splitCells(l, delim);
    const at = (f) => (map[f] == null ? '' : text(c[map[f]]));
    const desc = at('description');
    return {
      model: at('model') || modelTokens(desc)[0] || '',
      make: normalizeMake(at('make')) || makeIn(desc),
      category: at('category') || typeIn(desc),
      qty: Math.max(1, Math.round(amount(at('qty')) || 1)),
      retail: amount(at('retail')), price: amount(at('price'))
    };
  });
  return items.filter((i) => i.model || i.make || i.category);
}

async function emailedList(words, ctx) {
  const { listAttachmentEmails, getAttachment, gmailConfigured } = await import('./gmail');
  const list = ctx.listEmails || (async (query_) => {
    if (!gmailConfigured()) throw new Plain('No mailbox is connected, so paste the list to me instead.');
    return listAttachmentEmails(null, { query: query_, max: 5 });
  });
  const found = await list(`has:attachment newer_than:30d ${text(words).replace(/["{}()]/g, ' ')}`);
  const emails = (found?.emails || []).filter((e) => e.attachments?.length);
  if (!emails.length) throw new Plain('I found no email with a PDF or picture attached for that. I cannot open spreadsheet attachments: paste the rows to me.');
  if (emails.length > 1) throw new Plain(`More than one email matches: ${emails.map((e) => `${e.from}, "${e.subject}"`).join('; ')}. Which one?`);
  const mail = emails[0];
  const pdfs = mail.attachments.filter((a) => /pdf/i.test(a.mimeType));
  const att = (pdfs.length ? pdfs : mail.attachments)[0];
  const get = ctx.getAttachment || ((m, a) => getAttachment(found.mailbox, m, a));
  const { base64 } = await get(mail.id, att.attachmentId);
  const extract = ctx.extract || (await import('./purchase-intake')).extractPurchaseInvoice;
  const doc = await extract({ base64, mediaType: att.mimeType });
  const notes = ['Read from the attachment by AI: check the lines against the document.'];
  if (doc.truncated) notes.push('The document was too long and was cut off, so some lines are missing');
  if (mail.attachments.length > 1) notes.push(`Only ${att.filename} was read, of ${mail.attachments.length} attachments`);
  return {
    items: (doc.items || []).map((i) => ({ model: i.model, make: i.make, category: i.category === 'Other' ? '' : i.category, qty: i.qty || 1, retail: i.retail, price: amount(i.cost) }))
      .filter((i) => i.model || i.make || i.category),
    source: `${att.filename} from ${mail.from}`, notes
  };
}

// buying_insight shows eight rows at a time, so the list goes to it in eights.
async function ceilings(items, margin, rows, ctx) {
  const out = [];
  for (const part of chunks(items, 8)) {
    const r = await runToolBUY('buying_insight', {
      report: 'bid_ceiling', margin_pct: margin,
      items: part.map((i) => ({ model: i.model, make: i.make, category: i.category, qty: i.qty, retail: i.retail ?? undefined }))
    }, { ...ctx, readTracker: async () => rows });
    if (r.error) throw new Plain(r.error);
    out.push(...r.rows);
  }
  return out;
}

const MAX_LINES = 80;

async function lotList(input, ctx) {
  let items;
  let source = 'the pasted list';
  const notes = [];
  if (text(input.text)) items = parseLotList(input.text);
  else if (text(input.email)) {
    const got = await emailedList(input.email, ctx);
    items = got.items; source = got.source; notes.push(...got.notes);
  } else throw new Plain('Paste the list to me, or tell me which email it is attached to.');
  if (!items.length) throw new Plain('I could not find a model, brand or appliance type on any line.');
  if (items.length > MAX_LINES) { notes.push(`Only the first ${MAX_LINES} of ${items.length} lines were checked`); items = items.slice(0, MAX_LINES); }
  const rows = await trackerRows(ctx);
  const bids = await ceilings(items, input.margin_pct, rows, ctx);
  const lines = items.map((i, n) => {
    const b = bids[n] || {};
    const max = b.ceilingEach ?? null;
    const even = b.breakEvenEach ?? null;
    let verdict = 'cannot say';
    let why = b.why || 'no margin to work to';
    if (max != null && i.price != null) {
      verdict = i.price <= max ? 'buy' : 'pass';
      why = i.price <= max ? `asking ${$(i.price)}, ceiling ${$(max)}`
        : `asking ${$(i.price)} is over the ceiling of ${$(max)}${even != null ? `; break even ${$(even)}` : ''}`;
    } else if (max != null) {
      verdict = 'no price given';
      why = `pay no more than ${$(max)} each${i.unclear ? '; the line has more than one amount, so I used none' : ''}`;
    } else if (even != null) {
      if (i.price != null && i.price > even) { verdict = 'pass'; why = `asking ${$(i.price)} is over break even of ${$(even)}`; }
      else why = `break even is ${$(even)}; tell me the margin you want`;
    }
    return { line: n + 1, item: b.item || [i.make, i.model || i.category].filter(Boolean).join(' '), qty: i.qty, asking: i.price, ceilingEach: max, verdict, why, soldBefore: b.sales ?? 0 };
  });
  const count = (v) => lines.filter((l) => l.verdict === v).length;
  const buys = lines.filter((l) => l.verdict === 'buy');
  let headline = `${plural(lines.length, 'line')}: buy ${count('buy')}, pass ${count('pass')}, cannot say ${count('cannot say')}`
    + `${count('no price given') ? `, ${count('no price given')} with a ceiling but no asking price` : ''}.`;
  if (buys.length) headline += ` The buys come to ${$(buys.reduce((a, l) => a + l.asking * l.qty, 0))}.`;
  const total = amount(input.total_price);
  if (total) {
    const known = lines.filter((l) => l.ceilingEach != null);
    const worth = known.reduce((a, l) => a + l.ceilingEach * l.qty, 0);
    headline = known.length === lines.length
      ? `${total <= worth ? 'Buy' : 'Pass on'} the lot at ${$(total)}: the ceiling is ${$(worth)}.`
      : `${total <= worth ? `Buy at ${$(total)}: the ${known.length} lines I know cover it (${$(worth)}).` : `I cannot say on ${$(total)}: only ${known.length} of ${lines.length} lines have history, worth up to ${$(worth)}.`}`;
  }
  return { headline, rows: lines, source, missing: notes, basis: 'Ceilings are from our own past sales (same as bid_ceiling). Freight, delivery and overhead are not taken off, and condition is not seen.' };
}

// ── 18. A sticker photo ─────────────────────────────────────────────────────
// Uses the one reader that already sends a picture to Claude (purchase intake).
export async function identifyStickerPhoto({ base64, mediaType } = {}, ctx = {}) {
  if (!base64 || !/^image\//.test(mediaType || '')) return { error: 'I need a photo of the sticker.' };
  try {
    const extract = ctx.extract || (await import('./purchase-intake')).extractPurchaseInvoice;
    const doc = await extract({ base64, mediaType });
    const i = doc.items?.[0];
    if (!i || !(i.model || i.serial)) return { headline: 'I could not read a model number off that photo. Take it straight on and closer.', rows: [] };
    const found = { make: normalizeMake(text(i.make)), model: text(i.model), serial: text(i.serial), category: i.category === 'Other' ? '' : i.category };
    let matches = [];
    const missing = ['Check the model and serial against the sticker before using them'];
    try {
      const rows = await trackerRows(ctx);
      const serial = fold(found.serial);
      const bySerial = serial.length >= 5 ? rows.filter((r) => fold(r.serial) === serial) : [];
      const hits = bySerial.length ? bySerial : rows.filter((r) => found.model && r.model && modelsMatch(r.model, found.model));
      matches = hits.slice(0, 6).map((r) => ({ sku: text(r.sku), status: text(r.status), matchedOn: bySerial.length ? 'serial' : 'model' }));
    } catch (e) { missing.push(e.message); }
    return { headline: `It reads as ${[found.make, found.model, found.category].filter(Boolean).join(' ')}${found.serial ? `, serial ${found.serial}` : ''}.`, unit: found, rows: matches, missing };
  } catch (e) { return { error: `I could not read the photo (${e?.message || 'unknown error'}).` }; }
}

// ── 19. Listing text, draft only ────────────────────────────────────────────
const clean = (s) => String(s || '').replace(/\bone[\s-]+of[\s-]+a[\s-]+kind\b[,:]?\s*/gi, '').replace(/[ \t]{2,}/g, ' ').trim();

async function listing(input, ctx) {
  const u = oneUnit(await stock(ctx), input.unit || input.model);
  if (u.state !== 'unsold') throw new Plain(`${u.sku} is ${u.state === 'scrap' ? 'salvage' : u.state}, so it should not be listed.`);
  const [site, mark] = await Promise.all([
    query('SELECT title, price, condition FROM products WHERE upper(sku) = $1 AND active = true', [u.key]),
    query('SELECT price, warranty_months FROM clearance WHERE upper(sku) = $1 AND active = true', [u.key])
  ]);
  const live = site.rows[0];
  const condition = live?.condition || u.condition;
  const price = amount(mark.rows[0]?.price) ?? amount(live?.price) ?? u.price;
  const months = listedWarrantyMonths({ condition, warrantyMonths: mark.rows[0]?.warranty_months });
  const unit = { make: u.make, model: u.model, category: u.category, title: live?.title || u.description, condition };
  const spec = specFor(unit);
  const tested = isSellableStatus(u.status);
  const check = [];
  if (!tested) check.push(`It is "${u.status || 'no status'}" on the tracker, so the text does not say it works. Do not post it yet`);
  if (!CONDITION_COPY[condition]) check.push('No condition on the tracker');
  if (!price) check.push('No price');
  if (!spec) check.push('No confirmed size or features for this model: measure it');
  if (!live) check.push('It is not on the website now');

  const features = [].concat(spec?.features || []).filter(Boolean).slice(0, 5);
  const facts = [
    spec?.configuration && `Type: ${spec.configuration}`,
    sizeLine(spec) && `Size: ${sizeLine(spec)}`,
    spec?.capacity && `Capacity: ${spec.capacity}`,
    spec?.finish && `Finish: ${spec.finish}`,
    spec?.fuel && `Fuel: ${spec.fuel}`,
    u.model && `Model: ${u.model}`
  ].filter(Boolean);
  const body = [
    productName(unit),
    [...facts, ...features].map((f) => `- ${f}`).join('\n'),
    tested && CONDITION_COPY[condition] ? withWarranty(CONDITION_COPY[condition], months) : '',
    `${price ? `$${price.toLocaleString('en-CA')} plus HST. ` : ''}${tested ? `${warrantyPhrase(months).replace(/^./, (c) => c.toUpperCase())}. ` : ''}Pickup in Pickering or delivery across the GTA.`
  ].filter(Boolean).join('\n\n');
  return {
    headline: `Draft listing for ${u.sku}. Nothing has been published or saved.`,
    draft: { title: clean(`${productName(unit)}${CONDITION_COPY[condition] ? ` - ${condition}` : ''}`), text: clean(body) },
    published: false, missing: check, notesForYou: u.notes || null
  };
}

// ── 20. Health Canada recalls ───────────────────────────────────────────────
export const RECALL_FEED = 'https://recalls-rappels.canada.ca/sites/default/files/opendata-donneesouvertes/HCRSAMOpenData.json';
const RECALL_HOST = 'https://recalls-rappels.canada.ca/';
const MAX_PAGES = 30;
let feedCache = null;

async function recallNotices(ctx) {
  if (!ctx.fetcher && feedCache && Date.now() - feedCache.at < 6 * 3600_000) return feedCache.rows;
  const res = await (ctx.fetcher || fetch)(RECALL_FEED, { cache: 'no-store', signal: AbortSignal.timeout(40000) });
  if (!res.ok) throw new Error(`Health Canada answered ${res.status}`);
  const all = await res.json();
  if (!Array.isArray(all)) throw new Error('the recall list was not in the expected form');
  const rows = all.filter((r) => r && r.Organization === 'Consumer product safety' && r.Title);
  if (!rows.length) throw new Error('the recall list held no consumer products');
  if (!ctx.fetcher) feedCache = { at: Date.now(), rows };
  return rows;
}

const TYPES = [
  [/dishwasher/i, /dishwasher/i, null],
  [/refrigerator|fridge|freezer/i, /refrigerator|fridge|freezer/i, null],
  [/range hood|hood/i, /hood/i, null],
  [/microwave/i, /microwave/i, null],
  [/range|stove|oven|cooktop/i, /\branges?\b|stove|cooktop|\bovens?\b/i, /range hood|toaster|microwave/i],
  [/\bwasher|laundry/i, /\bwashers?\b|washing machine|laundry/i, /pressure washer|dishwasher/i],
  [/dryer|laundry/i, /\bdryers?\b|laundry/i, /hair|blow|sterili/i]
];

function typeMatches(category, notice) {
  const hay = `${notice.Title} ${notice.Product || ''}`;
  // "Range Hood" is a hood and "Dishwasher" is not a washer: the first type that names it wins.
  const early = TYPES.slice(0, 4).find(([c]) => c.test(category));
  const wanted = early ? [early] : TYPES.slice(4).filter(([c]) => c.test(category));
  if (!wanted.length) return /appliance/i.test(notice.Category || '');
  return wanted.some(([, yes, no]) => yes.test(hay) && !(no && no.test(hay)));
}

function brandNamed(make, notice) {
  const pattern = make.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s*(?:&|\band\b)\s*/i, '\\s*(?:&|and)\\s*');
  return new RegExp(`(?<![a-z0-9])${pattern}(?![a-z0-9])`, 'i').test(`${notice.Title} ${notice.Product || ''}`);
}

const plainText = (html) => String(html || '')
  .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&');
const names = (haystack, model) => modelTokens(haystack).some((t) => modelsMatch(t, model));

// Which notices could be about these units. The open list rarely carries model
// numbers, so the notice's own page is read for them.
export async function checkRecalls(units, ctx = {}) {
  let notices;
  try { notices = await recallNotices(ctx); }
  catch (e) { return { ok: false, error: e?.message || 'Health Canada could not be reached' }; }
  const pages = new Map();
  const page = async (url) => {
    if (!pages.has(url)) {
      if (pages.size >= MAX_PAGES || !String(url).startsWith(RECALL_HOST)) return null;
      pages.set(url, (async () => {
        try {
          const res = await (ctx.fetcher || fetch)(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
          return res.ok ? plainText(await res.text()) : null;
        } catch { return null; }
      })());
    }
    return pages.get(url);
  };
  const results = [];
  const unchecked = [];
  for (const u of units) {
    if (!u.make) { unchecked.push(u); continue; }
    const hits = [];
    const near = notices.filter((n) => brandNamed(u.make, n) && typeMatches(u.category, n))
      .sort((a, b) => String(b['Last updated']).localeCompare(String(a['Last updated'])));
    for (const n of near) {
      const short = `${n.Title} ${n.Product || ''} ${n['What you should do'] || ''}`;
      let level = 'possible';
      let why;
      if (u.model && names(short, u.model)) level = 'listed';
      else {
        const body = u.model ? await page(n.URL) : null;
        if (body && names(body, u.model)) level = 'listed';
        else why = !u.model ? 'we have no model number for it' : body == null ? 'I could not open the notice to look for the model'
          : 'same brand and type; I did not find this model on the notice';
      }
      if (level === 'listed') why = 'this model number is on the notice';
      hits.push({ id: text(n.NID), title: clean(n.Title).replace(/[​]/g, '').trim(), url: n.URL, updated: n['Last updated'] || null, level, why });
    }
    hits.sort((a, b) => Number(b.level === 'listed') - Number(a.level === 'listed'));
    results.push({ unit: u, notices: hits });
  }
  return { ok: true, results, unchecked };
}

async function reviews() {
  try {
    const { rows } = await query('SELECT upper(sku) AS sku, notice_id, verdict FROM manager_recall_reviews');
    return new Map(rows.map((r) => [`${r.sku}|${r.notice_id}`, r.verdict]));
  } catch (e) {
    if (/does not exist/i.test(e?.message || '')) return new Map();
    throw e;
  }
}

export async function ensureStockSchema() {
  await query(`CREATE TABLE IF NOT EXISTS manager_recall_reviews (
    sku text NOT NULL, notice_id text NOT NULL, verdict text NOT NULL, note text,
    reviewed_by text, reviewed_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (sku, notice_id))`);
}

const inStock = (units) => units.filter((u) => u.state === 'unsold');

async function recallRows(units, ctx) {
  const r = await checkRecalls(units, ctx);
  if (!r.ok) return r;
  const seen = hasDb() ? await reviews() : new Map();
  const rows = [];
  let cleared = 0;
  for (const { unit, notices } of r.results) {
    for (const n of notices) {
      const verdict = seen.get(`${unit.key}|${n.id}`);
      if (verdict === 'cleared') { cleared += 1; continue; }
      rows.push({ sku: unit.sku || null, what: labelOf(unit), level: verdict === 'affected' ? 'affected' : n.level, why: verdict === 'affected' ? 'checked by a person: affected' : n.why, notice: n.id, title: n.title, url: n.url });
    }
  }
  const rank = { affected: 0, listed: 1, possible: 2 };
  rows.sort((a, b) => rank[a.level] - rank[b.level]);
  return { ok: true, rows, cleared, unchecked: r.unchecked, checked: r.results.length };
}

async function recalls(input, ctx) {
  let units;
  if (text(input.make) && !text(input.unit)) {
    units = [{ sku: '', key: '', make: normalizeMake(text(input.make)), model: text(input.model), category: text(input.category) }];
  } else {
    const all = await stock(ctx);
    const said = text(input.unit || input.model);
    if (said) {
      units = pickUnits(all, said, { limit: 20 });
      if (!units.length) throw new Plain(`I cannot find ${said} on the tracker. Give me the brand and model.`);
    } else units = inStock(all);
  }
  const r = await recallRows(units, ctx);
  if (!r.ok) return { checked: false, headline: `I could not check recalls: ${r.error}. This does NOT mean there is no recall.`, rows: [] };
  const listed = r.rows.filter((x) => x.level !== 'possible');
  const possible = r.rows.length - listed.length;
  const headline = listed.length
    ? `${plural(new Set(listed.map((x) => x.sku || x.what)).size, 'unit')} named on a recall notice${possible ? `, and ${possible} more possible matches` : ''}. Do not sell those until checked.`
    : possible ? `No model number matched, but ${plural(possible, 'possible match', 'possible matches')} by brand and type. Read the notices.`
      : r.checked ? `I found no Health Canada recall naming ${r.checked === 1 ? 'that brand and type' : `the brand and type of the ${r.checked} units checked`}.`
        : 'There was nothing I could check.';
  const missing = [];
  if (r.unchecked.length) missing.push(`${plural(r.unchecked.length, 'unit')} with no brand could not be checked`);
  if (r.cleared) missing.push(`${r.cleared} already checked and cleared are not shown`);
  return { checked: true, headline, rows: r.rows.slice(0, 10), total: r.rows.length, missing, basis: 'Health Canada consumer product recalls only. A serial-number range on a notice is not checked.' };
}

const mark = (key) => createHash('sha1').update(String(key)).digest('base64url').slice(0, 10);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mondayOf = (iso) => new Date(Date.parse(`${iso}T12:00:00Z`) - ((new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7) * 86400_000).toISOString().slice(0, 10);

// Each problem once: a message's ref lists the problems in it.
async function onceEach(problems, subject, intro) {
  let done = new Set();
  try {
    const { rows } = await query('SELECT ref FROM manager_auto_sends WHERE job = $1', ['recall_check']);
    done = new Set(rows.flatMap((r) => String(r.ref).split('.')));
  } catch (e) { if (!/does not exist/i.test(e?.message || '')) throw e; }
  const todo = problems.filter((p) => !done.has(mark(p.key)));
  if (!todo.length) return [];
  const take = todo.slice(0, 60);
  const title = subject(take.length);
  return [{
    ref: take.map((p) => mark(p.key)).join('.'), channel: 'email', to: SERVICE_EMAIL, subject: title, label: title,
    body: take.map((p) => p.line).join('\n'),
    html: `<p>${esc(intro)}</p><ul>${take.map((p) => `<li>${esc(p.line)}</li>`).join('')}</ul>${todo.length > take.length ? `<p>${todo.length - take.length} more will follow.</p>` : ''}<p><a href="${SITE_URL}/admin/warehouse">Open the warehouse</a></p>`
  }];
}

async function recallCheck(ctx = {}) {
  const week = mondayOf(torontoToday(ctx.now || new Date()));
  const blind = (error) => onceEach([{ key: `blind:${week}`, line: `Recalls were not checked this week: ${error}` }],
    () => 'I could not check recalls', 'This is not an all clear.');
  let r;
  try { r = await recallRows(inStock(await stock(ctx)), ctx); }
  catch (e) { return blind(e?.message || 'the stock list could not be read'); }
  if (!r.ok) return blind(r.error);
  // Brand-and-type guesses run to hundreds: they are for when he asks, not for his inbox.
  return onceEach(r.rows.filter((x) => x.level !== 'possible').map((x) => ({
    key: `${x.sku}:${x.notice}:${x.level}`,
    line: `${x.level === 'possible' ? 'Possible' : 'MODEL LISTED'}: ${x.sku} (${x.what}) - ${x.title} (notice ${x.notice}): ${x.url}`
  })), (n) => `Recall check: ${plural(n, 'match', 'matches')} to look at`,
  'Each model number is on the notice. Read it before the unit is sold, and tell the Manager which ones are cleared.');
}

export const PLANS_ST = { recall_check: recallCheck };

// ── 21. Where it should go ──────────────────────────────────────────────────
async function putAway(input, ctx) {
  const all = await stock(ctx);
  const spots = (await listLocations()).filter((s) => s.active && !/^parts/i.test(s.area) && !/^parts$/i.test(s.purpose));
  if (!spots.length) throw new Plain('No warehouse spots are set up.');
  const { rows: soldRows } = await query(
    `SELECT upper(trim(oi.sku)) AS sku, o.order_number, o.status, o.delivery_method
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE ${SALE('o')} AND o.status <> 'delivered' AND oi.sku IS NOT NULL AND COALESCE(oi.kind,'unit') = 'unit'`);
  const sold = new Map(soldRows.map((r) => [r.sku, r]));
  const floor = all.filter((u) => u.state === 'unsold' || u.state === 'scrap' || (u.state === 'sold' && sold.has(u.key)));
  const canon = await canonicalSkus(floor.map((u) => u.sku));
  const at = await currentLocations(canon);
  const where = new Map(floor.map((u, i) => [u.key, at.get(canon[i])?.code || null]));

  let todo;
  if (text(input.unit)) {
    todo = pickUnits(floor, input.unit, { limit: 10 });
    if (!todo.length) throw new Plain(`I cannot find ${text(input.unit)} among the units still here.`);
  } else {
    // A long-sold unit nobody ever scanned has left; only open sales count.
    todo = floor.filter((u) => !where.get(u.key) || (sold.get(u.key)?.status === 'ready' && !/STAGING/.test(where.get(u.key))));
  }

  const load = new Map(spots.map((s) => [s.code, s.count]));
  const emptiest = (list) => [...list].sort((a, b) => load.get(a.code) - load.get(b.code) || (a.level || 9) - (b.level || 9))[0];
  const named = (code) => spots.find((s) => s.code === code);
  const purpose = (re) => emptiest(spots.filter((s) => re.test(s.purpose)));
  const kind = (k) => emptiest(spots.filter((s) => s.kind === k));
  const choose = (u) => {
    const order = sold.get(u.key);
    if (order && (order.status === 'ready' || order.status === 'out_for_delivery')) {
      const code = order.delivery_method === 'pickup' ? 'PICKUP-STAGING' : 'DELIVERY-STAGING';
      return [named(code), `sold on ${order.order_number} and ready to go`];
    }
    if (order) return [kind('rack') || kind('lane'), `sold on ${order.order_number} but not marked ready yet`];
    if (u.state === 'scrap') return [purpose(/salvage/i) || kind('rack'), 'salvage'];
    if (/waiting|needs? parts|for parts/i.test(u.status)) return [purpose(/waiting for parts/i) || kind('rack'), 'waiting for parts'];
    if (/not working|repair/i.test(u.status)) return [kind('rack') || kind('lane'), 'needs repair'];
    if (!isSellableStatus(u.status)) return [named('RECEIVING'), 'not tested yet'];
    const twins = floor.filter((x) => x.key !== u.key && u.model && x.model && modelsMatch(x.model, u.model));
    if (twins.length >= 2) {
      const skid = purpose(/skid|multiple|overstock/i);
      if (skid) return [skid, `${twins.length + 1} of this model, so overstock`];
    }
    const beside = twins.map((x) => named(where.get(x.key))).find((s) => s && s.kind !== 'zone');
    if (beside) return [beside, 'with the same model'];
    return [purpose(/ready to sell/i) || kind('lane') || kind('rack'), 'ready to sell, emptiest spot'];
  };
  const rows = todo.slice(0, 20).map((u) => {
    const [spot, why] = choose(u);
    if (spot) load.set(spot.code, load.get(spot.code) + 1);
    return { sku: u.sku, what: labelOf(u), now: where.get(u.key), goTo: spot?.code || null, why };
  });
  return {
    headline: !todo.length ? 'Every unit still here has a spot recorded.'
      : text(input.unit) && rows.length === 1 ? `${rows[0].sku} should go to ${rows[0].goTo || 'no spot I can pick'}: ${rows[0].why}.`
        : `${plural(todo.length, 'unit')} to put away${todo.length > rows.length ? `; here are the first ${rows.length}` : ''}.`,
    rows, total: todo.length,
    basis: 'Suggestions only; nothing was moved. I do not know unit sizes or how much a spot holds, only what is recorded there.'
  };
}

// ── 22. The weekly count ────────────────────────────────────────────────────
async function countPlan(input) {
  const spots = (await listLocations()).filter((s) => s.active);
  if (!spots.length) throw new Plain('No warehouse spots are set up.');
  const { rows: audits } = await query(
    `SELECT DISTINCT ON (location) location, counted_at, counted_by_name, missing
       FROM location_audits ORDER BY location, counted_at DESC, id DESC`);
  const absent = audits.flatMap((a) => (a.missing || []).map((sku) => ({ sku, audit: a })));
  const units = new Map((await describeUnits(absent.map((x) => x.sku))).map((u) => [u.sku, u]));
  // Moved, delivered or scrapped since the count means it turned up or left.
  const missing = absent.filter(({ sku, audit }) => {
    const u = units.get(sku);
    return u && u.location === audit.location && Date.parse(u.movedAt) <= new Date(audit.counted_at).getTime();
  }).map(({ sku, audit }) => ({
    sku, what: units.get(sku).title, spot: audit.location, countedOn: new Date(audit.counted_at).toISOString().slice(0, 10),
    countedBy: audit.counted_by_name || null, sold: units.get(sku).orderNumber
  }));
  const gaps = new Set(missing.map((m) => m.spot));
  const n = Math.min(15, Math.max(1, Math.round(Number(input.spots) || 5)));
  const when = (s) => (s.lastCountedAt ? Date.parse(s.lastCountedAt) : 0);
  const picked = spots.filter((s) => s.count > 0 || gaps.has(s.code))
    .sort((a, b) => Number(gaps.has(b.code)) - Number(gaps.has(a.code)) || when(a) - when(b) || b.count - a.count)
    .slice(0, n)
    .map((s) => ({
      spot: s.code, recorded: s.count, lastCounted: s.lastCountedAt ? s.lastCountedAt.slice(0, 10) : 'never',
      why: gaps.has(s.code) ? 'something was missing last time' : s.lastCountedAt ? 'counted longest ago' : 'never counted'
    }));
  return {
    headline: `${picked.length ? `Count ${picked.map((p) => p.spot).join(', ')} this week.` : 'No spot has anything recorded in it to count.'} ${missing.length ? `${plural(missing.length, 'unit')} still missing from past counts.` : audits.length ? 'Nothing is outstanding from past counts.' : 'No spot has ever been counted.'}`,
    rows: picked, stillMissing: missing.slice(0, 15), missingTotal: missing.length
  };
}

// ── 23. What to refurbish first ─────────────────────────────────────────────
// Days of work before it can be sold. Assumed, not measured.
const STAGES = { grade: [0, 'only needs a grade and price'], cleaning: [1, 'needs cleaning'], testing: [2, 'needs testing'], repair: [5, 'needs repair'], parts: [10, 'waiting for parts'] };

function stageOf(u, floorStatus) {
  const f = text(floorStatus).toLowerCase();
  if (f === 'cleaning' || f === 'repair' || f === 'parts') return f;
  if (isSellableStatus(u.status)) return !u.price || !u.condition ? 'grade' : null;
  if (/waiting|needs? parts|for parts/i.test(u.status)) return 'parts';
  if (/not working|repair/i.test(u.status)) return 'repair';
  if (/clean/i.test(u.status)) return 'cleaning';
  return 'testing';
}

async function refurbFirst(input, ctx) {
  const rows = await trackerRows(ctx);
  const units = inStock(rows.map(shape));
  const missing = [];
  let floor = new Map();
  try {
    const f = ctx.floor ? await ctx.floor() : await (await import('./exec-data')).fetchFloor(ctx.fetcher || fetch, 2);
    if (!f.ok) throw new Error(f.error);
    floor = new Map(f.units.filter((x) => x.own !== false).map((x) => [up(x.id), x.status]));
  } catch (e) { missing.push(`RS Ops could not be read (${e?.message || 'no reason'}), so the stages are from the tracker only`); }
  const waiting = units.map((u) => ({ u, stage: stageOf(u, floor.get(u.key)) })).filter((x) => x.stage);
  if (!waiting.length) return { headline: 'Nothing is waiting on the refurb floor.', rows: [], missing };

  // One price question per model, not per unit.
  const key = (u) => (u.model ? `m:${fold(u.model)}` : `c:${fold(u.make)}|${fold(u.category)}`);
  const kinds = [...new Map(waiting.filter((x) => x.u.model || x.u.make || x.u.category).map((x) => [key(x.u), x.u])).entries()].slice(0, 120);
  const bids = await ceilings(kinds.map(([, u]) => ({ model: u.model, make: u.make, category: u.category, qty: 1, retail: u.retail })), 0, rows, ctx);
  const byKind = new Map(kinds.map(([k], i) => [k, bids[i]]));

  const ranked = [];
  let unpriced = 0;
  for (const { u, stage } of waiting) {
    const b = byKind.get(key(u)) || {};
    const price = b.usualSale ?? u.price;
    if (!price) { unpriced += 1; continue; }
    const fixing = stage === 'repair' || stage === 'parts';
    const usual = typeof b.repairsEach === 'number' ? b.repairsEach : null;
    const toSpend = fixing ? Math.max(0, (usual || 0) - (u.partsCost || 0)) : 0;
    ranked.push({
      u, stage, price, toSpend, cash: price - toSpend,
      priceFrom: b.usualSale != null ? `${b.sales} past sales (${b.basis})` : 'tracker price',
      unknownRepair: fixing && usual == null
    });
  }
  // Ask how fast it sells only for the best candidates.
  ranked.sort((a, b) => b.cash / (STAGES[b.stage][0] + 14) - a.cash / (STAGES[a.stage][0] + 14));
  const days = new Map();
  for (const x of ranked.slice(0, 20)) {
    const k = key(x.u);
    if (!days.has(k)) {
      const d = await runToolBUY('buying_insight', { report: 'days_to_sell', model: x.u.model, make: x.u.make, category: x.u.category }, { ...ctx, readTracker: async () => rows });
      days.set(k, d.typicalDays ?? null);
    }
  }
  const out = ranked.slice(0, 20).map((x) => {
    const d = days.get(key(x.u));
    const wait = STAGES[x.stage][0] + (d ?? 30);
    return {
      sku: x.u.sku, what: labelOf(x.u), state: STAGES[x.stage][1], likelySale: Math.round(x.price), stillToSpend: x.unknownRepair ? 'unknown' : Math.round(x.toSpend),
      daysToSell: d ?? 'unknown (30 assumed)', priceFrom: x.priceFrom, perDay: Math.round(x.cash / Math.max(1, wait))
    };
  }).sort((a, b) => b.perDay - a.perDay).slice(0, 8);
  if (unpriced) missing.push(`${plural(unpriced, 'unit')} have no sales history or price and are not ranked`);
  return {
    headline: out.length ? `Do ${out.slice(0, 3).map((r) => `${r.sku} (${r.state}, about ${$(r.likelySale)})`).join(', then ')} first.` : 'I cannot rank any of them: no prices or sales history.',
    rows: out, total: waiting.length, missing,
    basis: 'Ranked by likely cash less usual repair spend, per day until sold. Work days are assumed: cleaning 1, testing 2, repair 5, parts 10.'
  };
}

// ── Writing down a recall check ─────────────────────────────────────────────
async function planRecord(input, ctx) {
  if (!hasDb()) throw new Plain('The database is not connected.');
  const verdict = input.action === 'recall_cleared' ? 'cleared' : input.action === 'recall_affected' ? 'affected' : null;
  if (!verdict) throw new Plain('I do not know how to record that.');
  const u = oneUnit(await stock(ctx), input.unit);
  const said = text(input.notice);
  let id = /^\d{3,}$/.test(said) ? said : null;
  let title = '';
  const r = await checkRecalls([u], ctx);
  if (r.ok) {
    const all = r.results[0]?.notices || [];
    const hits = id ? all.filter((n) => n.id === id) : all.filter((n) => !said || fold(n.title).includes(fold(said)));
    if (!hits.length) throw new Plain(`I see no such recall notice for ${u.sku}.`);
    if (hits.length > 1) throw new Plain(`${u.sku} has ${hits.length} notices: ${hits.slice(0, 5).map((n) => `${n.id}, ${n.title}`).join('; ')}. Which number?`);
    id = hits[0].id; title = hits[0].title;
  } else if (!id) throw new Plain(`I could not reach Health Canada (${r.error}). Give me the notice number.`);
  const what = `${u.sku} ${verdict === 'cleared' ? 'is not affected by' : 'is affected by'} recall notice ${id}${title ? ` (${title})` : ''}`;
  const after = verdict === 'affected' ? '. This does not take it off the website or the tracker, so do that now' : '';
  return {
    verb: `write down that ${what}${after}`, line: `noted that ${what}${after}`, detail: { sku: u.sku, notice: id, verdict },
    run: async () => {
      await ensureStockSchema();
      await query(
        `INSERT INTO manager_recall_reviews (sku, notice_id, verdict, note, reviewed_by) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (sku, notice_id) DO UPDATE SET verdict = EXCLUDED.verdict, note = EXCLUDED.note, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = now()`,
        [u.sku, id, verdict, text(input.note).slice(0, 300) || null, ctx.by || ctx.caller || 'Manager (on the owner\'s instruction)']);
    }
  };
}

const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('stock insight failed', e?.message || e);
  return { error: `I could not read the records for that (${e?.message || 'unknown error'}).` };
};

const RUN = {
  lot_list: lotList, listing, recalls, put_away: putAway, count_plan: countPlan, refurb_first: refurbFirst,
  sticker: async (input, ctx) => (ctx.photo ? identifyStickerPhoto(ctx.photo, ctx)
    : { headline: 'I cannot read a sticker over the phone. Someone on staff has to upload the photo; there is no upload button for this yet.', rows: [] })
};

export async function readBackST(name, input = {}, ctx = {}) {
  if (name !== 'stock_record') return name;
  try { return (await planRecord(input, ctx)).verb; } catch (e) { return `record something that will not go through: ${failed(e).error}`; }
}

export async function runToolST(name, input = {}, ctx = {}, said) {
  try {
    if (name === 'stock_insight') {
      const report = RUN[input.report];
      if (!report) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      return { report: input.report, ...(await report(input, ctx)) };
    }
    if (name === 'stock_record') {
      const plan = await planRecord(input, ctx);
      if (ctx.dry) return { ok: true, said: `I would ${plan.verb}` };
      await plan.run();
      await said?.(ctx.callId, ctx.dept, 'stock_record', plan.line, plan.detail);
      return { ok: true, said: plan.line };
    }
    return { error: 'Unknown tool.' };
  } catch (e) { return failed(e); }
}
