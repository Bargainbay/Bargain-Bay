// Listings, the checkout check, sold-unit ads, ad sales, review drafts, photo asks, the
// weekly post and empty searches. No network: the website and the tracker are passed in.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import {
  TOOLS_WB, NAMES_WB, GATED_WB, JOBS_WB, PLANS_WB, runToolWB, readBackWB,
  priceProblems, draftReviewReply, cleanSearchTerm, recordEmptySearch
} from '../lib/manager-third-web.js';

suite('manager — website: listings, checkout, ads, reviews, posts, searches');

const log = [];
const said = async (...a) => { log.push(a); };
const ask = (report, input = {}, ctx = {}) => runToolWB('web_insight', { report, ...input }, ctx, said);
const count = async (table) => Number((await query(`SELECT COUNT(*) AS c FROM ${table}`)).rows[0].c);

const product = (sku, o = {}) => {
  const p = { make: 'LG', model: 'LRFCS2503S', category: 'Refrigerator', condition: 'Refurbished', price: 999.99, compare_at: 2000, cost: 400, active: true, sold_at: null, ...o };
  return query(
    `INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost, active, sold_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [sku, p.make, p.model, p.category, `${p.make} ${p.category}`, p.condition, p.price, p.compare_at, p.cost, p.active, p.sold_at]);
};

async function db(fn) {
  const { done } = await withTestDb();
  try {
    await product('WB1');
    await product('WB2', { model: 'NOPHOTO123', price: 2500 });
    await product('WB-SOLD', { sold_at: new Date() });
    log.length = 0;
    await fn();
  } finally { done(); }
}

const feed = (rows) => `id,title,availability\n${rows.map(([id, a]) => `${id},"A, fridge",${a}`).join('\n')}`;
const site = ({ broken = null, inStock = [['WB1', 'in stock']], sent = [] } = {}) => async (url, opts = {}) => {
  const path = new URL(url).pathname;
  sent.push({ path, method: opts.method || 'GET', body: opts.body || null });
  if (path === broken) return new Response('Internal Server Error', { status: 500 });
  if (path === '/feed') return new Response(feed(inStock));
  if (path === '/api/availability') return new Response('{"unavailable":[]}');
  if (path === '/api/coupon') return new Response('{"ok":true,"none":true}');
  if (path === '/api/delivery-quote') return new Response('{"ok":true,"verified":true}');
  if (path === '/api/checkout') return new Response('{"error":"Your cart is empty."}', { status: 400 });
  return new Response('<html>fine</html>');
};

test('two small tools, one gated; jobs go to office or owner only', () => {
  equal([...NAMES_WB], ['web_insight', 'web_record']);
  equal([...GATED_WB], ['web_record']);
  for (const t of TOOLS_WB) assert(t.description.length < 220, t.name);
  equal(Object.keys(JOBS_WB), Object.keys(PLANS_WB));
  for (const j of Object.values(JOBS_WB)) assert(j.audience !== 'customer');
  equal(JOBS_WB.wb_photo_asks.defaultOn, false);
  equal(JOBS_WB.wb_weekly_post.defaultOn, false);
});

test('wrong-looking prices are named; an ordinary one is not', () => {
  const u = (id, price, o = {}) => ({ id, make: 'LG', model: 'M1', condition: 'Refurbished', price, compareAt: 2000, costWas: 400, ...o });
  equal(priceProblems([u('ok', 999)]).length, 0);
  const bad = priceProblems([u('a', 2500, { model: 'x' }), u('b', 100, { model: 'y' }), u('c', 600), u('d', 1200), u('e', 0, { model: 'z' })]);
  equal(bad.map((r) => r.sku).sort(), ['a', 'b', 'd', 'e']);
});

test('listing check finds the placeholder picture and the price above retail', () => db(async () => {
  const r = await ask('listing_check');
  assert(r.noPhoto.some((x) => x.sku === 'WB2'), JSON.stringify(r));
  assert(r.prices.some((x) => x.sku === 'WB2'));
  assert(!r.prices.some((x) => x.sku === 'WB1'));
  const mail = await PLANS_WB.wb_price_check({});
  assert(mail[0].body.includes('WB2'));
}));

test('the checkout check sends nothing that could order, and says what is not proven', () => db(async () => {
  const sent = [];
  const r = await ask('checkout_check', {}, { fetcher: site({ sent }) });
  assert(/answered properly/.test(r.headline), r.headline);
  assert(r.notProven.length >= 3);
  equal(sent.filter((s) => s.path === '/api/checkout').map((s) => s.body), ['{}']);
  equal(await count('orders'), 0);
  equal(await count('reservations'), 0);
  equal((await PLANS_WB.wb_checkout({ fetcher: site() })).length, 0);
  const mail = await PLANS_WB.wb_checkout({ fetcher: site({ broken: '/checkout' }) });
  assert(mail[0].body.includes('checkout page'));
}));

test('the real order route refuses the empty post and writes nothing', () => db(async () => {
  const { POST } = await import('../app/api/checkout/route.js');
  const res = await POST(new Request('http://test/api/checkout', { method: 'POST', body: '{}' }));
  equal(res.status, 400);
  assert(/cart is empty/i.test((await res.json()).error));
  equal(await count('orders'), 0);
  equal(await count('reservations'), 0);
}));

test('an ad noted against a sold unit is listed; dry runs write nothing', () => db(async () => {
  const input = { action: 'ad_points_at', unit: 'https://bargainbay.ca/product/WB-SOLD', ad_name: 'Fridge ad' };
  const dry = await runToolWB('web_record', input, { dry: true }, said);
  assert(/I would write down/.test(dry.said), JSON.stringify(dry));
  assert(/already sold/.test(await readBackWB('web_record', input)));
  equal(log.length, 0);
  const none = await ask('sold_ads', {}, { fetcher: site() });
  assert(/no ads noted/.test(none.headline), none.headline);

  await runToolWB('web_record', input, {}, said);
  const r = await ask('sold_ads', {}, { fetcher: site() });
  assert(/Fridge ad \(WB-SOLD, sold\)/.test(r.headline), r.headline);
  assert(/feed is right/.test(r.headline));
  assert((await PLANS_WB.wb_sold_ads({ fetcher: site() }))[0].body.includes('Fridge ad'));

  const wrong = await ask('sold_ads', {}, { fetcher: site({ inStock: [['WB-SOLD', 'in stock']] }) });
  assert(/should not be: WB-SOLD/.test(wrong.headline), wrong.headline);
  const down = await ask('sold_ads', {}, { fetcher: site({ broken: '/feed' }) });
  assert(/could not read the product feed/.test(down.headline));

  await runToolWB('web_record', { action: 'ad_stopped', unit: 'WB-SOLD' }, {}, said);
  equal((await ask('sold_ads', {}, { fetcher: site() })).adsNoted, 0);
}));

test('ad sales count paid orders only and name what cannot be traced', () => db(async () => {
  await ask('ad_sales');
  const order = (status, total, source, campaign) => query(
    `INSERT INTO orders (email, name, delivery_method, status, subtotal, hst, total, source, utm_campaign)
     VALUES ('a@b.ca','A','pickup',$1,$2,0,$2,$3,$4)`, [status, total, source, campaign]);
  await order('confirmed', 500, 'Meta', 'fall-fridges');
  await order('pending_payment', 900, 'Meta', 'fall-fridges');
  await order('delivered', 300, 'Google', null);
  await order('delivered', 200, null, null);
  const r = await ask('ad_sales');
  equal(r.campaigns.map((c) => [c.campaign, c.revenue]), [['fall-fridges', 500]]);
  equal(r.channelOnly[0].channel, 'Google');
  equal(r.untraced[0].revenue, 200);
}));

test('review replies are drafts; with no review it says it cannot read them', async () => {
  assert(/cannot read/.test((await ask('review_reply')).headline));
  const r = await ask('review_reply', { text: 'Fridge arrived damaged', stars: 1, reviewer: 'Sam Smith' });
  equal(r.published, false);
  assert(r.draft.startsWith('Hi Sam,') && /sorry/.test(r.draft) && !/refund/i.test(r.draft), r.draft);
  assert(!draftReviewReply({ text: 'Great price and quick delivery', stars: 5 }).concern);
});

test('photo asks put the unit in a cart first and say views are not recorded', () => db(async () => {
  await query(`INSERT INTO cart_sessions (token, email, skus) VALUES ('t','a@b.ca', ARRAY['WB1'])`);
  const r = await ask('photo_asks');
  equal(r.rows[0].sku, 'WB1');
  assert(/views are not recorded/.test(r.basis));
}));

test('the weekly post is a draft from what arrived, with no banned words', () => db(async () => {
  const today = new Date().toISOString().slice(0, 10);
  const r = await ask('weekly_post', {}, { readTracker: async () => [{ sku: 'WB1', dateReceived: today }, { sku: 'WB2', dateReceived: '2020-01-01' }] });
  equal(r.published, false);
  assert(r.draft.includes('LRFCS2503S') && !r.draft.includes('NOPHOTO123'), r.draft);
  assert(!/one of a kind|christmas|\bAI\b/i.test(r.draft));
  const down = await ask('weekly_post', {}, { readTracker: async () => { throw new Error('nope'); } });
  assert(/No post written/.test(down.headline));
}));

test('empty searches keep words only and count them', () => db(async () => {
  for (const bad of ['bob@x.com', '647 555 1234', 'L1W 3T9', '12 Main Street', 'ab']) equal(cleanSearchTerm(bad), null);
  equal(cleanSearchTerm('  Wine   Fridge '), 'wine fridge');
  assert(/proves nothing/.test((await ask('empty_searches')).headline));
  await recordEmptySearch('Wine Fridge');
  await recordEmptySearch('wine fridge');
  await recordEmptySearch('me@home.ca');
  const r = await ask('empty_searches');
  equal(r.rows.map((x) => [x.term, x.times]), [['wine fridge', 2]]);
  equal(await count('site_search_misses'), 1);
}));
