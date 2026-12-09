// "Cancel Ann's order and give her credit", one customer's history, rep against
// rep, an affiliate, photos to a customer, a draft ad, a meeting.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createJob, ensureJobSchema } from '../lib/jobs.js';
import { createAndSendInvoice, recordInvoicePayment, markInvoicePaid } from '../lib/invoices.js';
import { TOOLS_K, TIERS_K, DEPTS_K, runToolK, readBackK, precheckK } from '../lib/manager-tools-k.js';

suite('manager — cancel, history, reps, affiliates, photos, ads, meetings');

const log = [];
const said = async (...a) => { log.push(a); };
const run = (name, input, extra = {}) => runToolK(name, input, { callId: 1, dept: 'gm', ...extra }, said);

// No network: every fetch is recorded. Mail "works" only inside mailing().
const sent = [];
async function db(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('api.resend.com')) { sent.push(JSON.parse(opts.body)); return new Response('{"id":"x"}', { status: 200 }); }
    return new Response('{"items":[]}', { status: 200 });
  };
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    // lib/invoices remembers "schema ready" across test databases, so add its newer columns here.
    await query(`
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS hide_hst_number boolean NOT NULL DEFAULT false;
      ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS final_sale boolean NOT NULL DEFAULT false;
      ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS retail_price numeric(10,2);
      ALTER TABLE order_items ALTER COLUMN sku DROP NOT NULL`);
    sent.length = 0;
    log.length = 0;
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    done();
  }
}
async function mailing(fn) {
  const keep = { key: process.env.RESEND_API_KEY, to: process.env.STAGING_EMAIL_TO };
  process.env.RESEND_API_KEY = 'test';
  process.env.STAGING_EMAIL_TO = 'stage@example.com';
  try { await fn(); } finally {
    for (const [k, v] of [['RESEND_API_KEY', keep.key], ['STAGING_EMAIL_TO', keep.to]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

const unit = (sku, make, model, category, price) => query(
  `INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost)
   VALUES ($1,$2,$3,$4,$5,'Scratch & Dent',$6,$7,111)`,
  [sku, make, model, category, `${make} ${model} ${category}`, price, price * 2]);
const sell = (name, email, amount = 1000, extra = {}) => createAndSendInvoice({
  name, email, phone: '4165550100', addHst: true, deliveryMethod: 'pickup', sendEmail: false,
  items: [{ description: 'Fridge', amount, kind: 'unit', warrantyMonths: 12 }], ...extra
});
const one = async (sql, p) => (await query(sql, p)).rows[0];
const credits = async () => Number((await one('SELECT COALESCE(SUM(amount),0) AS t FROM store_credit_entries').catch(() => ({ t: 0 }))).t);

test('tiers and departments name real tools', () => {
  const names = new Set(TOOLS_K.map((t) => t.name));
  for (const n of [...Object.keys(TIERS_K), ...Object.values(DEPTS_K).flat()]) assert(names.has(n), n);
  for (const t of TOOLS_K) assert(t.description.length < 220, t.name);
});

test('two Anns is a question, and nothing is touched', () => db(async () => {
  await sell('Ann Lee', 'ann@example.com');
  await sell('Ann Park', 'park@example.com', 500, { phone: '4165550199' });
  await sell('Annette Roy', 'net@example.com', 200);
  const r = await precheckK('cancel_order_credit', { who: 'Ann' });
  assert(/Which one/.test(r.error) && /Ann Lee/.test(r.error) && /Ann Park/.test(r.error) && !/Annette/.test(r.error), r.error);
  assert(/Which one/.test((await run('cancel_order_credit', { who: 'Ann' })).error));
  equal(Number((await one(`SELECT count(*)::int AS n FROM invoices WHERE status = 'open'`)).n), 3);
}));

test('an unpaid sale is simply voided, with its stop', () => db(async () => {
  const made = await sell('Ann Lee', 'ann@example.com');
  const { order_id } = await one('SELECT order_id FROM invoices WHERE number = $1', [made.number]);
  const job = await createJob({ type: 'delivery', customerName: 'Ann Lee', address: '1 Main St' }, { name: 'T' });
  await query('UPDATE jobs SET order_id = $1', [order_id]);
  const input = { who: 'Ann Lee' };
  const back = await readBackK('cancel_order_credit', input);
  assert(/Nothing has been paid/.test(back) && back.includes(job.jobNumber), back);
  assert(/^I would cancel/.test((await run('cancel_order_credit', input, { dry: true })).said));
  equal((await one('SELECT status FROM invoices')).status, 'open');
  const r = await run('cancel_order_credit', input);
  assert(r.ok && /nothing had been paid/.test(r.said), JSON.stringify(r));
  equal((await one('SELECT status FROM invoices')).status, 'void');
  equal((await one('SELECT status FROM jobs')).status, 'cancelled');
}));

test('a paid sale: 20% kept, the rest as store credit, exactly as read back', () => db(async () => {
  const made = await sell('Ann Lee', 'ann@example.com');
  const { id } = await one('SELECT id FROM invoices WHERE number = $1', [made.number]);
  await markInvoicePaid(id, 'cash', null, { silent: true });
  const back = await readBackK('cancel_order_credit', { who: made.number });
  assert(/\$226/.test(back) && /\$904/.test(back) && /ann@example\.com/.test(back), back);
  await run('cancel_order_credit', { who: made.number }, { dry: true });
  equal(await credits(), 0);
  const r = await run('cancel_order_credit', { who: made.number });
  assert(r.ok && /SC-/.test(r.said) && /cannot confirm/.test(r.said), JSON.stringify(r));
  equal(await credits(), 904);
  equal((await one('SELECT status FROM invoices')).status, 'refunded');
  assert(/already refunded/.test((await run('cancel_order_credit', { who: made.number })).error));
}));

test('a deposit: 80% of it as credit, once, and it says the invoice stays open', () => db(async () => {
  const made = await sell('Ann Lee', 'ann@example.com');
  const { id } = await one('SELECT id FROM invoices WHERE number = $1', [made.number]);
  await recordInvoicePayment(id, { amount: 300, method: 'cash', silent: true });
  const back = await readBackK('cancel_order_credit', { who: 'Ann Lee' });
  assert(/\$240/.test(back) && /\$60/.test(back) && /STILL show as open/.test(back), back);
  const r = await run('cancel_order_credit', { who: 'Ann Lee' });
  assert(r.ok && /STILL show as open/.test(r.said), JSON.stringify(r));
  equal(await credits(), 240);
  assert(/already given/.test((await run('cancel_order_credit', { who: 'Ann Lee' })).error));
  equal(await credits(), 240);
}));

test('customer history: paid, owing, open call; no cost; two people go to the one with business open', () => db(async () => {
  const made = await sell('Ann Lee', 'ann@example.com');
  const { id } = await one('SELECT id FROM invoices WHERE number = $1', [made.number]);
  await recordInvoicePayment(id, { amount: 130, method: 'cash', silent: true });
  await query(`INSERT INTO service_tickets (ticket_number, customer_name, email, appliance, issue) VALUES ('SC-1001','Ann Lee','ann@example.com','Fridge','warm')`);
  const r = await run('customer_history', { who: 'Ann Lee' });
  assert(!r.error && !r.ok && !r.said, JSON.stringify(r));
  equal([r.paid, r.owing, r.openServiceCalls.length, r.bought.length], ['$130.00', '$1,000.00', 1, 1]);
  assert(!/cost|111/.test(JSON.stringify(r)));
  await sell('Ann Park', 'park@example.com', 500, { phone: '4165550199' });
  // Ann Park has paid nothing, so that is the Ann he means.
  const picked = await run('customer_history', { who: 'Ann' });
  assert(/Ann Park/.test(JSON.stringify(picked)), JSON.stringify(picked));
  equal(log.length, 0);
}));

test('compare two reps', () => db(async () => {
  const a = await sell('C One', 'one@example.com', 1000, { createdBy: { email: 'r@x.ca', name: 'Roushi Sharma' } });
  const b = await sell('C Two', 'two@example.com', 400, { createdBy: { email: 'b@x.ca', name: 'Bishakha Das' } });
  assert(a.number && b.number);
  const r = await run('compare_reps', { reps: ['Bishakha', 'Roushi'] });
  assert(!r.error, r.error);
  equal(r.reps.map((x) => [x.name, x.revenueBeforeTax, x.sales]), [['Roushi Sharma', '$1,000.00', 1], ['Bishakha Das', '$400.00', 1]]);
  assert(/leads/.test(r.summary), r.summary);
  assert(/do not have/.test((await run('compare_reps', { reps: ['Zed'] })).error));
}));

test('an affiliate is approved or rejected, never guessed', () => db(async () => {
  const add = (name, email) => query(
    `INSERT INTO affiliates (email, name, payout_email, status) VALUES ($1,$2,$1,'pending')`, [email, name]);
  await add('Sam Cole', 'sam@example.com');
  await add('Sam Reid', 'reid@example.com');
  assert(/Which one/.test((await precheckK('decide_affiliate', { who: 'Sam', decision: 'approve' })).error));
  const input = { who: 'Sam Cole', decision: 'approve' };
  assert(/sam@example\.com/.test(await readBackK('decide_affiliate', input)));
  await run('decide_affiliate', input, { dry: true });
  equal((await one(`SELECT count(*)::int AS n FROM affiliates WHERE status='pending'`)).n, 2);
  const r = await run('decide_affiliate', input);
  assert(r.ok && /code SAM/.test(r.said), JSON.stringify(r));
  const no = await run('decide_affiliate', { decision: 'reject' });
  assert(no.ok && /Sam Reid/.test(no.said), JSON.stringify(no));
  assert(/is not waiting/.test((await run('decide_affiliate', { who: 'Sam Cole', decision: 'reject' })).error));
}));

test('photos: names who and what, sends only for real, and never says sent when it was not', () => db(async () => {
  await unit('LG-1', 'LG', 'LRFCS2503S', 'Refrigerator', 1000);
  await unit('LG-2', 'LG', 'LRMVS3006S', 'Refrigerator', 1500);
  await sell('Ann Lee', 'ann@example.com', 50, { items: [{ description: 'Delivery', amount: 50, kind: 'service' }] });
  assert(/Which one/.test((await precheckK('send_unit_photos', { to: 'Ann Lee', unit: 'LG fridge' })).error));
  assert(/nothing for sale/.test((await precheckK('send_unit_photos', { to: 'Ann Lee', unit: 'Bosch fridge' })).error));
  const input = { to: 'Ann Lee', unit: 'LG-1' };
  const back = await readBackK('send_unit_photos', input);
  assert(/ann@example\.com/.test(back) && /LG-1/.test(back), back);
  assert(/did not go/.test((await run('send_unit_photos', input)).error)); // no mail key
  await mailing(async () => {
    await run('send_unit_photos', input, { dry: true });
    equal(sent.length, 0);
    const r = await run('send_unit_photos', input);
    assert(r.ok, JSON.stringify(r));
    equal(sent.length, 1);
    assert(sent[0].html.includes('/product/LRFCS2503S?unit=LG-1') && !sent[0].html.includes('111'), sent[0].html);
    assert(sent[0].subject.includes('ann@example.com'), sent[0].subject);
  });
}));

test('a draft ad lands pending and publishes nothing', () => db(async () => {
  await unit('LG-1', 'LG', 'LRFCS2503S', 'Refrigerator', 1000);
  const dry = await run('draft_ad', { unit: 'LG-1' }, { dry: true });
  assert(/^I would put/.test(dry.said) && /Refrigerator \$(999|1,000)/.test(dry.preview[0]), JSON.stringify(dry));
  const r = await run('draft_ad', { unit: 'LG-1' });
  assert(r.ok && /Nothing is published/.test(r.said), JSON.stringify(r));
  const p = await one('SELECT status, channel, caption FROM marketing_posts');
  equal([p.status, p.channel], ['pending', 'Facebook ad']);
  assert(/\/product\/LRFCS2503S\?unit=LG-1/.test(p.caption) && !/111/.test(p.caption), p.caption);
  assert(/already an ad draft/.test((await run('draft_ad', { unit: 'LG-1' })).error));
}));

test('a meeting goes to him only, with a calendar link', () => db(async () => {
  assert(/Which day/.test((await run('add_meeting', { with_whom: 'Ravi', date: '2020-01-01', time: '14:00' })).error));
  const input = { with_whom: 'Ravi', date: '2099-03-05', time: '14:00' };
  assert(/did not go/.test((await run('add_meeting', input)).error));
  await mailing(async () => {
    assert(/^I would email you/.test((await run('add_meeting', input, { dry: true })).said));
    equal(sent.length, 0);
    const r = await run('add_meeting', input);
    assert(r.ok && /not on your calendar until/.test(r.said), JSON.stringify(r));
    assert(sent[0].html.includes('20990305T140000%2F20990305T150000'), sent[0].html);
    assert(/Service@rssolutions\.ca/.test(sent[0].subject), sent[0].subject);
  });
}));
