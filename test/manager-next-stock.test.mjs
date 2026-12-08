// Lot lists, sticker photos, listing drafts, recalls, put-away, counts and what to
// refurbish first. No network: the tracker, Health Canada, mail and AI are passed in.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { moveUnits, countSpot } from '../lib/locations.js';
import {
  TOOLS_ST, NAMES_ST, GATED_ST, JOBS_ST, PLANS_ST, runToolST, readBackST, parseLotList, identifyStickerPhoto, RECALL_FEED
} from '../lib/manager-next-stock.js';

suite('manager — stock: lots, recalls, put away, counts');

const ago = (days) => new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
const row = (sku, o = {}) => ({
  sku, row: 1, lot: 'L-1', category: 'Refrigerator', make: 'LG', model: 'LRFCS2503S', description: 'LG 36" fridge',
  serial: `SER${sku}`, vendor: 'SecondShop', invoice: 'PS-1', dateReceived: ago(100), retail: '$2,000', condition: 'Refurbished',
  status: 'Tested Working', cost: '400', partsCost: '', totalCost: '450', price: '1000', notes: '', soldPrice: '', dateSold: '', ...o
});
const sold = (sku, price, days) => row(sku, { status: 'Sold', soldPrice: String(price), dateSold: ago(days) });
const ROWS = [
  sold('A1', 900, 90), sold('A2', 1000, 80), sold('A3', 1100, 70),
  row('A4', { description: 'One of a kind LG 36" fridge' }),
  row('R1', { status: 'Not Working', price: '', condition: '' }),
  row('U1', { status: 'Untested', category: 'Washer', make: 'Samsung', model: 'WA50R5400AV', description: 'Samsung washer', price: '', condition: '' }),
  row('P1', { status: 'Waiting for Parts', category: 'Range', make: 'Bosch', model: 'HEI8056U', description: 'Bosch range', price: '800' })
];

const log = [];
const said = async (...a) => { log.push(a); };
const ctx = (extra = {}) => ({ readTracker: async () => ROWS, callId: 1, dept: 'gm', ...extra });
const ask = (report, input = {}, extra = {}) => runToolST('stock_insight', { report, ...input }, ctx(extra), said);

const NOTICE = {
  NID: '90001', Title: 'Samsung Top-Load Washers recalled due to fire hazard', Product: 'Samsung washers', Organization: 'Consumer product safety',
  Category: 'Appliances', URL: 'https://recalls-rappels.canada.ca/en/alert-recall/x', 'Last updated': '2026-01-01'
};
const FRIDGE = { ...NOTICE, NID: '90002', Title: 'LG Refrigerators recalled', Product: 'LG refrigerators', URL: 'https://recalls-rappels.canada.ca/en/alert-recall/y' };
const OTHER = { ...NOTICE, NID: '90003', Title: 'Samsung Dishwashers recalled', Product: 'Samsung dishwashers' };
const canada = (pages = {}) => async (url) => {
  if (url === RECALL_FEED) return new Response(JSON.stringify([NOTICE, FRIDGE, OTHER]));
  if (url in pages) return new Response(pages[url]);
  return new Response('', { status: 500 });
};
const down = async () => { throw new Error('fetch failed'); };
const PAGES = { [NOTICE.URL]: '<table><td>WA50R5400AV/US</td></table>', [FRIDGE.URL]: '<p>Model LFXS28566</p>' };

// lib/locations seeds its spots once per process, so each test database gets its own.
const SPOTS = [['L1-1', 'rack', 'left', 1], ['V1', 'lane', 'front', null], ['V2', 'lane', 'front', null], ['RECEIVING', 'zone', 'zone', null]];
async function db(fn) {
  const { done } = await withTestDb();
  try {
    for (const [i, s] of SPOTS.entries()) {
      await query('INSERT INTO warehouse_locations (code, kind, area, level, sort) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code) DO NOTHING', [...s, i]);
    }
    log.length = 0;
    await fn();
  } finally { done(); }
}

test('two small tools, one gated, one weekly job', () => {
  equal(TOOLS_ST.length, 2);
  equal([...NAMES_ST], ['stock_insight', 'stock_record']);
  equal([...GATED_ST], ['stock_record']);
  for (const t of TOOLS_ST) assert(t.description.length < 220, t.name);
  equal(Object.keys(JOBS_ST), Object.keys(PLANS_ST));
  assert(JOBS_ST.recall_check.audience !== 'customer');
});

test('a pasted list is read with and without a heading row', () => {
  const t = parseLotList('Brand,Model,Qty,Price,MSRP\nLG,LRFCS2503S,2,$200,"$2,000"');
  equal(t, [{ model: 'LRFCS2503S', make: 'LG', category: '', qty: 2, retail: 2000, price: 200 }]);
  const f = parseLotList('2x LG fridge LRFCS2503S $250 retail $2000\nSamsung washer WA50R5400AV $100 $900\nthank you');
  equal([f.length, f[0].qty, f[0].price, f[0].retail, f[1].price, f[1].unclear], [2, 2, 250, 2000, null, true]);
});

test('buy, pass or cannot say, line by line, past eight lines', () => db(async () => {
  const lines = ['LG LRFCS2503S $100', 'LG LRFCS2503S $5000', 'Maytag dishwasher MDB4949SKZ $50', 'LG LRFCS2503S',
    ...Array(7).fill('LG LRFCS2503S $100')].join('\n');
  const r = await ask('lot_list', { text: lines, margin_pct: 30 });
  equal(r.rows.length, 11);
  equal(r.rows.slice(0, 4).map((x) => x.verdict), ['buy', 'pass', 'cannot say', 'no price given']);
  assert(/buy 8, pass 1, cannot say 1/.test(r.headline), r.headline);
}));

test('an emailed list goes through the invoice reader; two emails is a question', () => db(async () => {
  const email = { id: 'm1', from: 'a@b.ca', subject: 'Lot', attachments: [{ attachmentId: 'x', filename: 'lot.pdf', mimeType: 'application/pdf' }] };
  const deps = {
    listEmails: async () => ({ emails: [email] }), getAttachment: async () => ({ base64: 'AA' }),
    extract: async () => ({ items: [{ make: 'LG', model: 'LRFCS2503S', category: 'Refrigerator', qty: 1, cost: 100 }] })
  };
  const r = await ask('lot_list', { email: 'lot', margin_pct: 30 }, deps);
  equal([r.rows[0].verdict, r.source], ['buy', 'lot.pdf from a@b.ca']);
  assert(/Which one/.test((await ask('lot_list', { email: 'lot' }, { ...deps, listEmails: async () => ({ emails: [email, email] }) })).error));
}));

test('a sticker is not read by phone; an uploaded one is matched on serial', async () => {
  assert(/over the phone/.test((await ask('sticker')).headline));
  const r = await identifyStickerPhoto({ base64: 'AA', mediaType: 'image/jpeg' },
    ctx({ extract: async () => ({ items: [{ make: 'lg', model: 'LRFCS2503S', serial: 'SERA4', category: 'Refrigerator' }] }) }));
  equal(r.rows, [{ sku: 'A4', status: 'Tested Working', matchedOn: 'serial' }]);
});

test('a listing is a draft, never says one of a kind, never claims an untested unit works', () => db(async () => {
  const r = await ask('listing', { unit: 'A4' });
  assert(r.published === false && !/one of a kind/i.test(r.draft.title + r.draft.text), r.draft.text);
  assert(/3-month warranty/i.test(r.draft.text) && /\$1,000 plus HST/.test(r.draft.text), r.draft.text);
  assert(!/450|400|SecondShop/.test(r.draft.text), 'cost or vendor leaked');
  const u = await ask('listing', { unit: 'U1' });
  assert(!/tested|warranty/i.test(u.draft.text) && u.missing.some((m) => /Do not post/.test(m)), u.draft.text);
  assert(/is sold/.test((await ask('listing', { unit: 'A1' })).error));
}));

test('recalls: a listed model, a possible one, and the wrong type left alone', () => db(async () => {
  const r = await ask('recalls', {}, { fetcher: canada(PAGES) });
  equal(r.rows.map((x) => [x.sku, x.level, x.notice]), [['U1', 'listed', '90001'], ['A4', 'possible', '90002'], ['R1', 'possible', '90002']]);
  const unopened = await ask('recalls', { unit: 'U1' }, { fetcher: canada({}) });
  assert(/could not open/.test(unopened.rows[0].why), JSON.stringify(unopened.rows));
}));

test('a failed fetch is could not check, never no recall', () => db(async () => {
  for (const fetcher of [down, async () => new Response('', { status: 503 }), async () => new Response('[]')]) {
    const r = await ask('recalls', {}, { fetcher });
    assert(r.checked === false && /could not check/.test(r.headline) && /NOT mean/.test(r.headline), r.headline);
  }
  const [m] = await PLANS_ST.recall_check(ctx({ fetcher: down }));
  assert(/could not check/.test(m.subject) && /not checked/.test(m.body), m.body);
}));

test('the weekly job reports each match once, and a cleared one drops out', () => db(async () => {
  const deps = ctx({ fetcher: canada(PAGES) });
  const [first] = await PLANS_ST.recall_check(deps);
  assert(/MODEL LISTED: U1/.test(first.body) && /Possible: A4/.test(first.body), first.body);
  await query('CREATE TABLE IF NOT EXISTS manager_auto_sends (job text, ref text)');
  await query('INSERT INTO manager_auto_sends (job, ref) VALUES ($1,$2)', ['recall_check', first.ref]);
  equal(await PLANS_ST.recall_check(deps), []);

  const input = { action: 'recall_cleared', unit: 'A4', notice: '90002' };
  assert(/A4 is not affected/.test(await readBackST('stock_record', input, deps)));
  const dry = await runToolST('stock_record', input, { ...deps, dry: true }, said);
  assert(dry.said.startsWith('I would'), JSON.stringify(dry));
  equal([(await query('SELECT count(*)::int AS n FROM manager_recall_reviews')).rows[0].n, log.length], [0, 0]);
  assert((await runToolST('stock_record', input, deps, said)).ok);
  equal(log.length, 1);
  equal((await ask('recalls', {}, { fetcher: canada(PAGES) })).rows.map((x) => x.sku), ['U1', 'R1']);
}));

test('put away by what the unit is waiting for, and nothing is moved', () => db(async () => {
  const r = await ask('put_away');
  const by = Object.fromEntries(r.rows.map((x) => [x.sku, x]));
  equal(by.U1.goTo, 'RECEIVING');
  assert(/^[LBR]\d/.test(by.P1.goTo) && /^[LBR]\d/.test(by.R1.goTo) && /^[VH]\d/.test(by.A4.goTo), JSON.stringify(r.rows));
  assert(!by.A1, 'a sold unit with no open order has left');
  equal((await query('SELECT count(*)::int AS n FROM unit_moves').catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n, 0);
}));

test('the count plan puts a spot with a missing unit first, until it turns up', () => db(async () => {
  await moveUnits({ skus: ['A4', 'R1'], code: 'V1' });
  await moveUnits({ skus: ['P1'], code: 'L1-1' });
  await countSpot({ code: 'V1', skus: ['A4'] });
  const r = await ask('count_plan');
  equal(r.rows.map((x) => x.spot), ['V1', 'L1-1']);
  equal(r.stillMissing.map((x) => [x.sku, x.spot]), [['R1', 'V1']]);
  await moveUnits({ skus: ['R1'], code: 'V2' });
  equal((await ask('count_plan')).missingTotal, 0);
}));

test('refurbish first: quick work ahead of waiting for parts, and RS Ops down is said', () => db(async () => {
  const r = await ask('refurb_first', {}, { floor: async () => ({ ok: false, error: 'down' }) });
  const order = r.rows.map((x) => x.sku);
  assert(order.indexOf('R1') < order.indexOf('P1') && !order.includes('A4') && !order.includes('A1'), JSON.stringify(r));
  assert(r.missing.some((m) => /RS Ops could not be read/.test(m)) && r.missing.some((m) => /not ranked/.test(m)), JSON.stringify(r.missing));
}));

test('an unreadable tracker is an error for every report that needs it', () => db(async () => {
  const bad = { readTracker: async () => { throw new Error('Quota exceeded'); } };
  for (const report of ['listing', 'recalls', 'put_away', 'refurb_first']) {
    const r = await ask(report, { unit: report === 'listing' ? 'A4' : undefined }, bad);
    assert(/could not read the tracker/.test(r.error), `${report}: ${JSON.stringify(r)}`);
  }
}));
