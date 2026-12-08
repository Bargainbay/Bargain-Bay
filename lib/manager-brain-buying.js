// The Manager's buying and stock judgement: what a lot really made, what to bid,
// whether to repair, how long things take to sell, and who is waiting for what.
//
// TWO tools, so the phone prompt stays small. `buying_insight` only reads.
// `buying_record` writes a wishlist request or a price test and nothing else:
// it changes no price and messages nobody.
//
// Every figure comes from the tracker and the sales records. A cost that is
// blank or zero is UNKNOWN, never free. Too little history is said, not filled
// in. A tracker or database that cannot be read is an error, never "all fine".
import { query, hasDb } from './db';
import { readTrackerRows, sheetsConfigured } from './sheets';
import { SALE } from './analytics';
import { torontoToday, consignmentFloor } from './constants';
import { normalizeMake } from './make';
import { normalizeCategory } from './category';
import { isSellableStatus } from './csv';
import {
  modelsMatch, normModel, modelTokens, isSoldStatus, isReturnedStatus, sameInvoiceNumber, searchStockUnits
} from './stock-match';
import { dailyShare, daysBetween } from './daily-cost-math';

const MAX_ROWS = 8;
const MIN_COMPS = 3;
const REPORTS = ['lot_scorecard', 'bid_ceiling', 'repair_or_scrap', 'harvest', 'days_to_sell',
  'price_test', 'problem_models', 'space_cost', 'wishlist', 'sets'];

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description = '') => ({ type: 'string', description });
const numb = (description = '') => ({ type: 'number', description });

export const TOOLS_BUY = [
  {
    name: 'buying_insight',
    description: 'Read-only buying analysis: lot profit, bid ceiling, repair or scrap, parts value, days to sell, price tests, problem models, space cost, wishlist matches, sets.',
    input_schema: S({
      report: { type: 'string', enum: REPORTS },
      unit: str('SKU, model or words for one unit.'),
      lot: str('lot_scorecard: lot or invoice number.'),
      model: str(), make: str('Brand.'), category: str('e.g. Refrigerator.'),
      items: { type: 'array', description: 'bid_ceiling: what is in the lot.', items: S({ model: str(), make: str(), category: str(), qty: numb(), retail: numb() }) },
      parts_cost: numb('Parts estimate.'), labour_cost: numb(), labour_hours: numb(), hourly_rate: numb(),
      margin_pct: numb('bid_ceiling: margin he wants.'), min_days: numb('space_cost: what counts as slow.'),
      discount_pct: numb('sets: off the two or three prices.')
    }, ['report'])
  },
  {
    name: 'buying_record',
    description: 'Write down that someone wants an item, or start/close a two-price test. Changes no price and messages nobody. Runs after his yes.',
    input_schema: S({
      action: { type: 'string', enum: ['wish_add', 'wish_close', 'price_test_start', 'price_test_close'] },
      who: str('Who wants it.'), contact: str('Phone or email.'), wants: str('e.g. "LG 36 inch fridge".'), max_price: numb(),
      id: numb('To close.'), sku_a: str(), price_a: numb(), sku_b: str(), price_b: numb()
    }, ['action'])
  }
];

export const NAMES_BUY = new Set(TOOLS_BUY.map((t) => t.name));
export const GATED_BUY = ['buying_record'];

export async function ensureBuyingSchema() {
  if (!hasDb()) throw new Error('The database is not connected.');
  const probe = await query("SELECT to_regclass('manager_wishlist') AS w, to_regclass('manager_price_tests') AS p");
  if (probe.rows[0].w && probe.rows[0].p) return;
  await query(`CREATE TABLE IF NOT EXISTS manager_wishlist (
    id serial PRIMARY KEY, who text NOT NULL, contact text, wants text NOT NULL, max_price numeric(10,2),
    created_by text, created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz)`);
  await query(`CREATE TABLE IF NOT EXISTS manager_price_tests (
    id serial PRIMARY KEY, sku_a text NOT NULL, price_a numeric(10,2) NOT NULL, sku_b text NOT NULL,
    price_b numeric(10,2) NOT NULL, created_by text, started_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz)`);
}

// ── Small helpers ───────────────────────────────────────────────────────────
const text = (v) => String(v ?? '').trim();
const up = (v) => text(v).toUpperCase();
const fold = (v) => text(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sum = (list) => list.reduce((a, b) => a + (Number(b) || 0), 0);
const $ = (n) => `${n < 0 ? '-' : ''}$${Math.abs(Math.round(Number(n) || 0)).toLocaleString('en-CA')}`;
const r0 = (n) => (n == null ? null : Math.round(n));
const amount = (v) => {
  const s = text(v);
  if (!/\d/.test(s)) return null;
  const n = Number(s.replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const positive = (v) => { const n = amount(v); return n != null && n > 0 ? n : null; };
const given = (v) => v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0;
function quantile(list, q) {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const i = (s.length - 1) * q;
  const lo = Math.floor(i);
  return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo);
}
const median = (list) => quantile(list, 0.5);
function isoDay(v) {
  const s = text(v);
  if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const t = Date.parse(s);
  if (!Number.isFinite(t) || !/\d{4}/.test(s)) return null;
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const dayDiff = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000);
const labelOf = (u) => [u.make, u.model, u.category].filter(Boolean).join(' ') || u.sku;
const answer = (headline, rows = [], extra = {}) => ({ headline, rows: rows.slice(0, MAX_ROWS), ...extra });

class Plain extends Error {}

// ── The records ─────────────────────────────────────────────────────────────
async function trackerRows(ctx) {
  try {
    if (ctx.readTracker) return await ctx.readTracker();
    if (!sheetsConfigured()) throw new Error('it is not connected');
    return await readTrackerRows();
  } catch (e) {
    throw new Plain(`I could not read the tracker (${e?.message || 'no reason given'}), so I cannot answer that right now.`);
  }
}

// One object per unit on the tracker, with what the sales records say happened.
async function loadUnits(ctx) {
  if (!hasDb()) throw new Plain('The database is not connected, so I cannot answer that.');
  const rows = await trackerRows(ctx);
  if (!rows.length) throw new Plain('The tracker came back empty, so I cannot answer that right now.');
  const [sales, salvage, live, marks] = await Promise.all([
    query(`SELECT upper(trim(oi.sku)) AS sku, oi.price, to_char(o.created_at AT TIME ZONE 'America/Toronto','YYYY-MM-DD') AS day
             FROM order_items oi JOIN orders o ON o.id = oi.order_id
            WHERE ${SALE('o')} AND oi.sku IS NOT NULL AND COALESCE(oi.kind,'unit') = 'unit' AND oi.vendor_id IS NULL
            ORDER BY o.created_at, oi.id`),
    query('SELECT upper(trim(sku)) AS sku, status, sale_price FROM salvage_units'),
    query('SELECT upper(trim(sku)) AS sku, price FROM products WHERE active = true'),
    query('SELECT upper(trim(sku)) AS sku, price FROM clearance WHERE active = true')
  ]);
  const soldBy = new Map(sales.rows.map((r) => [r.sku, r]));
  const salv = new Map(salvage.rows.map((r) => [r.sku, r]));
  const site = new Map(live.rows.map((r) => [r.sku, positive(r.price)]));
  const clear = new Map(marks.rows.map((r) => [r.sku, positive(r.price)]));

  return rows.map((r) => {
    const key = up(r.sku);
    const sale = soldBy.get(key);
    const scrapRow = salv.get(key);
    const status = text(r.status);
    const total = positive(r.totalCost) ?? positive(r.cost);
    const product = positive(r.cost);
    let state = 'unsold';
    if (isReturnedStatus(status)) state = 'returned';
    else if (/salvage|scrap|parts only/i.test(status) || scrapRow) state = 'scrap';
    else if (sale || isSoldStatus(status)) state = 'sold';
    const salePrice = state === 'scrap'
      ? (positive(scrapRow?.sale_price) ?? positive(sale?.price))
      : state === 'sold' ? (positive(sale?.price) ?? positive(r.soldPrice)) : null;
    const trackerPrice = positive(r.price);
    const parts = positive(r.partsCost);
    return {
      sku: text(r.sku), key, lot: text(r.lot), invoice: text(r.invoice), vendor: text(r.vendor),
      make: normalizeMake(text(r.make)) || '', model: text(r.model),
      category: normalizeCategory(text(r.category), { title: text(r.description), model: text(r.model) }) || '',
      description: text(r.description), status, state,
      gone: state === 'scrap' && (scrapRow?.status === 'disposed' || salePrice != null),
      retail: positive(r.retail), cost: total, productCost: product, partsCost: parts,
      // Parts + labour put into it: only when both ends of the subtraction are recorded.
      repair: total != null && product != null ? Math.max(0, total - product) : parts,
      trackerPrice,
      asking: clear.get(key) ?? site.get(key) ?? trackerPrice,
      clearancePrice: clear.get(key) ?? null,
      received: isoDay(r.dateReceived),
      soldOn: state === 'sold' ? (sale?.day || isoDay(r.dateSold)) : null,
      salePrice
    };
  });
}

// Still physically here: unsold, or marked for parts and not yet disposed of.
const onFloor = (u) => u.state === 'unsold' || (u.state === 'scrap' && !u.gone);
const notWorking = (u) => u.state === 'scrap' || /not working|waiting|needs? parts|for parts|repair/i.test(u.status);

// Same model first, then same brand and type (then type alone, if allowed).
function comparables(units, want, usable, { min = MIN_COMPS, typeOnly = false } = {}) {
  const make = fold(want.make);
  const cat = fold(want.category);
  const pool = units.filter((u) => u.key !== want.key && usable(u));
  const tiers = [
    ['same model', want.model ? pool.filter((u) => u.model && (modelsMatch(u.model, want.model) || fold(u.model) === fold(want.model))) : []],
    ['same brand and type', make && cat ? pool.filter((u) => fold(u.make) === make && fold(u.category) === cat) : []]
  ];
  if (typeOnly) tiers.push(['same type, any brand', cat ? pool.filter((u) => fold(u.category) === cat) : []]);
  for (const [tier, list] of tiers) if (list.length >= min) return { tier, list };
  const best = tiers.reduce((a, [, list]) => Math.max(a, list.length), 0);
  return { tier: null, list: [], found: best };
}
const soldWithPrice = (u) => u.state === 'sold' && u.salePrice != null;

// Fill a described model's brand and type from the tracker's own rows of it.
function describe(units, want) {
  const known = want.model ? units.find((u) => u.model && modelsMatch(u.model, want.model)) : null;
  return {
    ...want,
    make: normalizeMake(text(want.make)) || known?.make || '',
    category: text(want.category) ? normalizeCategory(text(want.category), { model: want.model }) || text(want.category) : known?.category || ''
  };
}

function findOne(units, said) {
  const q = text(said);
  if (!q) throw new Plain('Which unit? Give me a SKU or the model.');
  const exact = units.find((u) => u.key === up(q));
  if (exact) return exact;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  let hits = units.filter((u) => {
    if (u.model && modelsMatch(u.model, q)) return true;
    const hay = `${u.sku} ${u.make} ${u.model} ${u.category} ${u.description}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  if (!hits.length) throw new Plain(`I cannot find ${q} on the tracker.`);
  const here = hits.filter((u) => u.state === 'unsold' || u.state === 'scrap');
  if (here.length) hits = here;
  if (hits.length > 1) throw new Plain(`${hits.length} units match ${q}: ${hits.slice(0, 5).map((u) => `${u.sku} (${labelOf(u)}, ${u.status || 'no status'})`).join('; ')}. Which SKU?`);
  return hits[0];
}

// ── 1. What each lot really made ────────────────────────────────────────────
function scoreLot(name, units, invoices) {
  const ours = units.filter((u) => u.state !== 'returned');
  const sold = ours.filter((u) => u.state === 'sold');
  const unsold = ours.filter((u) => u.state === 'unsold');
  const scrapped = ours.filter((u) => u.state === 'scrap');
  const revenue = sum(ours.map((u) => u.salePrice));
  const noCost = ours.filter((u) => u.cost == null).length;
  const noPrice = sold.filter((u) => u.salePrice == null).length;
  const costed = sold.filter((u) => u.cost != null && u.salePrice != null);
  const cells = [...new Set(ours.map((u) => u.invoice).filter(Boolean))];
  const bills = invoices.filter((i) => cells.some((c) => sameInvoiceNumber(c, i.invoice_number)));
  return {
    lot: name, units: ours.length, sold: sold.length, unsold: unsold.length, scrapped: scrapped.length,
    returnedToVendor: units.length - ours.length,
    revenue: r0(revenue),
    cost: noCost ? null : r0(sum(ours.map((u) => u.cost))),
    earnedSoFar: noCost || noPrice ? null : r0(revenue - sum(ours.map((u) => u.cost))),
    profitOnSoldWithCost: costed.length ? r0(sum(costed.map((u) => u.salePrice - u.cost))) : null,
    soldWithCost: costed.length,
    repairs: r0(sum(ours.map((u) => u.repair))),
    markdowns: r0(sum(sold.map((u) => (u.trackerPrice && u.salePrice ? Math.max(0, u.trackerPrice - u.salePrice) : 0)))
      + sum(unsold.map((u) => (u.clearancePrice && u.trackerPrice ? Math.max(0, u.trackerPrice - u.clearancePrice) : 0)))),
    unsoldAsking: r0(sum(unsold.map((u) => u.asking))),
    unsoldNoPrice: unsold.filter((u) => u.asking == null).length,
    unitsWithoutCost: noCost, soldWithoutPrice: noPrice,
    purchaseInvoiceSubtotal: bills.length ? r0(sum(bills.map((i) => i.subtotal))) : null,
    latest: ours.map((u) => u.received).filter(Boolean).sort().pop() || null
  };
}

async function lotScorecard(units, input) {
  const { rows: invoices } = await query('SELECT invoice_number, subtotal FROM purchase_invoices');
  const groups = new Map();
  for (const u of units) {
    if (!u.lot) continue;
    const k = fold(u.lot);
    if (!groups.has(k)) groups.set(k, { name: u.lot, units: [] });
    groups.get(k).units.push(u);
  }
  const blank = units.filter((u) => !u.lot).length;
  const missing = blank ? [`${plural(blank, 'unit')} on the tracker with no lot are not in any lot here`] : [];
  const basis = 'Money in is pre-tax sale lines (before whole-order discounts); cost is the tracker total including parts and labour. Delivery, wages and overhead are not taken off.';
  const verdict = (s) => (s.earnedSoFar != null
    ? `${s.earnedSoFar >= 0 ? 'is ahead' : 'is still behind'} ${$(Math.abs(s.earnedSoFar))}`
    : 'cannot be totalled, because costs or sale prices are missing');

  if (text(input.lot)) {
    const q = fold(input.lot);
    let hit = groups.has(q) ? [groups.get(q)] : [...groups.values()].filter((g) => fold(g.name).includes(q) || g.units.some((u) => sameInvoiceNumber(u.invoice, input.lot)));
    if (!hit.length) throw new Plain(`I cannot find a lot called ${text(input.lot)} on the tracker.`);
    if (hit.length > 1) throw new Plain(`Several lots match: ${hit.slice(0, 5).map((g) => g.name).join(', ')}. Which one?`);
    const s = scoreLot(hit[0].name, hit[0].units, invoices);
    if (s.unitsWithoutCost) missing.push(`${plural(s.unitsWithoutCost, 'unit')} with no cost recorded`);
    if (s.soldWithoutPrice) missing.push(`${plural(s.soldWithoutPrice, 'sold unit')} with no sale price`);
    if (s.purchaseInvoiceSubtotal == null) missing.push('no purchase invoice on file for this lot');
    const open = hit[0].units.filter((u) => u.state === 'unsold' || u.state === 'scrap')
      .map((u) => ({ sku: u.sku, what: labelOf(u), status: u.state === 'scrap' ? 'scrapped' : u.status, cost: r0(u.cost), asking: r0(u.asking) }));
    const partial = s.earnedSoFar == null && s.profitOnSoldWithCost != null ? ` The ${plural(s.soldWithCost, 'sold unit')} with a cost made ${$(s.profitOnSoldWithCost)}.` : '';
    return answer(`Lot ${s.lot} ${verdict(s)}: ${s.sold} of ${s.units} sold, ${s.unsold} unsold, ${s.scrapped} scrapped.${partial}`,
      open, { summary: s, missing, basis });
  }
  const scored = [...groups.values()].map((g) => scoreLot(g.name, g.units, invoices))
    .sort((a, b) => String(b.latest || '').localeCompare(String(a.latest || '')));
  if (!scored.length) throw new Plain('No unit on the tracker carries a lot, so there is nothing to score.');
  const known = scored.filter((s) => s.earnedSoFar != null);
  return answer(`${plural(scored.length, 'lot')}; ${known.length} can be totalled and ${known.filter((s) => s.earnedSoFar < 0).length} of those are still behind. Newest first.`,
    scored.map((s) => ({ lot: s.lot, sold: `${s.sold}/${s.units}`, scrapped: s.scrapped, moneyIn: s.revenue, cost: s.cost, earnedSoFar: s.earnedSoFar, unitsWithoutCost: s.unitsWithoutCost })),
    { sample: scored.length, missing, basis });
}

// ── 2. The most a new lot is worth ──────────────────────────────────────────
function bidCeiling(units, input) {
  const items = (Array.isArray(input.items) && input.items.length ? input.items
    : [{ model: input.model, make: input.make, category: input.category }])
    .filter((i) => i && (text(i.model) || text(i.make) || text(i.category)));
  if (!items.length) throw new Plain('What is in the lot? Give me models and how many of each.');
  const today = torontoToday();
  const asked = given(input.margin_pct) && Number(input.margin_pct) < 95 ? Number(input.margin_pct) / 100 : null;
  // A unit's outcome is settled once it sold, was scrapped, or has sat 90 days.
  const settled = (u) => (u.state === 'sold' && u.salePrice != null) || u.state === 'scrap'
    || (u.state === 'unsold' && u.received && dayDiff(u.received, today) >= 90);
  const rows = items.map((raw) => {
    const want = describe(units, raw);
    const qty = Math.max(1, Math.round(Number(raw.qty) || 1));
    const name = [want.make, want.model || want.category].filter(Boolean).join(' ');
    const priced = comparables(units, want, soldWithPrice);
    if (!priced.tier) return { item: name, qty, ceilingEach: null, why: `only ${plural(priced.found, 'comparable sale')}; need ${MIN_COMPS}` };
    let price = median(priced.list.map((u) => u.salePrice));
    let how = priced.tier;
    const ratios = priced.list.filter((u) => u.retail).map((u) => u.salePrice / u.retail);
    if (priced.tier !== 'same model' && positive(raw.retail) && ratios.length >= MIN_COMPS) {
      price = median(ratios) * positive(raw.retail);
      how = `${priced.tier}, as a share of retail`;
    }
    const family = (u) => (priced.tier === 'same model'
      ? !!u.model && modelsMatch(u.model, want.model)
      : fold(u.make) === fold(want.make) && fold(u.category) === fold(want.category));
    const outcomes = units.filter((u) => family(u) && settled(u));
    const through = outcomes.length >= MIN_COMPS ? outcomes.filter((u) => u.state === 'sold').length / outcomes.length : null;
    const repairs = units.filter((u) => family(u) && u.cost != null && u.productCost != null).map((u) => u.repair);
    const repair = repairs.length ? sum(repairs) / repairs.length : null;
    const margins = priced.list.filter((u) => u.cost != null).map((u) => (u.salePrice - u.cost) / u.salePrice);
    const margin = asked ?? (margins.length >= MIN_COMPS ? Math.max(0, median(margins)) : null);
    const expected = price * (through ?? 1);
    const breakEven = Math.max(0, expected - (repair || 0));
    const ceiling = margin == null ? null : Math.max(0, expected * (1 - margin) - (repair || 0));
    return {
      item: name, qty, ceilingEach: r0(ceiling), breakEvenEach: r0(breakEven), usualSale: r0(price),
      sales: priced.list.length, basis: how,
      sellThrough: through == null ? 'not enough history, assumed all sell' : `${Math.round(through * 100)}% of ${outcomes.length}`,
      repairsEach: repair == null ? 'unknown' : r0(repair),
      marginUsed: margin == null ? 'none: no costed sales and none given' : `${Math.round(margin * 100)}%${asked == null ? ' (his usual)' : ''}`
    };
  });
  const have = rows.filter((r) => r.ceilingEach != null);
  const evens = rows.filter((r) => r.breakEvenEach != null);
  const missing = rows.filter((r) => r.ceilingEach == null).map((r) => `${r.item}: ${r.why || `no margin to work to, break even is ${$(r.breakEvenEach)} each`}`);
  const total = sum(have.map((r) => r.ceilingEach * r.qty));
  const units_ = (list) => sum(list.map((r) => r.qty));
  const headline = have.length
    ? `Pay no more than about ${$(total)} for the ${units_(have)} of ${units_(rows)} units I have history for${have.length < rows.length ? '; the rest are not counted' : ''}.`
    : evens.length
      ? `I can only give break even, ${$(sum(evens.map((r) => r.breakEvenEach * r.qty)))} for ${plural(units_(evens), 'unit')}; give me the margin you want.`
      : 'Not enough sales history on any of these to name a price.';
  return answer(headline, rows, { missing, basis: 'Per unit: usual sale price, times the share that actually sold, less your margin, less usual parts and labour. Before delivery and overhead.' });
}

// ── 3 and 4. Repair, scrap, or strip ────────────────────────────────────────
function likelyPrice(units, u) {
  const c = comparables(units, u, soldWithPrice);
  if (c.tier === 'same model') return { price: median(c.list.map((x) => x.salePrice)), from: `${c.list.length} sales of this model` };
  if (u.trackerPrice) return { price: u.trackerPrice, from: 'the tracker asking price, not past sales' };
  if (c.tier) return { price: median(c.list.map((x) => x.salePrice)), from: `${c.list.length} sales, same brand and type (rough)` };
  return { price: null, from: 'no past sales and no asking price' };
}

async function repairInputs(units, u, input) {
  let parts = given(input.parts_cost) ? Number(input.parts_cost) : null;
  let partsFrom = 'your estimate';
  if (parts == null) {
    const { rows } = await query('SELECT amount FROM unit_part_costs WHERE upper(trim(sku)) = $1 AND voided_at IS NULL', [u.key]);
    if (rows.length) { parts = sum(rows.map((r) => r.amount)); partsFrom = 'parts already bought for it'; }
  }
  let labour = given(input.labour_cost) ? Number(input.labour_cost) : null;
  let labourFrom = 'your estimate';
  if (labour == null && given(input.labour_hours)) {
    let rate = positive(input.hourly_rate);
    labourFrom = 'your rate';
    if (!rate) {
      const { rows } = await query('SELECT AVG(hourly_rate) AS r FROM employees WHERE hourly_rate > 0');
      rate = positive(rows[0]?.r);
      labourFrom = 'average staff hourly rate';
    }
    if (rate) labour = rate * Number(input.labour_hours);
  }
  return { parts, partsFrom, labour, labourFrom };
}

async function repairOrScrap(units, input) {
  const u = findOne(units, input.unit || input.model);
  if (u.state === 'sold') throw new Plain(`${u.sku} is already sold.`);
  const { price, from } = likelyPrice(units, u);
  const { parts, partsFrom, labour, labourFrom } = await repairInputs(units, u, input);
  const scraps = comparables(units, u, (x) => x.state === 'scrap' && x.salePrice != null, { min: 2, typeOnly: true });
  const scrap = scraps.tier ? median(scraps.list.map((x) => x.salePrice)) : null;
  const rows = [
    { item: 'likely selling price', amount: r0(price), from },
    { item: 'parts', amount: r0(parts), from: parts == null ? 'not given' : partsFrom },
    { item: 'labour', amount: r0(labour), from: labour == null ? 'not given' : labourFrom },
    { item: 'sold as scrap', amount: r0(scrap), from: scrap == null ? 'not enough scrap sales' : `${scraps.list.length} scrap sales, ${scraps.tier}` }
  ];
  const missing = [];
  if (parts == null) missing.push('parts cost');
  if (labour == null) missing.push('labour');
  if (scrap == null) missing.push('what it would fetch as scrap');
  const note = u.cost != null ? `${$(u.cost)} already in it is spent either way.` : 'What it cost is not recorded.';
  let headline;
  if (price == null) headline = `I cannot judge ${u.sku}: there is ${from}.`;
  else if (parts == null) headline = `${u.sku} should sell for about ${$(price)}; tell me the parts and labour. Above ${$(price - (scrap || 0))} of work it is not worth repairing.`;
  else {
    const net = price - parts - (labour || 0);
    const but = labour == null ? ' before labour' : '';
    headline = net > (scrap || 0)
      ? `Repair ${u.sku}: about ${$(net)} comes back${but}${scrap != null ? `, against ${$(scrap)} as scrap` : ''}.`
      : `Do not repair ${u.sku}: it would bring back ${$(net)}${but}${scrap != null ? `, and scrap fetches ${$(scrap)}` : ''}.`;
  }
  return answer(headline, rows, { unit: { sku: u.sku, what: labelOf(u), status: u.status }, missing, note });
}

async function partOuts(units) {
  const { rows } = await query(
    `SELECT upper(trim(m.ref)) AS sku, COUNT(*)::int AS parts, COUNT(m.est_value)::int AS valued, SUM(m.est_value) AS value
       FROM part_moves m WHERE m.reason = 'harvest' AND m.ref IS NOT NULL GROUP BY 1`);
  const byKey = new Map(units.map((u) => [u.key, u]));
  return rows.filter((r) => positive(r.value) && byKey.has(r.sku))
    .map((r) => ({ ...byKey.get(r.sku), partsValue: Number(r.value), parts: r.parts, valued: r.valued }));
}

function partsFor(history, u) {
  let c = comparables(history, u, () => true, { min: 1 });
  if (c.tier !== 'same model') c = comparables(history, u, () => true, { min: 2, typeOnly: true });
  if (!c.tier) return { value: null, from: 'nothing like it has been stripped with values recorded' };
  return { value: median(c.list.map((x) => x.partsValue)), from: `${plural(c.list.length, 'stripped unit')}, ${c.tier}` };
}

async function harvest(units, input) {
  const history = await partOuts(units);
  const basis = 'Parts values are estimates typed when parts were cut out, not money received, and stripping labour is not counted.';
  const judge = async (u, extra = {}) => {
    const p = partsFor(history, u);
    const { price } = likelyPrice(units, u);
    const r = await repairInputs(units, u, extra);
    const past = units.filter((x) => x.key !== u.key && x.model && u.model && modelsMatch(x.model, u.model) && x.cost != null && x.productCost != null && x.repair > 0);
    const repair = r.parts != null || r.labour != null ? (r.parts || 0) + (r.labour || 0)
      : past.length ? sum(past.map((x) => x.repair)) / past.length : (notWorking(u) ? null : 0);
    const whole = price == null || repair == null ? null : price - repair;
    return { sku: u.sku, what: labelOf(u), asParts: r0(p.value), asWholeUnit: r0(whole), partsFrom: p.from,
      better: p.value == null || whole == null ? 'cannot say' : p.value > whole ? 'strip it' : 'keep it whole' };
  };
  if (text(input.unit) || text(input.model)) {
    const u = findOne(units, input.unit || input.model);
    if (u.state === 'sold') throw new Plain(`${u.sku} is already sold.`);
    const row = await judge(u, input);
    const missing = [];
    if (row.asParts == null) missing.push(row.partsFrom);
    if (row.asWholeUnit == null) missing.push('its value whole: give me the parts and labour to fix it');
    const headline = row.better === 'cannot say' ? `I cannot compare ${u.sku} yet: ${missing.join(' and ')}.`
      : row.better === 'strip it' ? `Strip ${u.sku}: about ${$(row.asParts)} in parts against ${$(row.asWholeUnit)} whole.`
        : `Keep ${u.sku} whole: ${$(row.asWholeUnit)} against about ${$(row.asParts)} in parts.`;
    return answer(headline, [row], { missing, basis });
  }
  const waiting = units.filter((u) => onFloor(u) && notWorking(u));
  const judged = [];
  for (const u of waiting.slice(0, 100)) judged.push(await judge(u));
  const strip = judged.filter((r) => r.better === 'strip it').sort((a, b) => (b.asParts - b.asWholeUnit) - (a.asParts - a.asWholeUnit));
  const unknown = judged.filter((r) => r.better === 'cannot say').length;
  return answer(
    !waiting.length ? 'No unit on the tracker is marked as not working.'
      : `${plural(strip.length, 'unit')} of ${waiting.length} not working look worth more as parts${unknown ? `; ${unknown} I cannot judge` : ''}.`,
    strip, { sample: history.length, missing: unknown ? [`${plural(unknown, 'unit')} lack a parts history or a repair estimate`] : [], basis });
}

// ── 5. How long it takes to sell ────────────────────────────────────────────
function daysToSell(units, input) {
  let u = null;
  let want;
  if (text(input.unit)) { u = findOne(units, input.unit); want = u; }
  else want = describe(units, { model: text(input.model), make: input.make, category: input.category });
  if (!want.model && !want.category) throw new Plain('Which unit, model or type?');
  const today = torontoToday();
  const timed = (x) => x.state === 'sold' && x.received && x.soldOn && dayDiff(x.received, x.soldOn) >= 0;
  const c = comparables(units, want, timed, { typeOnly: true });
  const name = u ? u.sku : [want.make, want.model || want.category].filter(Boolean).join(' ');
  if (!c.tier) return answer(`Not enough history for ${name}: only ${plural(c.found, 'comparable sale')} with both dates.`, [], { sample: c.found });
  const days = c.list.map((x) => dayDiff(x.received, x.soldOn));
  const family = (x) => (c.tier === 'same model' ? !!x.model && modelsMatch(x.model, want.model)
    : fold(x.category) === fold(want.category) && (c.tier !== 'same brand and type' || fold(x.make) === fold(want.make)));
  const still = units.filter((x) => x.state === 'unsold' && x.received && family(x))
    .map((x) => ({ sku: x.sku, what: labelOf(x), daysSoFar: dayDiff(x.received, today), asking: r0(x.asking) }))
    .sort((a, b) => b.daysSoFar - a.daysSoFar);
  const mid = Math.round(median(days));
  const age = u?.state === 'unsold' && u.received ? dayDiff(u.received, today) : null;
  return answer(
    `${name} usually takes about ${mid} days, most between ${Math.round(quantile(days, 0.25))} and ${Math.round(quantile(days, 0.75))}, from ${days.length} sales (${c.tier})${age != null ? `; this one has been here ${age}` : ''}.`,
    still, { sample: days.length, typicalDays: mid, stillUnsold: still.length,
      missing: still.length ? [`${plural(still.length, 'similar unit')} still unsold are not in that figure, so the real wait is likely longer`] : [] });
}

// ── 6. Two-price tests ──────────────────────────────────────────────────────
const similar = (a, b) => (a.model && b.model && modelsMatch(a.model, b.model))
  || (!!a.category && fold(a.category) === fold(b.category) && !!a.make && fold(a.make) === fold(b.make));

async function priceTestReport(units, input) {
  await ensureBuyingSchema();
  const { rows: tests } = await query(
    `SELECT id, sku_a, price_a, sku_b, price_b, closed_at,
            to_char(started_at AT TIME ZONE 'America/Toronto','YYYY-MM-DD') AS started
       FROM manager_price_tests ORDER BY (closed_at IS NULL) DESC, id DESC LIMIT 4`);
  const today = torontoToday();
  const byKey = new Map(units.map((u) => [u.key, u]));

  if (text(input.unit) || text(input.model) || !tests.length) {
    // Propose a pair: two unsold units of one model and the same asking price range.
    const open = units.filter((u) => u.state === 'unsold' && isSellableStatus(u.status) && u.asking);
    const first = text(input.unit) || text(input.model) ? findOne(units, input.unit || input.model) : null;
    const a = first || open.find((x) => open.some((y) => y.key !== x.key && x.model && y.model && modelsMatch(x.model, y.model)));
    const b = a && open.find((y) => y.key !== a.key && similar(a, y));
    if (!a || !b || a.state !== 'unsold' || !a.asking) return answer('No price test is recorded, and I do not see two similar unsold priced units to test.', []);
    const base = Math.round((a.asking + b.asking) / 2);
    let low = Math.round(base * 0.9 / 10) * 10;
    const cost = a.cost != null && b.cost != null ? Math.max(a.cost, b.cost) : null;
    if (cost != null) low = Math.max(low, Math.ceil(cost * 1.1 / 10) * 10);
    const ok = cost != null && low < base;
    return answer(
      ok ? `Try ${a.sku} at ${$(base)} and ${b.sku} at ${$(low)}. Nothing has been changed.`
        : `${a.sku} and ${b.sku} are similar, but ${cost == null ? 'a cost is missing, so I will not propose a lower price' : 'there is no room to go lower above cost'}.`,
      [a, b].map((u, i) => ({ sku: u.sku, what: labelOf(u), asking: r0(u.asking), cost: r0(u.cost), propose: ok ? (i ? low : base) : null })),
      { missing: cost == null ? ['cost'] : [] });
  }

  const rows = [];
  const notes = [];
  for (const t of tests) {
    for (const [sku, price] of [[t.sku_a, Number(t.price_a)], [t.sku_b, Number(t.price_b)]]) {
      const u = byKey.get(up(sku));
      const sold = u?.state === 'sold';
      if (u && !sold && !t.closed_at && u.asking !== price) notes.push(`${sku} is asking ${u.asking == null ? 'nothing' : $(u.asking)}, not the test price of ${$(price)}`);
      rows.push({
        test: t.id, sku, testPrice: r0(price), open: !t.closed_at,
        result: !u ? 'not on the tracker' : sold ? `sold${u.salePrice ? ` for ${$(u.salePrice)}` : ''}` : 'not sold',
        days: !u ? null : sold ? (u.soldOn ? dayDiff(t.started, u.soldOn) : null) : dayDiff(t.started, today),
        asking: sold ? null : r0(u?.asking)
      });
    }
  }
  const t = tests[0];
  const [x, y] = rows;
  const state = x.result.startsWith('sold') === y.result.startsWith('sold')
    ? (x.result.startsWith('sold') ? 'both have sold' : 'neither has sold')
    : `only ${x.result.startsWith('sold') ? x.sku : y.sku} has sold`;
  return answer(`Test ${t.id}, ${$(t.price_a)} against ${$(t.price_b)}: ${state} after ${dayDiff(t.started, today)} days. One unit each is a hint, not proof.`,
    rows, { sample: tests.length, missing: notes });
}

// ── 7. Models that come back ────────────────────────────────────────────────
async function problemModels(units, input) {
  const [tickets, lines, returns, web, money] = await Promise.all([
    query(`SELECT id, appliance, issue, order_id FROM service_tickets
            WHERE status <> 'cancelled' AND (client_id IS NULL OR order_id IS NOT NULL)`),
    query(`SELECT order_id, upper(trim(sku)) AS sku FROM order_items WHERE sku IS NOT NULL AND COALESCE(kind,'unit') = 'unit'
            AND order_id IN (SELECT order_id FROM service_tickets WHERE order_id IS NOT NULL)`),
    query(`SELECT upper(trim(it.sku)) AS sku, it.description FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id
            WHERE (it.refunded_at IS NOT NULL OR i.status = 'refunded') AND COALESCE(it.kind,'unit') = 'unit'`),
    query(`SELECT upper(trim(oi.sku)) AS sku, oi.title AS description FROM order_items oi JOIN orders o ON o.id = oi.order_id
            WHERE o.status = 'refunded' AND COALESCE(oi.kind,'unit') = 'unit'
              AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = o.id)`),
    query(`SELECT COUNT(*)::int AS n FROM invoice_refunds WHERE kind = 'amount'`)
  ]);
  const byKey = new Map(units.map((u) => [u.key, u]));
  const byText = (s) => {
    const tokens = modelTokens(s);
    return units.find((u) => u.model && tokens.some((t) => modelsMatch(t, u.model)));
  };
  const onOrder = new Map();
  for (const l of lines.rows) {
    if (!onOrder.has(l.order_id)) onOrder.set(l.order_id, []);
    if (byKey.has(l.sku)) onOrder.get(l.order_id).push(byKey.get(l.sku));
  }
  const models = new Map();
  const brands = new Map();
  let lost = 0;
  const count = (u, kind) => {
    if (!u || (!u.model && !u.make)) { lost += 1; return; }
    for (const [map, k, name] of [[models, u.model ? normModel(u.model) : '', `${u.make} ${u.model}`.trim()], [brands, fold(u.make), u.make]]) {
      if (!k) continue;
      if (!map.has(k)) map.set(k, { name, serviceCalls: 0, refunds: 0 });
      map.get(k)[kind] += 1;
    }
  };
  for (const t of tickets.rows) {
    const named = `${t.appliance || ''} ${t.issue || ''}`;
    const sold = onOrder.get(t.order_id) || [];
    const hit = sold.length === 1 ? sold[0]
      : sold.find((u) => textHas(named, u.model) || (u.category && named.toLowerCase().includes(u.category.toLowerCase()))) || byText(named);
    count(hit, 'serviceCalls');
  }
  for (const r of [...returns.rows, ...web.rows]) count(byKey.get(r.sku) || byText(r.description), 'refunds');

  const only = fold(input.make);
  const rank = (map, kind, soldOf) => [...map.entries()]
    .map(([k, v]) => ({ kind, ...v, problems: v.serviceCalls + v.refunds, sold: soldOf(k) }))
    .filter((v) => v.problems >= 2 && (!only || fold(v.name).startsWith(only)))
    .sort((a, b) => b.problems - a.problems);
  const m = rank(models, 'model', (k) => units.filter((u) => u.state === 'sold' && u.model && normModel(u.model) === k).length);
  const b = rank(brands, 'brand', (k) => units.filter((u) => u.state === 'sold' && fold(u.make) === k).length);
  const total = tickets.rows.length + returns.rows.length + web.rows.length;
  const missing = [];
  if (lost) missing.push(`${lost} calls or refunds could not be tied to a model`);
  if (money.rows[0].n) missing.push(`${money.rows[0].n} money-only refunds name no unit`);
  const rows = [...m.slice(0, 5), ...b.slice(0, m.length ? 3 : 8)];
  const worst = m[0] || b[0];
  return answer(
    worst ? `Worst is ${worst.name}: ${plural(worst.serviceCalls, 'service call')} and ${plural(worst.refunds, 'refund')} against ${worst.sold} sold.`
      : `No model or brand has two or more problems in ${total} calls and refunds on record.`,
    rows, { sample: total, missing, basis: 'A refund can be a change of mind, not a fault. Service calls never logged are not here.' });
}
const textHas = (s, model) => !!model && modelTokens(s).some((t) => modelsMatch(t, model));

// ── 8. What slow stock costs to keep ────────────────────────────────────────
async function spaceCost(units, input) {
  const today = torontoToday();
  const slowAt = positive(input.min_days) || 60;
  const { rows: costs } = await query(
    `SELECT amount, frequency, to_char(starts_on,'YYYY-MM-DD') AS starts_on, to_char(ends_on,'YYYY-MM-DD') AS ends_on
       FROM recurring_costs WHERE active = true AND lower(category) = 'rent' AND frequency <> 'once'`);
  const end = new Date(Date.parse(`${today}T12:00:00Z`) + 6 * 86400_000).toISOString().slice(0, 10);
  const weekly = sum(daysBetween(today, end).flatMap((d) => costs.map((c) => dailyShare(c, d))));
  const here = units.filter(onFloor);
  const dated = here.filter((u) => u.received);
  const slow = dated.map((u) => ({ u, days: dayDiff(u.received, today) })).filter((x) => x.days >= slowAt).sort((a, b) => b.days - a.days);
  const each = weekly > 0 && here.length ? weekly / here.length : null;
  const tied = sum(slow.map((x) => x.u.cost));
  const noCost = slow.filter((x) => x.u.cost == null).length;
  const missing = [];
  if (each == null) missing.push('no rent in the recurring cost list');
  if (here.length > dated.length) missing.push(`${here.length - dated.length} units have no received date and are not counted as slow`);
  if (noCost) missing.push(`${noCost} slow units have no cost, so more money is tied up than shown`);
  return answer(
    `${plural(slow.length, 'unit')} ${slow.length === 1 ? 'has' : 'have'} sat ${slowAt} days or more${each != null ? `, taking about ${$(each * slow.length)} of rent a week` : ''}, with at least ${$(tied)} of your money in them.`,
    slow.map((x) => ({ sku: x.u.sku, what: labelOf(x.u), days: x.days, cost: r0(x.u.cost), asking: r0(x.u.asking), rentSoFar: each == null ? null : r0(each * x.days / 7) })),
    { sample: here.length, rentPerWeek: weekly > 0 ? r0(weekly) : null, perUnitPerWeek: each == null ? null : Math.round(each * 100) / 100, missing,
      basis: 'Rent is split evenly over every unit on hand, whatever its size. Utilities and handling are not included.' });
}

// ── 9. Who is waiting for what ──────────────────────────────────────────────
async function wishlist(units) {
  await ensureBuyingSchema();
  const { rows: wishes } = await query(
    `SELECT id, who, contact, wants, max_price, to_char(created_at AT TIME ZONE 'America/Toronto','YYYY-MM-DD') AS asked
       FROM manager_wishlist WHERE closed_at IS NULL ORDER BY id`);
  if (!wishes.length) return answer('Nobody is on the wishlist.', []);
  const stock = units.filter((u) => u.state === 'unsold' && isSellableStatus(u.status)).map((u) => ({
    id: u.sku, description: u.description, model: u.model, status: u.status, u,
    search: `${u.make} ${u.model} ${u.category} ${u.description} ${u.sku}`.toLowerCase()
  }));
  const rows = wishes.map((w) => {
    const found = searchStockUnits(stock, w.wants, { limit: 40 });
    const max = positive(w.max_price);
    // A word nothing in stock has (a brand we do not hold) means no match, not a looser one.
    const matches = (found.ignored.length ? [] : found.units)
      .filter((s) => !max || (s.u.asking != null && s.u.asking <= max))
      .map((s) => ({ sku: s.id, what: labelOf(s.u), price: r0(s.u.asking), arrivedSinceAsked: !!s.u.received && s.u.received >= w.asked }))
      .sort((a, b) => Number(b.arrivedSinceAsked) - Number(a.arrivedSinceAsked));
    return { id: w.id, who: w.who, contact: w.contact, wants: w.wants, upTo: r0(max), asked: w.asked, matchCount: matches.length, matches: matches.slice(0, 3) };
  }).sort((a, b) => b.matchCount - a.matchCount);
  const hit = rows.filter((r) => r.matchCount).length;
  return answer(`${hit} of ${wishes.length} waiting ${wishes.length === 1 ? 'person has' : 'people have'} something in stock now. Nobody has been messaged.`,
    rows, { sample: wishes.length, basis: 'Matched on brand, type, size and model words against tested working units. A unit not yet graded or booked in is not seen.' });
}

// ── 10. Pairing singles into sets ───────────────────────────────────────────
const SLOT = (u) => {
  const c = u.category.toLowerCase();
  if (/washer.*dryer|combo|set|pair|laundry (center|tower)|washtower/.test(c)) return null;
  if (/dishwasher/.test(c)) return 'dishwasher';
  if (/washer/.test(c)) return 'washer';
  if (/dryer/.test(c)) return 'dryer';
  if (/hood|microwave/.test(c)) return null;
  if (/refrigerator|fridge/.test(c) && !/wine|beverage|bar|drawer/.test(c)) return 'fridge';
  if (/range|stove/.test(c)) return 'range';
  return null;
};

async function sets(units, input) {
  const [bundled, held, consigned] = await Promise.all([
    query('SELECT upper(trim(bi.sku)) AS sku FROM bundle_items bi JOIN bundles b ON b.id = bi.bundle_id WHERE b.active = true'),
    query('SELECT upper(trim(sku)) AS sku FROM reservations WHERE expires_at > now()'),
    query('SELECT upper(trim(sku)) AS sku FROM consignment_units WHERE paid_on IS NULL')
  ]);
  const out = new Set([...bundled.rows, ...held.rows].map((r) => r.sku));
  const consign = new Set(consigned.rows.map((r) => r.sku));
  const free = units.filter((u) => u.state === 'unsold' && isSellableStatus(u.status) && SLOT(u) && u.make && !out.has(u.key));
  const usable = free.filter((u) => u.cost != null && u.asking != null);
  const off = given(input.discount_pct) && Number(input.discount_pct) < 50 ? Number(input.discount_pct) : 5;
  const floorOf = (u) => (consign.has(u.key) || /^consignment/i.test(u.invoice)) ? consignmentFloor(u.cost, u.retail) : u.cost;
  const byBrand = new Map();
  for (const u of [...usable].sort((a, b) => String(a.received || '9').localeCompare(String(b.received || '9')))) {
    const k = fold(u.make);
    if (!byBrand.has(k)) byBrand.set(k, { washer: [], dryer: [], fridge: [], range: [], dishwasher: [] });
    byBrand.get(k)[SLOT(u)].push(u);
  }
  const made = [];
  for (const slots of byBrand.values()) {
    for (const [type, need] of [['laundry', ['washer', 'dryer']], ['kitchen', ['fridge', 'range', 'dishwasher']]]) {
      while (need.every((s) => slots[s].length)) {
        const members = need.map((s) => slots[s].shift());
        const separately = sum(members.map((u) => u.asking));
        // Never under the floors; if that leaves no saving, there is no set to offer.
        const price = Math.max(Math.round(separately * (1 - off / 100) / 10) * 10, Math.ceil((sum(members.map(floorOf)) + 1) / 10) * 10);
        if (price >= separately) continue;
        made.push({
          set: `${members[0].make} ${type}`, skus: members.map((u) => u.sku), separately: r0(separately), packagePrice: price,
          saving: r0(separately - price), overCost: r0(price - sum(members.map((u) => u.cost))),
          oldest: members.map((u) => u.received).filter(Boolean).sort()[0] || null
        });
      }
    }
  }
  made.sort((a, b) => String(a.oldest || '9').localeCompare(String(b.oldest || '9')));
  const skipped = free.length - usable.length;
  return answer(
    made.length ? `${plural(made.length, 'set')} can be made from singles, at about ${off}% off the separate prices. Nothing has been created.`
      : 'No same-brand washer and dryer, or fridge, range and dishwasher, can be priced as a set right now.',
    made, { sample: usable.length, missing: skipped ? [`${plural(skipped, 'single')} left out for want of a cost or a price`] : [],
      basis: 'Same brand only; colour and fit are not checked, so look before you advertise.' });
}

const RUN = {
  lot_scorecard: lotScorecard, bid_ceiling: bidCeiling, repair_or_scrap: repairOrScrap, harvest, days_to_sell: daysToSell,
  price_test: priceTestReport, problem_models: problemModels, space_cost: spaceCost, wishlist, sets
};

// ── Writing things down ─────────────────────────────────────────────────────
async function planRecord(input, ctx) {
  const a = input.action;
  await ensureBuyingSchema();
  const by = ctx.by || 'Manager (on the owner\'s instruction)';
  if (a === 'wish_add') {
    const who = text(input.who).slice(0, 100);
    const wants = text(input.wants).slice(0, 200);
    if (!who || !wants) throw new Plain('Who wants it, and what is it?');
    const max = positive(input.max_price);
    const line = `${who} wants ${wants}${max ? ` up to ${$(max)}` : ''}`;
    return {
      verb: `write down that ${line}`, line: `noted that ${line}`, detail: { who, wants, max },
      run: async () => {
        const { rows: dup } = await query('SELECT id FROM manager_wishlist WHERE closed_at IS NULL AND lower(who) = lower($1) AND lower(wants) = lower($2)', [who, wants]);
        if (dup.length) throw new Plain(`That is already on the wishlist as number ${dup[0].id}.`);
        await query('INSERT INTO manager_wishlist (who, contact, wants, max_price, created_by) VALUES ($1,$2,$3,$4,$5)',
          [who, text(input.contact).slice(0, 100) || null, wants, max, by]);
      }
    };
  }
  if (a === 'wish_close' || a === 'price_test_close') {
    const wish = a === 'wish_close';
    const table = wish ? 'manager_wishlist' : 'manager_price_tests';
    let id = Number(input.id) || null;
    if (!id && wish && text(input.who)) {
      const { rows } = await query('SELECT id, wants FROM manager_wishlist WHERE closed_at IS NULL AND lower(who) LIKE $1', [`%${text(input.who).toLowerCase()}%`]);
      if (rows.length > 1) throw new Plain(`More than one: ${rows.map((r) => `number ${r.id}, ${r.wants}`).join('; ')}. Which number?`);
      id = rows[0]?.id || null;
    }
    const { rows } = id ? await query(`SELECT * FROM ${table} WHERE id = $1 AND closed_at IS NULL`, [id]) : { rows: [] };
    if (!rows.length) throw new Plain(`I cannot find that open ${wish ? 'wishlist entry' : 'price test'}.`);
    const line = wish ? `${rows[0].who}'s request for ${rows[0].wants}` : `price test ${id}, ${rows[0].sku_a} against ${rows[0].sku_b}`;
    return {
      verb: `close ${line}`, line: `closed ${line}`, detail: { id },
      run: async () => { await query(`UPDATE ${table} SET closed_at = now() WHERE id = $1`, [id]); }
    };
  }
  if (a === 'price_test_start') {
    const units = await loadUnits(ctx);
    const pa = positive(input.price_a);
    const pb = positive(input.price_b);
    const find = (sku) => {
      const u = units.find((x) => x.key === up(sku));
      if (!u) throw new Plain(`${text(sku) || 'That SKU'} is not on the tracker.`);
      if (u.state !== 'unsold') throw new Plain(`${u.sku} is not available to test.`);
      return u;
    };
    const x = find(input.sku_a);
    const y = find(input.sku_b);
    if (x.key === y.key) throw new Plain('A test needs two different units.');
    if (!similar(x, y)) throw new Plain(`${labelOf(x)} and ${labelOf(y)} are not similar enough to compare.`);
    if (!pa || !pb || pa === pb) throw new Plain('Give me two different prices.');
    for (const [u, p] of [[x, pa], [y, pb]]) if (u.cost != null && p < u.cost) throw new Plain(`${$(p)} is under what ${u.sku} cost.`);
    const blind = [x, y].filter((u) => u.cost == null).map((u) => u.sku);
    const line = `price test: ${x.sku} at ${$(pa)} against ${y.sku} at ${$(pb)}`;
    return {
      verb: `record a ${line}. This does not change either price${blind.length ? `; I have no cost for ${blind.join(' or ')}` : ''}`,
      line: `recorded the ${line}. The prices on the site have not been changed`, detail: { a: x.sku, pa, b: y.sku, pb },
      run: async () => {
        const { rows } = await query('SELECT id FROM manager_price_tests WHERE closed_at IS NULL AND (upper(sku_a) = ANY($1) OR upper(sku_b) = ANY($1))', [[x.key, y.key]]);
        if (rows.length) throw new Plain(`One of those is already in open test ${rows[0].id}.`);
        await query('INSERT INTO manager_price_tests (sku_a, price_a, sku_b, price_b, created_by) VALUES ($1,$2,$3,$4,$5)', [x.sku, pa, y.sku, pb, by]);
      }
    };
  }
  throw new Plain('I do not know how to record that.');
}

const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('buying insight failed', e?.message || e);
  return { error: `I could not read the records for that (${e?.message || 'unknown error'}).` };
};

export async function readBackBUY(name, input = {}, ctx = {}) {
  if (name !== 'buying_record') return name;
  try { return (await planRecord(input, ctx)).verb; } catch (e) { return `record something that will not go through: ${failed(e).error}`; }
}

export async function runToolBUY(name, input = {}, ctx = {}, said) {
  try {
    if (name === 'buying_insight') {
      const report = RUN[input.report];
      if (!report) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      return { report: input.report, ...(await report(await loadUnits(ctx), input)) };
    }
    if (name === 'buying_record') {
      const plan = await planRecord(input, ctx);
      if (ctx.dry) return { ok: true, said: `I would ${plan.verb}` };
      await plan.run();
      await said?.(ctx.callId, ctx.dept, 'buying_record', plan.line, { action: input.action, ...plan.detail });
      return { ok: true, said: plan.line };
    }
    return { error: 'Unknown tool.' };
  } catch (e) { return failed(e); }
}
