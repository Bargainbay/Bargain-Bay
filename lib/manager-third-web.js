// The Manager and the website: listings that look wrong, a morning check of checkout,
// ads pointing at sold units, which ads produced paid sales, review reply drafts, which
// units to photograph, the weekly post, and searches that came up empty.
//
// TWO tools. `web_insight` only reads. `web_record` writes down that an ad points at a
// unit, or that the ad has been stopped, and nothing else.
// NOTHING HERE changes an ad account, publishes a post or a review reply, messages a
// customer, creates an order, reserves a unit or charges anything.
//
// The checkout check sends only requests that cannot write: page loads, availability,
// the promo preview, the delivery quote, and an EMPTY post to /api/checkout, which that
// route refuses ("Your cart is empty") before it touches the database. Never add a SKU
// to that post.
//
// lib/manager-auto-rules is meant to import JOBS_WB, so anything heavy is imported inside
// the function that needs it, and manager-auto / manager-auto-rules are never imported here.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import {
  SERVICE_EMAIL, CUSTOMER_SERVICE_EMAIL, SALES_PHONE, torontoToday, publicSku, productPath, modelUrl, urlModel, leadSourceLabel
} from './constants';
import { SITE_URL } from './site';

const REPORTS = ['listing_check', 'checkout_check', 'sold_ads', 'ad_sales', 'review_reply', 'photo_asks', 'weekly_post', 'empty_searches'];
const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description = '') => ({ type: 'string', description });
const numb = (description = '') => ({ type: 'number', description });

export const TOOLS_WB = [
  {
    name: 'web_insight',
    description: 'Read only, website: bad listings, does checkout work, ads on sold units, ads that made paid sales, draft a review reply, units to photograph, weekly post draft, empty searches.',
    input_schema: S({
      report: { type: 'string', enum: REPORTS },
      days: numb('ad_sales, empty_searches: how far back.'),
      text: str('review_reply: the review as pasted or read out.'),
      stars: numb('review_reply: its star rating.'),
      reviewer: str('review_reply: reviewer first name.'),
      links: str('sold_ads: product links or SKUs the ads point at.')
    }, ['report'])
  },
  {
    name: 'web_record',
    description: 'Write down that an ad points at one unit, or that the ad for a unit has been stopped. Does not touch the ad account. Runs after his yes.',
    input_schema: S({
      action: { type: 'string', enum: ['ad_points_at', 'ad_stopped'] },
      unit: str('SKU or product link.'), ad_name: str('What the ad is called.')
    }, ['action', 'unit'])
  }
];
export const NAMES_WB = new Set(TOOLS_WB.map((t) => t.name));
export const GATED_WB = new Set(['web_record']);

export const JOBS_WB = {
  wb_checkout: { label: 'Morning: checkout and shop pages are not answering properly', audience: 'owner', defaultOn: true, hours: [7, 11], cap: 1 },
  wb_sold_ads: { label: 'A sold unit still advertised (noted ad, or in stock on the feed)', audience: 'office', defaultOn: true, hours: [9, 20], cap: 1 },
  wb_price_check: { label: 'A live listing with a wrong-looking price', audience: 'office', defaultOn: true, hours: [9, 17], cap: 1 },
  wb_photo_asks: { label: 'Monday: photograph these units first', audience: 'office', defaultOn: false, hours: [9, 12], cap: 1, weekday: 'Mon' },
  wb_weekly_post: { label: 'Monday: draft post from new arrivals', audience: 'office', defaultOn: false, hours: [9, 12], cap: 1, weekday: 'Mon' }
};

// ── Small helpers ───────────────────────────────────────────────────────────
class Plain extends Error {}
const text = (v) => String(v ?? '').trim();
const up = (v) => text(v).toUpperCase();
const fold = (v) => text(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const n = (v) => Number(v) || 0;
const plural = (k, one, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const $ = (v) => `$${n(v).toLocaleString('en-CA', { maximumFractionDigits: 2 })}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const why = (e) => String(e?.message || e).slice(0, 150);
const days = (v, fallback) => Math.min(365, Math.max(1, Math.round(n(v)) || fallback));
const todayOf = (ctx) => torontoToday(ctx?.now || new Date());
const missingTable = (e) => /does not exist/i.test(e?.message || '');
const need = () => { if (!hasDb()) throw new Plain('The database is not connected.'); };

export async function ensureWebSchema() {
  await query(`CREATE TABLE IF NOT EXISTS manager_web_ads (
    id serial PRIMARY KEY, sku text NOT NULL, ad_name text, noted_by text,
    noted_at timestamptz NOT NULL DEFAULT now(), removed_at timestamptz)`);
  await query(`CREATE TABLE IF NOT EXISTS site_search_misses (
    day date NOT NULL, term text NOT NULL, hits int NOT NULL DEFAULT 1, PRIMARY KEY (day, term))`);
}

// Our own units that a shopper can buy today, with the public price. A failed read throws:
// an empty answer must never read as "nothing wrong".
async function liveUnits(ctx = {}) {
  need();
  const [{ getAll }, { unavailableSkus }, { setAsideSkus }, { decorate }] = await Promise.all([
    import('./inventory'), import('./reservations'), import('./rep-holds'), import('./pricing')
  ]);
  await query('SELECT 1 FROM reservations LIMIT 1');
  const all = ctx.units ? await ctx.units() : await getAll({ strict: true });
  const blocked = await unavailableSkus();
  const aside = await setAsideSkus();
  const raw = all.filter((u) => !blocked.has(u.id) && !aside.has(u.id) && !u.comingSoon);
  const cost = new Map(raw.map((u) => [u.id, n(u.cost)]));
  return (await decorate(raw, null)).map((u) => ({ ...u, costWas: cost.get(u.id) || 0 }));
}

const label = (u) => [u.make, u.model, u.category].filter(Boolean).join(' ') || u.id;

// ── 9. Listings with no photo or a wrong-looking price ──────────────────────
export function priceProblems(units = []) {
  const out = new Map();
  const add = (u, w) => out.set(u.id, [...(out.get(u.id) || []), w]);
  for (const u of units) {
    const price = n(u.price);
    const retail = n(u.compareAt);
    if (!(price > 0)) { add(u, 'no price'); continue; }
    if (retail > 0 && price > retail) add(u, `${$(price)} is above its retail of ${$(retail)}`);
    else if (retail > 0 && price < retail * 0.15) add(u, `${$(price)} is under 15% of its retail of ${$(retail)}`);
    if (n(u.costWas) > 0 && price < u.costWas) add(u, `${$(price)} is below what we paid`);
  }
  const groups = new Map();
  for (const u of units) {
    if (!fold(u.model) || !(n(u.price) > 0)) continue;
    const k = `${fold(u.make)}|${fold(u.model)}|${fold(u.condition)}`;
    groups.set(k, [...(groups.get(k) || []), u]);
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const low = g.reduce((a, b) => (n(b.price) < n(a.price) ? b : a));
    const high = g.reduce((a, b) => (n(b.price) > n(a.price) ? b : a));
    if (n(high.price) > n(low.price) * 1.5) add(high, `${$(high.price)} but ${low.id}, same model and condition, is ${$(low.price)}`);
  }
  return units.filter((u) => out.has(u.id)).map((u) => ({ sku: u.id, what: label(u), problem: out.get(u.id).join('; ') }));
}

async function listingCheck(input, ctx) {
  const units = await liveUnits(ctx);
  if (!units.length) throw new Plain('I see no units on sale, so there is nothing to check. Run the inventory sync if that is wrong.');
  const { hasRealImage } = await import('./images');
  const noPhoto = units.filter((u) => !hasRealImage(u)).map((u) => ({ sku: u.id, what: label(u) }));
  const prices = priceProblems(units);
  return {
    headline: !noPhoto.length && !prices.length
      ? `I checked ${plural(units.length, 'unit')} on sale: all have a picture and no price looks wrong.`
      : `Of ${plural(units.length, 'unit')} on sale, ${noPhoto.length} ${noPhoto.length === 1 ? 'has' : 'have'} no picture (and so cannot be advertised) and ${prices.length} ${prices.length === 1 ? 'has' : 'have'} a price to look at.`,
    noPhoto: noPhoto.slice(0, 10), noPhotoTotal: noPhoto.length,
    prices: prices.slice(0, 10), priceTotal: prices.length,
    basis: 'Our own stock only. A picture that is the wrong appliance is not detected. A tested unit with no price never reaches the website, so it is not here: the sync report lists those.'
  };
}

// ── 10. Does checkout work? ─────────────────────────────────────────────────
const NOT_PROVEN = [
  'that an order can actually be saved, the unit held and the invoice raised (nothing was ordered)',
  'that the order emails arrive or the e-transfer is received',
  'that the buttons work in a shopper\'s browser',
  'that the fraud checks are not turning real buyers away'
];

export async function checkCheckout(ctx = {}) {
  const base = String(ctx.baseUrl || SITE_URL).replace(/\/$/, '');
  const fetcher = ctx.fetcher || fetch;
  const call = async (path, body) => {
    const res = await fetcher(`${base}${path}`, {
      cache: 'no-store', signal: AbortSignal.timeout(20000),
      ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { method: 'GET' })
    });
    return { status: res.status, body: await res.text() };
  };
  const json = (r) => { try { return JSON.parse(r.body); } catch { return null; } };
  const checks = [];
  const run = async (what, path, body, judge) => {
    try {
      const r = await call(path, body);
      const bad = judge(r);
      checks.push({ what, ok: !bad, detail: bad || 'answered properly' });
    } catch (e) { checks.push({ what, ok: false, detail: `no answer (${why(e)})` }); }
  };
  const page = (r) => (r.status !== 200 ? `answered ${r.status}` : /Application error:|Internal Server Error/.test(r.body) ? 'shows an error page' : null);

  let sku = null;
  let skuUnit = null;
  const warnings = [];
  try {
    const units = await liveUnits(ctx);
    const { partnerOf } = await import('./set-only');
    skuUnit = units.find((u) => n(u.price) > 0 && !partnerOf(u.id)) || null;
    sku = skuUnit?.id || null;
    if (!sku) warnings.push('No unit is on sale to test with, so the product page and pricing were not checked');
  } catch (e) { checks.push({ what: 'reading stock from the database', ok: false, detail: why(e) }); }

  await run('home page', '/', null, page);
  await run('shop page', '/shop', null, page);
  await run('cart page', '/cart', null, page);
  await run('checkout page', '/checkout', null, page);
  if (sku) await run(`product page (${sku})`, skuUnit ? modelUrl(skuUnit) : productPath(sku), null, page);
  await run('availability check', `/api/availability?skus=${encodeURIComponent(sku || 'none')}`, null,
    (r) => (r.status === 200 && Array.isArray(json(r)?.unavailable) ? null : `answered ${r.status}`));
  if (sku) {
    await run('cart pricing', '/api/coupon', { auto: true, skus: [sku] },
      (r) => (r.status === 200 && json(r)?.ok === true ? null : `answered ${r.status} ${json(r)?.error || ''}`.trim()));
  }
  await run('delivery price', '/api/delivery-quote', { postal: 'L1W 3T9' }, (r) => {
    const d = json(r);
    if (r.status !== 200 || !d?.ok) return `answered ${r.status}`;
    if (d.verified === false) warnings.push('Delivery distance could not be looked up, so checkout is charging the nearest zone');
    return null;
  });
  // Empty on purpose: see the note at the top of this file.
  await run('order route (empty cart, refused as it should be)', '/api/checkout', {},
    (r) => (r.status === 400 && /cart is empty/i.test(json(r)?.error || '') ? null : `answered ${r.status} instead of refusing an empty cart`));

  let lastWebOrder = null;
  try {
    const { rows } = await query("SELECT max(created_at) AS at FROM orders WHERE lead_source = 'website'");
    if (rows[0]?.at) lastWebOrder = new Date(rows[0].at).toISOString().slice(0, 10);
  } catch { /* the column arrives with the first checkout */ }
  return { base, sku, checks, failed: checks.filter((c) => !c.ok), warnings, lastWebOrder };
}

async function checkoutCheck(input, ctx) {
  const r = await checkCheckout(ctx);
  return {
    headline: r.failed.length
      ? `Something is wrong: ${r.failed.map((c) => `${c.what} ${c.detail}`).join('; ')}.`
      : `The shop and checkout answered properly (${plural(r.checks.length, 'check')}). I did not place an order, so that part is not proven.`,
    rows: r.checks, warnings: r.warnings, notProven: NOT_PROVEN,
    lastWebsiteOrder: r.lastWebOrder || 'none on record'
  };
}

// ── 11. Ads pointing at sold units ──────────────────────────────────────────
// Where each unit stands. Reads throw; this never degrades to "available".
async function unitStates() {
  need();
  const [products, sold, held] = await Promise.all([
    query('SELECT sku, active, sold_at, make, model, category FROM products'),
    query(`SELECT DISTINCT oi.sku FROM order_items oi JOIN orders o ON o.id = oi.order_id
            WHERE o.status NOT IN ('cancelled','pending_payment','refunded') AND oi.sku IS NOT NULL AND oi.sku NOT LIKE 'VS-%'`),
    query('SELECT sku FROM reservations WHERE expires_at > now()')
  ]);
  const soldSet = new Set(sold.rows.map((r) => up(r.sku)));
  const heldSet = new Set(held.rows.map((r) => up(r.sku)));
  const map = new Map();
  for (const p of products.rows) {
    const k = up(p.sku);
    const state = p.sold_at || soldSet.has(k) ? 'sold' : p.active === false ? 'taken off the site' : heldSet.has(k) ? 'held' : 'on sale';
    map.set(k, { sku: p.sku, model: p.model, state, what: [p.make, p.model, p.category].filter(Boolean).join(' ') });
  }
  return map;
}
const gone = (s) => s === 'sold' || s === 'taken off the site';

function skuFrom(said, states) {
  const m = text(said).match(/[?&]unit=([^&#\s]+)/i) || text(said).match(/\/product\/([^/?#\s]+)/i);
  let want = text(said);
  if (m) { try { want = decodeURIComponent(m[1]); } catch { want = m[1]; } }
  const k = up(want);
  if (states.has(k)) return states.get(k);
  const all = [...states.values()];
  // A model-number address names no one unit: one still on sale if there is one.
  const same = all.filter((s) => up(urlModel({ id: s.sku, model: s.model })) === k);
  return all.find((s) => up(publicSku(s.sku)) === k) || same.find((s) => !gone(s.state)) || same[0] || null;
}

function csvRows(raw) {
  const rows = [];
  let row = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quoted) {
      if (ch !== '"') cur += ch;
      else if (raw[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (ch !== '\r') cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

export async function checkFeed(states, ctx = {}) {
  try {
    const res = await (ctx.fetcher || fetch)(`${String(ctx.baseUrl || SITE_URL).replace(/\/$/, '')}/feed`, { cache: 'no-store', signal: AbortSignal.timeout(40000) });
    if (!res.ok) throw new Error(`it answered ${res.status}`);
    const [head, ...rows] = csvRows(await res.text());
    const id = head?.indexOf('id') ?? -1;
    const av = head?.indexOf('availability') ?? -1;
    if (id < 0 || av < 0) throw new Error('it was not in the expected form');
    const wrong = [];
    let out = 0;
    for (const r of rows) {
      if (r[av] !== 'in stock') { out += 1; continue; }
      const s = states.get(up(r[id]));
      if (s && s.state !== 'on sale') wrong.push(s);
    }
    return { ok: true, rows: rows.length, outOfStock: out, wrong };
  } catch (e) { return { ok: false, error: why(e) }; }
}

async function notedAds() {
  try {
    const { rows } = await query('SELECT id, sku, ad_name, noted_at FROM manager_web_ads WHERE removed_at IS NULL ORDER BY noted_at');
    return rows;
  } catch (e) { if (missingTable(e)) return []; throw e; }
}

async function soldAds(input, ctx) {
  const states = await unitStates();
  const ads = await notedAds();
  const stop = ads.map((a) => ({ ...(states.get(up(a.sku)) || { sku: a.sku, state: 'not on the stock list', what: '' }), ad: a.ad_name || 'unnamed ad' }))
    .filter((s) => s.state !== 'on sale' && s.state !== 'held');
  const unread = [];
  const pasted = text(input.links).split(/[\s,]+/).filter(Boolean).slice(0, 30).map((l) => {
    const s = skuFrom(l, states);
    if (!s) { unread.push(l); return null; }
    return { sku: s.sku, what: s.what, state: s.state };
  }).filter(Boolean);
  stop.push(...pasted.filter((p) => gone(p.state)).map((p) => ({ ...p, ad: 'the link you gave me' })));
  const feed = await checkFeed(states, ctx);
  const feedLine = !feed.ok ? `I could not read the product feed (${feed.error}), so I have not checked it.`
    : feed.wrong.length ? `The product feed shows ${plural(feed.wrong.length, 'unit')} as in stock that should not be: ${feed.wrong.slice(0, 5).map((w) => w.sku).join(', ')}.`
      : `The product feed is right: no sold or held unit is marked in stock (${plural(feed.rows, 'row')}, ${feed.outOfStock} out of stock). Catalogue ads follow it when Meta next fetches it.`;
  return {
    headline: `${stop.length ? `Stop ${plural(stop.length, 'ad')} yourself, I cannot: ${stop.slice(0, 5).map((s) => `${s.ad} (${s.sku}, ${s.state})`).join('; ')}.` : ads.length || pasted.length ? 'None of the ads I know about points at a sold unit.' : 'I have no ads noted against units.'} ${feedLine}`,
    rows: stop.slice(0, 15), checkedLinks: pasted.slice(0, 15), notRecognised: unread,
    adsNoted: ads.length, feed: { ok: feed.ok, wrong: feed.wrong?.slice(0, 10) || [] },
    basis: 'I cannot see the ad accounts. A hand-made ad is only known if you tell me what it points at. A sold unit taken off the site leaves the feed altogether. Whether Meta or Google have fetched the feed is not checked.'
  };
}

// ── 12. Which ads produced paid sales ───────────────────────────────────────
const PAID = "o.status IN ('confirmed','ready','out_for_delivery','delivered')";
const NET = '(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0))';

async function adSales(input) {
  need();
  const { ensureAttributionColumns } = await import('./attribution');
  await ensureAttributionColumns();
  const back = days(input.days, 30);
  const since = `o.created_at >= now() - ($1 || ' days')::interval AND ${PAID}`;
  const { rows } = await query(
    `SELECT NULLIF(o.source,'') AS source, NULLIF(o.utm_campaign,'') AS campaign, o.lead_source,
            COUNT(*)::int AS orders, COALESCE(SUM(${NET}),0)::float AS revenue
       FROM orders o WHERE ${since} GROUP BY 1,2,3`, [String(back)]);
  const bucket = (filter, key) => {
    const m = new Map();
    for (const r of rows.filter(filter)) {
      const k = key(r);
      const b = m.get(k.join('|')) || { channel: k[0], campaign: k[1] || null, orders: 0, revenue: 0 };
      b.orders += r.orders; b.revenue = Math.round((b.revenue + n(r.revenue)) * 100) / 100;
      m.set(k.join('|'), b);
    }
    return [...m.values()].sort((a, b) => b.revenue - a.revenue);
  };
  const named = bucket((r) => r.campaign, (r) => [r.source || 'Unknown', r.campaign]);
  const channelOnly = bucket((r) => !r.campaign && r.source && r.source !== 'Direct', (r) => [r.source, '']);
  const untraced = bucket((r) => !r.campaign && (!r.source || r.source === 'Direct'),
    (r) => [r.source === 'Direct' ? 'Website, came direct' : `${leadSourceLabel(r.lead_source) || 'Not recorded'} (as staff typed it)`, '']);
  const missing = [];
  let spend = [];
  try {
    ({ rows: spend } = await query(
      `SELECT channel, campaign, SUM(amount)::float AS spent FROM ad_spend
        WHERE spent_on >= (current_date - $1::int) GROUP BY 1,2`, [back]));
    for (const row of named) {
      const hit = spend.filter((s) => s.campaign && fold(s.campaign) === fold(row.campaign));
      row.spent = hit.length ? Math.round(hit.reduce((a, s) => a + n(s.spent), 0) * 100) / 100 : null;
    }
  } catch (e) { missing.push(`Ad spend could not be read (${why(e)})`); }
  const total = (list) => list.reduce((a, r) => a + r.revenue, 0);
  const all = total(named) + total(channelOnly) + total(untraced);
  const spentTotal = spend.reduce((a, s) => a + n(s.spent), 0);
  return {
    headline: !rows.length ? `No paid sales in the last ${back} days.`
      : `Last ${back} days: ${named.length ? `${$(total(named))} of paid sales names a campaign, best ${named[0].campaign} at ${$(named[0].revenue)}` : 'no paid sale names a campaign'}. ${$(total(channelOnly))} came from a channel with no ad named, and ${$(total(untraced))} of ${$(all)} cannot be traced to anything.`,
    campaigns: named.slice(0, 8), channelOnly: channelOnly.slice(0, 6), untraced: untraced.slice(0, 8),
    adSpend: Math.round(spentTotal * 100) / 100, missing,
    basis: 'Paid orders only, before HST. A campaign is known only when the ad link carried utm_campaign and the buyer ordered on the website, within 30 days on the same device. Phone, walk-in, invoice and Marketplace sales carry no ad. "Meta" or "Google" with no campaign may be an ordinary post or search, not an ad.'
  };
}

// ── 13. A reply to a Google review, draft only ──────────────────────────────
const BAD = /\b(not|never|no one|nobody|broken|broke|damaged?|dent(ed)?|late|rude|refund|scam|worst|terrible|awful|bad|poor|disappoint\w*|problem|issue|waiting|still|didn'?t|doesn'?t|won'?t|wrong|leak\w*|stopped)\b/i;

export function draftReviewReply({ text: review, stars, reviewer } = {}) {
  const said = text(review);
  const s = n(stars) >= 1 && n(stars) <= 5 ? Math.round(n(stars)) : null;
  const first = text(reviewer).split(/\s+/)[0].replace(/[^\p{L}'-]/gu, '');
  const hi = first ? `Hi ${first}, ` : '';
  const concern = s != null ? s <= 3 : BAD.test(said);
  const about = [
    [/deliver|driver|install/i, 'the delivery'], [/price|deal|saving|afford|cheap/i, 'the price'],
    [/staff|team|service|helpful|friendly/i, 'our team'], [/fridge|refrigerator/i, 'your fridge'],
    [/washer|dryer|laundry/i, 'your laundry pair'], [/stove|range|oven/i, 'your stove'], [/dishwasher/i, 'your dishwasher']
  ].filter(([re]) => re.test(said)).map(([, w]) => w).slice(0, 2);
  const body = concern
    ? `${hi}thank you for telling us, and we are sorry to hear you were not happy. We want to look at what happened. Please email ${CUSTOMER_SERVICE_EMAIL} or call ${SALES_PHONE} with your name or order number so we can follow up with you directly.`
    : `${hi}thank you for the review. ${about.length ? `We are glad to hear about ${about.join(' and ')}.` : 'We are glad you chose us.'} Enjoy, and call us at ${SALES_PHONE} if you need anything.`;
  return { concern, reply: body.replace(/^./, (c) => c.toUpperCase()) };
}

async function reviewReply(input) {
  if (!text(input.text) && !(n(input.stars) >= 1)) {
    return { headline: 'I cannot read our Google reviews from here. Paste or read me the review and its stars, and I will draft a reply.', published: false };
  }
  const d = draftReviewReply(input);
  return {
    headline: `${d.concern ? 'This one is a complaint: look into it before posting. ' : ''}Draft reply below. Nothing has been posted.`,
    draft: d.reply, published: false,
    basis: 'Written from the words you gave me; I cannot read or post Google reviews. No refund or fault is admitted in the draft.'
  };
}

// ── 14. Which units to photograph ───────────────────────────────────────────
async function interest() {
  const m = new Map();
  const missing = [];
  const add = (rows, key) => {
    for (const r of rows) {
      const cur = m.get(up(r.sku)) || { carts: 0, quotes: 0 };
      cur[key] = n(r.c);
      m.set(up(r.sku), cur);
    }
  };
  try {
    add((await query(`SELECT s AS sku, COUNT(*) AS c FROM cart_sessions, unnest(skus) AS s WHERE updated_at >= now() - interval '30 days' GROUP BY 1`)).rows, 'carts');
  } catch (e) { missing.push(`Carts could not be read (${why(e)})`); }
  try {
    add((await query(`SELECT i.sku, COUNT(DISTINCT q.id) AS c FROM quote_items i JOIN quotes q ON q.id = i.quote_id
                       WHERE q.created_at >= now() - interval '60 days' AND i.sku IS NOT NULL GROUP BY 1`)).rows, 'quotes');
  } catch (e) { missing.push(`Quotes could not be read (${why(e)})`); }
  return { m, missing };
}

async function photoAsks(input, ctx) {
  need();
  const queue = ctx.photoQueue ? await ctx.photoQueue() : await (await import('./photo-queue')).unitsNeedingPhotos();
  const { m, missing } = await interest();
  const prices = new Map((await query('SELECT sku, price FROM products WHERE active = true')).rows.map((r) => [up(r.sku), n(r.price)]));
  const rows = queue.units.map((u) => {
    const i = m.get(up(u.sku)) || { carts: 0, quotes: 0 };
    return { sku: u.sku, what: [u.make, u.model, u.category].filter(Boolean).join(' '), spot: u.spot, carts: i.carts || 0, quotes: i.quotes || 0, price: prices.get(up(u.sku)) || 0 };
  }).sort((a, b) => (b.carts + b.quotes) - (a.carts + a.quotes) || b.price - a.price).slice(0, 8);
  return {
    headline: !queue.units.length ? 'Every unit on sale has a photo of the actual machine.'
      : `${plural(queue.units.length, 'unit')} on sale ${queue.units.length === 1 ? 'has' : 'have'} no real photo. Start with ${rows.slice(0, 3).map((r) => `${r.sku}${r.spot ? ` at ${r.spot}` : ''}`).join(', ')}.`,
    rows, total: queue.units.length, missing,
    basis: 'Page views are not recorded, so this is ordered by carts with a name on them (30 days) and quotes (60 days), then by price.'
  };
}

// ── 15. The weekly post ─────────────────────────────────────────────────────
const clean = (s) => String(s || '')
  .replace(/\bone[\s-]+of[\s-]+a[\s-]+kind\b[,:]?\s*/gi, '').replace(/\bchristmas pricing\b/gi, 'holiday season pricing').replace(/[ \t]{2,}/g, ' ');

async function weeklyPost(input, ctx) {
  const units = await liveUnits(ctx);
  const back = days(input.days, 7);
  const missing = [];
  let fresh = [];
  try {
    const sheets = await import('./sheets');
    if (!ctx.readTracker && !sheets.sheetsConfigured()) throw new Error('it is not connected');
    const rows = await (ctx.readTracker || sheets.readTrackerRows)();
    const { ageDays } = await import('./manager-policy');
    const at = (ctx.now || new Date()).getTime();
    const recent = new Set(rows.filter((r) => { const a = ageDays(r.dateReceived, at); return a != null && a >= 0 && a <= back; }).map((r) => up(r.sku)));
    fresh = units.filter((u) => recent.has(up(u.id)) && n(u.price) > 0);
  } catch (e) {
    return { headline: `I could not read the tracker (${why(e)}), so I do not know what arrived this week. No post written.`, published: false };
  }
  if (!fresh.length) return { headline: `Nothing received in the last ${back} days is on sale yet, so there is no new-arrivals post.`, published: false, missing };
  const { groupByModel } = await import('./group-units');
  const { listedWarrantyMonths, warrantyPhrase } = await import('./specs');
  const { hasRealImage } = await import('./images');
  const groups = groupByModel(fresh).sort((a, b) => a.minPrice - b.minPrice).slice(0, 6);
  const lines = groups.map((g) => {
    const u = g.rep;
    return `- ${[u.make, u.category].filter(Boolean).join(' ')} (${u.model || u.id}), ${u.condition || 'tested'}, ${g.count > 1 ? `from ${$(g.minPrice)}, ${g.count} available` : $(g.minPrice)}, ${warrantyPhrase(listedWarrantyMonths(u))}\n  ${SITE_URL}${modelUrl(u)}`;
  });
  const post = clean([
    'New this week at Bargain Bay',
    lines.join('\n'),
    `Prices plus HST. Pickup in Pickering or delivery across the GTA. Call or text ${SALES_PHONE}.`
  ].join('\n\n'));
  const noPhoto = groups.filter((g) => !hasRealImage(g.rep)).map((g) => g.rep.id);
  if (noPhoto.length) missing.push(`No picture yet for ${noPhoto.join(', ')}`);
  return {
    headline: `Draft post with ${plural(groups.length, 'new model')}, cheapest first. Nothing has been published.`,
    draft: post, published: false, missing,
    basis: '"New" is the date received on the tracker. Check the prices again on the day you post.'
  };
}

// ── 16. Searches that came up empty ─────────────────────────────────────────
const MAX_TERMS_A_DAY = 300;

// The words only, or null when it should not be kept. Anything that looks like an email,
// phone number, postal code or street address is refused outright.
export function cleanSearchTerm(raw) {
  const t = text(raw).toLowerCase().replace(/\s+/g, ' ');
  if (t.length < 3 || t.length > 60) return null;
  if (/@|https?:|www\./.test(t)) return null;
  if (/\d(?:[\s().+-]*\d){6,}/.test(t)) return null;
  if (/\b[a-z]\d[a-z] ?\d[a-z]\d\b/.test(t)) return null;
  if (/\b\d+\s+[a-z'. ]+\b(st|street|rd|road|ave|avenue|drive|dr|cres|crescent|court|blvd|lane|way)\b/.test(t)) return null;
  if (!/^[a-z0-9 .'"/&+-]+$/.test(t)) return null;
  return t;
}

export async function recordEmptySearch(raw, { now = new Date() } = {}) {
  const term = cleanSearchTerm(raw);
  if (!term || !hasDb()) return { recorded: false };
  try {
    await ensureWebSchema();
    const day = torontoToday(now);
    const { rows } = await query(
      `INSERT INTO site_search_misses (day, term)
       SELECT $1::date, $2::text
        WHERE EXISTS (SELECT 1 FROM site_search_misses WHERE day = $1::date AND term = $2::text)
           OR (SELECT COUNT(*) FROM site_search_misses WHERE day = $1::date) < $3::int
       ON CONFLICT (day, term) DO UPDATE SET hits = site_search_misses.hits + 1
       RETURNING hits`, [day, term, MAX_TERMS_A_DAY]);
    return { recorded: rows.length > 0 };
  } catch (e) {
    console.error('empty search not recorded', e?.message || e);
    return { recorded: false };
  }
}

async function emptySearches(input, ctx) {
  need();
  const back = days(input.days, 30);
  let found = [];
  try {
    ({ rows: found } = await query(
      `SELECT term, SUM(hits)::int AS times, MAX(day)::text AS last FROM site_search_misses
        WHERE day >= ($1::date - $2::int) GROUP BY term ORDER BY times DESC, last DESC LIMIT 15`, [todayOf(ctx), back]));
  } catch (e) { if (!missingTable(e)) throw e; }
  if (!found.length) {
    return { headline: `No empty searches are on record for the last ${back} days. If the website hook has not been added, nothing is being recorded, so this proves nothing.`, rows: [] };
  }
  const missing = [];
  try {
    const units = await liveUnits(ctx);
    const { unitKeywords } = await import('./keywords');
    const { specFor } = await import('./model-specs');
    const { matchesQuery } = await import('./search-terms');
    const kw = units.map((u) => unitKeywords(u, specFor(u)));
    for (const r of found) r.inStockNow = kw.filter((k) => matchesQuery(k, r.term)).length;
  } catch (e) { missing.push(`I could not compare with stock (${why(e)})`); }
  return {
    headline: `Searched and not found: ${found.slice(0, 4).map((r) => `"${r.term}" ${plural(r.times, 'time')}`).join(', ')}.`,
    rows: found, missing, basis: 'Shop search only, counted by day with nothing about who searched. Chat, phone and Google searches are not included.'
  };
}

// ── Recording what an ad points at ──────────────────────────────────────────
async function planRecord(input, ctx) {
  const states = await unitStates();
  const u = skuFrom(input.unit, states);
  if (!u) throw new Plain(`I cannot find ${text(input.unit) || 'that unit'} on the stock list. Give me the SKU or the product link.`);
  const name = text(input.ad_name).slice(0, 120);
  const mine = (await notedAds()).filter((a) => up(a.sku) === up(u.sku) && (!name || fold(a.ad_name) === fold(name)));
  if (input.action === 'ad_points_at') {
    const what = `${name ? `the ad "${name}"` : 'an ad'} points at ${u.sku}${gone(u.state) ? `, which is already ${u.state}, so stop that ad now` : ''}`;
    return {
      verb: `write down that ${what}`, line: `noted that ${what}`, detail: { sku: u.sku, ad: name || null },
      run: async () => {
        await ensureWebSchema();
        if (mine.some((a) => fold(a.ad_name) === fold(name))) return;
        await query('INSERT INTO manager_web_ads (sku, ad_name, noted_by) VALUES ($1,$2,$3)',
          [u.sku, name || null, ctx.by || ctx.caller || 'Manager (on the owner\'s instruction)']);
      }
    };
  }
  if (input.action === 'ad_stopped') {
    if (!mine.length) throw new Plain(`I have no ad noted against ${u.sku}.`);
    const what = `${plural(mine.length, 'ad')} for ${u.sku} ${mine.length === 1 ? 'is' : 'are'} stopped`;
    return {
      verb: `write down that ${what}. This does not stop anything in the ad account`, line: `noted that ${what}`, detail: { sku: u.sku, ids: mine.map((a) => a.id) },
      run: () => query('UPDATE manager_web_ads SET removed_at = now() WHERE id = ANY($1::int[])', [mine.map((a) => a.id)])
    };
  }
  throw new Plain('I do not know how to record that.');
}

// ── Scheduled messages ──────────────────────────────────────────────────────
const mark = (key) => createHash('sha1').update(String(key)).digest('base64url').slice(0, 10);

// Each problem once: a message's ref lists the problems in it.
async function onceEach(job, problems, subject, intro, link) {
  let done = new Set();
  try {
    const { rows } = await query('SELECT ref FROM manager_auto_sends WHERE job = $1', [job]);
    done = new Set(rows.flatMap((r) => String(r.ref).split('.')));
  } catch (e) { if (!missingTable(e)) throw e; }
  const take = problems.filter((p) => !done.has(mark(p.key))).slice(0, 60);
  if (!take.length) return [];
  const title = subject(take.length);
  return [{
    ref: take.map((p) => mark(p.key)).join('.'), channel: 'email', to: SERVICE_EMAIL, subject: title, label: title,
    body: take.map((p) => p.line).join('\n'),
    html: `<p>${esc(intro)}</p><ul>${take.map((p) => `<li>${esc(p.line).replace(/\n/g, '<br>')}</li>`).join('')}</ul><p><a href="${SITE_URL}${link}">Open it</a></p>`
  }];
}

async function jobCheckout(ctx = {}) {
  const r = await checkCheckout(ctx);
  const day = todayOf(ctx);
  return onceEach('wb_checkout', r.failed.map((c) => ({ key: `${day}:${c.what}`, line: `${c.what}: ${c.detail}` })),
    (k) => `Checkout check: ${plural(k, 'problem')} this morning`,
    'Try buying on the website. No order was placed by this check.', '/shop');
}

async function jobSoldAds(ctx = {}) {
  const states = await unitStates();
  const problems = (await notedAds()).map((a) => ({ a, s: states.get(up(a.sku)) })).filter((x) => !x.s || gone(x.s.state))
    .map(({ a, s }) => ({ key: `ad:${a.id}`, line: `Stop ${a.ad_name || 'the ad'}: ${a.sku} is ${s?.state || 'not on the stock list'}` }));
  const feed = await checkFeed(states, ctx);
  if (!feed.ok) problems.push({ key: `feed:${todayOf(ctx)}`, line: `The product feed could not be read: ${feed.error}` });
  // A checkout hold taken between the two reads would look wrong for a moment: only sold units alert.
  else problems.push(...feed.wrong.filter((w) => gone(w.state)).map((w) => ({ key: `feed:${w.sku}`, line: `The product feed still shows ${w.sku} (${w.state}) as in stock` })));
  return onceEach('wb_sold_ads', problems, (k) => `Ads on sold units: ${plural(k, 'thing')} to fix`,
    'The Manager cannot change an ad account. Stop these by hand, then tell it.', '/admin/marketing');
}

async function jobPrices(ctx = {}) {
  const rows = priceProblems(await liveUnits(ctx));
  return onceEach('wb_price_check', rows.map((r) => ({ key: `${r.sku}:${r.problem}`, line: `${r.sku} ${r.what}: ${r.problem}` })),
    (k) => `${plural(k, 'listing')} with a price to check`, 'Fix at the tracker row, then sync.', '/shop');
}

async function jobPhotos(ctx = {}) {
  const r = await photoAsks({}, ctx);
  const day = todayOf(ctx);
  return onceEach('wb_photo_asks', r.rows.map((x) => ({ key: `${day}:${x.sku}`, line: `${x.sku} ${x.what}${x.spot ? `, at ${x.spot}` : ''}` })),
    (k) => `Please photograph these ${k} units`, r.basis, '/admin/photos');
}

async function jobPost(ctx = {}) {
  const r = await weeklyPost({}, ctx);
  if (!r.draft) return [];
  return onceEach('wb_weekly_post', [{ key: `post:${todayOf(ctx)}`, line: r.draft }],
    () => 'Draft post: new this week', 'A draft only. Check it, then post it yourself.', '/admin/fb-listings');
}

export const PLANS_WB = {
  wb_checkout: jobCheckout, wb_sold_ads: jobSoldAds, wb_price_check: jobPrices, wb_photo_asks: jobPhotos, wb_weekly_post: jobPost
};

// ── Tools ───────────────────────────────────────────────────────────────────
const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('web insight failed', e?.message || e);
  return { error: `I could not read the records for that (${why(e)}).` };
};

const RUN = {
  listing_check: listingCheck, checkout_check: checkoutCheck, sold_ads: soldAds, ad_sales: adSales,
  review_reply: reviewReply, photo_asks: photoAsks, weekly_post: weeklyPost, empty_searches: emptySearches
};

export async function readBackWB(name, input = {}, ctx = {}) {
  if (name !== 'web_record') return name;
  try { return (await planRecord(input, ctx)).verb; } catch (e) { return `record something that will not go through: ${failed(e).error}`; }
}

export async function runToolWB(name, input = {}, ctx = {}, said) {
  try {
    if (name === 'web_insight') {
      const report = RUN[input.report];
      if (!report) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      return { report: input.report, ...(await report(input, ctx)) };
    }
    if (name === 'web_record') {
      const plan = await planRecord(input, ctx);
      if (ctx.dry) return { ok: true, said: `I would ${plan.verb}` };
      await plan.run();
      await said?.(ctx.callId, ctx.dept, 'web_record', plan.line, plan.detail);
      return { ok: true, said: plan.line };
    }
    return { error: 'Unknown tool.' };
  } catch (e) { return failed(e); }
}
