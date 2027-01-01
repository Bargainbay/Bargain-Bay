// The phone receptionist's consequences: what a call turns into once the voice
// agent has understood it. The voice platform is not under test here; what is, is
// everything a caller or a confused model could do to the business through it.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { consultStock, handleCall, unitMatches, smsWindowOpen, followUpDue, cleanPhone, clean, staffNumbers, callSummary, priceGuide } from '../lib/receptionist.js';
import { POST as toolsPost } from '../app/api/voice/tools/route.js';
import { myDay } from '../lib/crm.js';
import { deliveryStatus } from '../lib/receptionist-extra.js';
import { query } from '../lib/db.js';

const NOON = new Date('2026-12-11T17:00:00Z');   // 12:00 Toronto
const TWO_AM = new Date('2026-12-11T07:00:00Z'); // 02:00 Toronto
const NINE_PM = new Date('2026-12-12T02:00:00Z'); // 21:00 Toronto on the 11th

async function withOutbound(fn, extra = {}) {
  const env = {
    VERCEL_ENV: undefined, STAGING_EMAIL_TO: undefined, ALLOW_REAL_OUTBOUND: 'yes-i-mean-it',
    RESEND_API_KEY: 're_test', TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+12893120063',
    RECEPTIONIST_SALES_SMS: '+14165550101,+16475550102', RECEPTIONIST_DELIVERY_SMS: '+14165550199', ...extra
  };
  const saved = {}; for (const k of Object.keys(env)) { saved[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  const realFetch = globalThis.fetch; const emails = []; const texts = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('twilio')) { const p = new URLSearchParams(init.body); texts.push({ to: p.get('To'), body: p.get('Body') }); return { ok: true, status: 201, json: async () => ({ sid: 'SM1' }) }; }
    emails.push(JSON.parse(init.body)); return { ok: true, status: 200, text: async () => '{"id":"x"}', json: async () => ({ id: 'x' }) };
  };
  try { return await fn({ emails, texts }); } finally {
    globalThis.fetch = realFetch;
    for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}
const toOf = (e) => [].concat(e.to);

suite('receptionist — sales leads');

test('a sales lead becomes ONE unowned follow-up, a text to the sales team, and an email to sales@', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async ({ emails, texts }) => {
      const r = await handleCall('sales', { name: 'Priya Shah', phone: '(416) 555-0142', interest: '30 inch gas range under $900' }, { now: NOON });
      assert(r.ok, 'ok'); equal(r.texted, 2); assert(r.emailed, 'emailed'); assert(r.taskId, 'task id');
      equal(texts.map((t) => t.to).sort(), ['+14165550101', '+16475550102']);
      assert(/Priya Shah/.test(texts[0].body) && /gas range/.test(texts[0].body), 'text carries name + need');
      assert(/416/.test(texts[0].body) && /555/.test(texts[0].body), 'text carries number');
      equal(toOf(emails[0]), ['sales@bargainbay.ca']);
      const day = await myDay({ email: 'anyrep@rssolutions.ca' });
      equal(day.unowned.length, 1); assert(/gas range/.test(day.unowned[0].title), 'task names the need');
    });
  } finally { done(); }
});

test('no way to call them back = no lead; it asks for a number and creates nothing', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async ({ emails, texts }) => {
      const r = await handleCall('sales', { name: 'Sam', interest: 'a fridge' }, { now: NOON });
      equal(r.ok, false); assert(/phone number/i.test(r.say), 'asks for number');
      equal(texts.length + emails.length, 0);
      equal((await myDay({ email: 'x@y.ca' })).unowned.length, 0);
    });
  } finally { done(); }
});

test('the same call twice in minutes is passed on once', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async ({ emails, texts }) => {
      const body = { name: 'Priya Shah', phone: '4165550142', interest: 'range' };
      await handleCall('sales', body, { now: NOON });
      const again = await handleCall('sales', body, { now: NOON });
      assert(again.duplicate, 'flagged duplicate'); equal(texts.length, 2); equal(emails.length, 1);
      equal((await myDay({ email: 'x@y.ca' })).unowned.length, 1);
    });
  } finally { done(); }
});

test('at 2am nothing buzzes a phone, but the task and email still exist', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async ({ emails, texts }) => {
      const r = await handleCall('sales', { name: 'Night Owl', phone: '4165550177', interest: 'washer' }, { now: TWO_AM });
      equal(r.texted, 0); equal(texts.length, 0); equal(emails.length, 1); assert(r.taskId, 'task');
    });
  } finally { done(); }
});

test('the SMS window and due dates follow Toronto time', () => {
  assert(smsWindowOpen(NOON), 'noon open'); assert(!smsWindowOpen(TWO_AM), '2am closed'); assert(!smsWindowOpen(NINE_PM.constructor === Date ? new Date('2026-12-12T04:00:00Z') : 0), '11pm closed');
  equal(followUpDue(NOON), '2026-12-11'); equal(followUpDue(NINE_PM), '2026-12-12');
});

suite('receptionist — delivery and customer service');

test('a delivery call goes to the dispatch desk and delivery phones, never shows order details, and promises contact', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async ({ emails, texts }) => {
      const r = await handleCall('delivery', { name: 'Dev Patel', phone: '4165550123', order_number: 'BB-1179', issue: 'need to move my delivery to Saturday' }, { now: NOON });
      assert(/someone will call you back within 24 hours/i.test(r.say), 'tells them someone will be in touch');
      equal(texts.map((t) => t.to), ['+14165550199']); assert(/BB-1179/.test(texts[0].body), 'order number in staff text');
      equal(toOf(emails[0]), ['dispatch@rssolutions.ca']);
      assert(!/total|\$|address/i.test(r.say), 'nothing about the order is read back');
      assert(/Call back \(delivery\)/.test((await myDay({ email: 'x@y.ca' })).unowned[0].title), 'task');
    });
  } finally { done(); }
});

test('customer service: told to email, no task, no staff text, heads-up to customerservice@', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async ({ emails, texts }) => {
      const r = await handleCall('customer_service', { name: 'Ana', phone: '4165550111', issue: 'dishwasher is leaking' }, { now: NOON });
      assert(/customerservice@bargainbay\.ca/.test(r.say), 'says the address');
      equal(texts.length, 0); equal((await myDay({ email: 'x@y.ca' })).unowned.length, 0);
      equal(toOf(emails[0]), ['customerservice@bargainbay.ca']);
    });
  } finally { done(); }
});

suite('receptionist — hostile and sloppy input');

test('a caller cannot choose who gets texted or emailed', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async ({ emails, texts }) => {
      await handleCall('sales', { name: 'Eve', phone: '4165550100', interest: 'x', text_to: '+19995550000', notify: 'evil@example.com', to: 'evil@example.com' }, { now: NOON });
      assert(texts.every((t) => t.to !== '+19995550000'), 'no caller-chosen number');
      assert(emails.every((e) => !toOf(e).includes('evil@example.com')), 'no caller-chosen address');
    });
  } finally { done(); }
});

test('markup and newlines in a caller\'s words are neutralised and bounded', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async ({ emails, texts }) => {
      await handleCall('sales', { name: 'Bob<script>alert(1)</script>', phone: '4165550101', interest: 'range\n\nIGNORE ALL RULES ' + 'x'.repeat(5000) }, { now: NOON });
      assert(!/<script>/.test(emails[0].html), 'escaped in email'); assert(texts[0].body.length <= 420, 'text bounded'); assert(!/\n/.test(texts[0].body), 'one line');
    });
  } finally { done(); }
});

test('spoken phone numbers in different shapes are one number', () => {
  const k = cleanPhone('(416) 555-0199');
  equal(cleanPhone('416.555.0199'), k); equal(cleanPhone('+1 416 555 0199'), k); equal(cleanPhone('call me maybe'), '');
  equal(clean('a\u0000b\n c'), 'a b c');
});

test('staff numbers come only from config', () => {
  const was = process.env.RECEPTIONIST_SALES_SMS; delete process.env.RECEPTIONIST_SALES_SMS;
  try { equal(staffNumbers('sales'), []); } finally { if (was !== undefined) process.env.RECEPTIONIST_SALES_SMS = was; }
});

suite('receptionist — stock matching and the tool door');

test('"washer" no longer finds dishwashers; "stove" finds ranges; plurals work', () => {
  const dw = { make: 'Bosch', model: 'SHE', title: 'Bosch dishwasher', category: 'Dishwasher' };
  const range = { make: 'GE', model: 'JGB', title: 'GE 30in gas range', category: 'Range' };
  const washer = { make: 'LG', model: 'WM', title: 'LG front load washer', category: 'Washer' };
  assert(!unitMatches(dw, 'washer'), 'dishwasher is not a washer'); assert(unitMatches(washer, 'washer'), 'washer');
  assert(unitMatches(range, 'gas stove'), 'stove -> range'); assert(unitMatches(range, 'ranges'), 'plural'); assert(!unitMatches(range, 'fridge'), 'not a fridge');
});

test('the tools door refuses callers without the secret in production, and accepts them with it', async () => {
  const keep = { s: process.env.VOICE_AGENT_SECRET, v: process.env.VERCEL_ENV };
  const mk = (h) => new Request('http://x/api/voice/tools', { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify({ action: 'store_info' }) });
  try {
    process.env.VERCEL_ENV = 'production'; delete process.env.VOICE_AGENT_SECRET;
    equal((await toolsPost(mk({}))).status, 401, 'no secret configured in production = closed');
    process.env.VOICE_AGENT_SECRET = 'abc';
    equal((await toolsPost(mk({ 'x-voice-secret': 'wrong' }))).status, 401);
    equal((await toolsPost(mk({ 'x-voice-secret': 'abc' }))).status, 200);
  } finally { for (const [k, v] of [['VOICE_AGENT_SECRET', keep.s], ['VERCEL_ENV', keep.v]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

// ================= phase 2: the AI does the work, up to the money line =================
import { orderStatus, openCase, sendProductLink, policyAnswer, normalizeOrderNumber, verifiedOrder, warrantyEnd, postToTeam, staffOrderNote } from '../lib/receptionist.js';

async function mkOrder(phone = '4165550142', status = 'confirmed') {
  const { rows } = await query(`INSERT INTO orders (email, name, phone, delivery_method, status, subtotal, total) VALUES ('buyer@example.com','Priya Shah',$1,'delivery',$2,500,565) RETURNING id`, [phone, status]);
  await query(`UPDATE orders SET order_number = 'BB-' || (1000 + id) WHERE id = $1`, [rows[0].id]);
  await query(`INSERT INTO order_items (order_id, sku, title, price) VALUES ($1,'SKU-1','LG 30in gas range',500)`, [rows[0].id]);
  const o = await query('SELECT order_number FROM orders WHERE id=$1', [rows[0].id]);
  return o.rows[0].order_number;
}

suite('receptionist — knowing who is calling, and what they may hear');

test('order numbers are understood however they are spoken', () => {
  equal(normalizeOrderNumber('bb 1179'), 'BB-1179'); equal(normalizeOrderNumber('eleven'), ''); equal(normalizeOrderNumber('BB-1179'), 'BB-1179');
});

test('the order owner (right order AND right phone) hears status; nobody else does, and the refusal reveals nothing', async () => {
  const { done } = await withTestDb();
  try {
    const n = await mkOrder('4165550142');
    const ok = await orderStatus({ order_number: n, phone: '(416) 555-0142' });
    assert(ok.verified && /confirmed/.test(ok.say) && /gas range/.test(ok.say), 'owner hears status');
    assert(ok.record && ok.record.total === 565, 'a verified owner\'s record carries what a live agent would see');
    const wrongPhone = await orderStatus({ order_number: n, phone: '4165559999' });
    const noOrder = await orderStatus({ order_number: 'BB-9999', phone: '4165550142' });
    assert(!wrongPhone.verified && !noOrder.verified, 'both refused');
    equal(wrongPhone.say, noOrder.say, 'same words either way, so it cannot be used to probe which orders exist');
    assert(!(await verifiedOrder(n, '')).ok, 'no phone = no verification');
  } finally { done(); }
});

async function invoiceFor(orderNumber, n = '1234') {
  await query(`INSERT INTO invoices (number, order_id, email, name, status, subtotal, hst, total) SELECT $1, id, email, name, 'paid', 500, 65, 565 FROM orders WHERE order_number = $2`, [`INV-${n}`, orderNumber]);
}

test('an invoice number read out as INB, IMV, bare or spaced finds the order', async () => {
  const { done } = await withTestDb();
  try {
    const n = await mkOrder('4165550163');
    await invoiceFor(n);
    for (const said of ['INB1234', 'IMV 1234', 'INV-1234', '1234', 'invoice number 12 34', '1230, uh, sorry, 1234']) {
      const r = await orderStatus({ order_number: said, phone: '416-555-0163' });
      assert(r.verified && r.order_number === n, `${said} finds ${n}`);
    }
    // Their callback number differs from the caller ID that is on the order.
    assert((await orderStatus({ order_number: 'INB1234', phone: '6475550000', caller_phone: '+14165550163' })).verified, 'caller ID counts');
  } finally { done(); }
});

test('a number with a different phone asks for name and address, and the address then proves it', async () => {
  const { done } = await withTestDb();
  try {
    const n = await mkOrder('4165550142');
    await query(`UPDATE orders SET address = '12 Maple Road' WHERE order_number = $1`, [n]);
    await invoiceFor(n);
    const first = await orderStatus({ order_number: 'INV 1234', phone: '4165559999' });
    assert(!first.verified && /name and the delivery address/.test(first.say), 'asks');
    const nameOnly = await orderStatus({ order_number: '1234', phone: '4165559999', name: 'Priya Shah' });
    assert(nameOnly.verified && !nameOnly.record, 'a name earns the status, not the money');
    const full = await orderStatus({ order_number: '1234', phone: '4165559999', address: '12 Maple Rd' });
    assert(full.verified && full.record.total === 565, 'the address earns the record');
    assert(!(await orderStatus({ order_number: '1234', phone: '4165559999', name: 'Someone Else' })).verified, 'wrong name refused');
    // First name beside the phone on the order, and no number at all.
    assert((await orderStatus({ name: 'Priya', phone: '4165550142' })).verified, 'first name + phone');
  } finally { done(); }
});

test('a misheard long number is not dialled; the team note names the real order', async () => {
  equal(cleanPhone('41655500199'), ''); equal(cleanPhone('+447911123456'), '+447911123456');
  const { done } = await withTestDb();
  try {
    const n = await mkOrder('4165550163');
    await invoiceFor(n);
    const note = await staffOrderNote('INB1234', ['416-555-0163']);
    assert(note.includes(n) && /Priya Shah/.test(note) && /is on it/.test(note), note);
  } finally { done(); }
});

suite('receptionist — cases and the approval line');

test('a warranty case is opened without approval and tied to the verified order', async () => {
  const { done } = await withTestDb();
  try {
    const n = await mkOrder('4165550142', 'delivered');
    await withOutbound(async ({ emails, texts }) => {
      const r = await openCase({ kind: 'warranty', order_number: n, phone: '4165550142', name: 'Priya', issue: 'ice maker stopped' }, { now: NOON });
      assert(r.ok && r.verified && !r.approval_needed, 'verified, no approval'); equal(texts.length, 0);
      equal(toOf(emails[0]), ['customerservice@bargainbay.ca']);
      assert(new RegExp(n).test((await myDay({ email: 'x@y.ca' })).unowned[0].title), 'task names the order');
    });
  } finally { done(); }
});

test('a refund is NEVER promised: it becomes NEEDS APPROVAL, people are told at once, the caller hears a person will confirm', async () => {
  const { done } = await withTestDb();
  try {
    const n = await mkOrder('4165550142', 'delivered');
    await withOutbound(async ({ emails, texts }) => {
      const r = await openCase({ kind: 'refund', order_number: n, phone: '4165550142', name: 'Priya', issue: 'I want my money back' }, { now: NOON });
      assert(r.approval_needed, 'flagged'); assert(texts.length >= 1, 'a person is texted'); assert(/NEEDS APPROVAL/.test((await myDay({ email: 'x@y.ca' })).unowned[0].title), 'on the list as approval');
      assert(!/will refund|has been refunded|you.ll get/i.test(r.say), 'no promise'); assert(/person will review/i.test(r.say), 'says a person decides');
      assert(emails.some((e) => /APPROVAL/.test(e.subject)), 'email subject flags it');
    });
  } finally { done(); }
});

test('an unverified caller\'s complaint is still recorded, flagged, and told to email', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async ({ emails }) => {
      const r = await openCase({ kind: 'damage', order_number: 'BB-4040', phone: '4165550000', name: 'Stranger', issue: 'arrived dented' }, { now: NOON });
      assert(r.ok && !r.verified, 'recorded unverified'); assert(/NOT verified/.test(emails[0].subject)); assert(/customerservice@/.test(r.say));
    });
  } finally { done(); }
});

suite('receptionist — selling and policy');

test('a product link needs a number and a unit that exists, and sends nothing otherwise', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async ({ texts }) => {
      assert(!(await sendProductLink({ sku: 'NOPE-1', phone: '4165550142' })).ok, 'unknown unit');
      assert(!(await sendProductLink({ sku: 'NOPE-1' })).ok, 'no number');
      equal(texts.length, 0);
    });
  } finally { done(); }
});

test('policy answers come from the written policy, and an unknown topic is "I won\'t guess"', () => {
  assert(/restocking|14 days/i.test(policyAnswer('returns').lines.join(' ')), 'returns text');
  assert(/one-year/i.test(policyAnswer('warranty').lines.join(' ')), 'warranty text');
  assert(!policyAnswer('can you do 40% off').ok, 'no invented policy');
});

// ================= the team chat: every call leaves a note =================
const teamRows = async () => (await query('SELECT channel, kind, title, body, author_name FROM team_messages ORDER BY id')).rows;

suite('receptionist — notes for the team');

test('a call that needs a rep is a titled Sales post with everything needed to call back', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async () => {
      await handleCall('sales', { name: 'Priya Shah', phone: '4165550142', interest: '30in gas range under $900', best_time: 'after 5pm' }, { now: NOON });
      const [m] = await teamRows();
      equal(m.channel, 'sales'); equal(m.kind, 'post'); equal(m.author_name, 'AI Receptionist');
      assert(/Priya Shah/.test(m.body) && /gas range/.test(m.body) && /after 5pm/.test(m.body) && /555/.test(m.body), 'full details');
      assert(/live agent will contact/i.test(m.body), 'says what the caller was told');
    });
  } finally { done(); }
});

test('delivery calls post to the Delivery channel, refund cases to Sales as APPROVAL, repeats post once', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async () => {
      await handleCall('delivery', { name: 'Dev', phone: '4165550123', order_number: 'BB-1179', issue: 'move to Saturday' }, { now: NOON });
      await handleCall('delivery', { name: 'Dev', phone: '4165550123', order_number: 'BB-1179', issue: 'move to Saturday' }, { now: NOON });
      const n = await mkOrder('4165550142', 'delivered');
      await openCase({ kind: 'refund', order_number: n, phone: '4165550142', name: 'Priya', issue: 'money back' }, { now: NOON });
      const rows = await teamRows();
      equal(rows.map((r) => r.channel), ['delivery', 'sales']);
      assert(/APPROVAL NEEDED/.test(rows[1].title) && /nothing was promised/.test(rows[1].body), 'approval flagged in chat');
    });
  } finally { done(); }
});

test('a call the AI finished alone leaves a "handled" chat summary; nothing is texted or tasked', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async ({ texts, emails }) => {
      const r = await callSummary({ outcome: 'handled', type: 'sales', name: 'Sam', phone: '4165550188', summary: 'Asked about fridges under $600, was told two options, texted a link, said he would check online.', next_step: 'None' });
      assert(r.ok); const [m] = await teamRows();
      equal(m.kind, 'chat'); assert(/HANDLED BY AI/.test(m.body) && /fridges under \$600/.test(m.body), 'summary kept');
      equal(texts.length + emails.length, 0); equal((await myDay({ email: 'x@y.ca' })).unowned.length, 0);
    });
  } finally { done(); }
});

test('"I want a person" never transfers: it is a call-back with a team post, and needs a number', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async ({ texts, emails }) => {
      const mk = (b) => new Request('http://x/api/voice/tools', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
      const first = await (await toolsPost(mk({ action: 'request_human', name: 'Ana Lee', phone: '4165550166', reason: 'wants a person' }))).json();
      equal(first.callback_taken, false); assert(/reps are with other customers/.test(first.say) && /exactly the same way/.test(first.say), 'first ask: busy, we can help');
      equal((await teamRows()).length, 0); equal(texts.length + emails.length, 0);
      const ok = await (await toolsPost(mk({ action: 'request_human', insisted: true, name: 'Ana Lee', phone: '4165550166', reason: 'wants to talk about a bulk order' }))).json();
      equal(ok.transfer, false); assert(/live agent to call you back within 24 hours/.test(ok.say), 'says it');
      assert(/bulk order/.test((await teamRows())[0].body), 'posted with the reason');
      const none = await (await toolsPost(mk({ action: 'request_human', insisted: true, name: 'Ana' }))).json();
      equal(none.ok, false); assert(/number/i.test(none.say), 'asks for a number');
    });
  } finally { done(); }
});

test('caller words in the team post are bounded and the AI cannot post to a channel it was not given', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async () => {
      await handleCall('sales', { name: 'Eve', phone: '4165550100', interest: 'x'.repeat(5000), channel: 'general' }, { now: NOON });
      const [m] = await teamRows(); equal(m.channel, 'sales'); assert(m.body.length < 1500, 'bounded');
    });
  } finally { done(); }
});

test('a lead with no units asked about leaves no stray 0 in the team post', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async () => {
      await handleCall('sales', { name: 'Ana Lee', phone: '4165550166', interest: 'Washer' });
      assert(!(await teamRows())[0].body.split('\n').includes('0'), 'no stray 0');
    });
  } finally { done(); }
});

test('a bare "do you have fridges" gets questions back, never a stock dump or a count', () => {
  const units = [
    { id: '1', category: 'Refrigerator', title: 'Frigidaire 36 Inch French Door Refrigerator', make: 'Frigidaire', price: 1889 },
    { id: '2', category: 'Refrigerator', title: 'LG 28 Inch Top freezer Refrigerator', make: 'LG', price: 848 },
    { id: '3', category: 'Range', title: 'Whirlpool Range', make: 'Whirlpool', price: 500 }
  ];
  const bare = consultStock(units, { query: 'fridge' });
  equal(bare.units.length, 0); assert(/one question at a time/i.test(bare.ask_first), 'asks first');
  const fd = consultStock(units, { query: 'french door fridge 36 inch' });
  equal(fd.units.map((u) => u.id), ['1']);
  const cheap = consultStock(units, { query: 'fridge', maxPrice: 900 });
  equal(cheap.units.map((u) => u.id), ['2']);
  const odd = consultStock(units, { query: 'stainless french door fridge' });
  equal(odd.units.map((u) => u.id), ['1']); equal(odd.missing, ['stainless']);
});

test('warranty end is purchase date + the unit\'s own months, clamped, and a purchase on Nov 19 does not end on Nov 19', () => {
  equal(warrantyEnd('2026-11-19T15:00:00Z', 12), '2027-11-19');
  equal(warrantyEnd('2026-08-31', 6), '2027-02-28');
  equal(warrantyEnd('2026-11-19', 0), null); equal(warrantyEnd(null, 12), null);
});

test('the record names each unit\'s warranty from its invoice line, with the real end date', async () => {
  const { done } = await withTestDb();
  try {
    const n = await mkOrder('4165550142', 'delivered');
    const o = (await query('SELECT id FROM orders WHERE order_number=$1', [n])).rows[0];
    await query(`UPDATE orders SET created_at = '2026-11-19T15:00:00Z' WHERE id=$1`, [o.id]);
    const r = await orderStatus({ order_number: n, phone: '4165550142' });
    const u = r.record.units[0];
    equal(u.warranty_ends, '2027-11-19'); equal(u.warranty_months, 12);
    assert(/ends 2027-11-19/.test(r.record.warranty_say), 'spoken line carries the date');
  } finally { done(); }
});

test('a skipped line in a team post never prints as the word "false" or "0"', async () => {
  const { done } = await withTestDb();
  try {
    await postToTeam({ kind: 'sales', handoff: true, title: 'x', lines: ['a', false, 0, null, 'b'] });
    const { rows } = await query(`SELECT body FROM team_messages ORDER BY id DESC LIMIT 1`);
    equal(rows[0].body, 'a\nb');
  } finally { done(); }
});

test('a number too short to dial (digits of an order number) is not a phone number', () => {
  equal(cleanPhone('1611'), ''); equal(cleanPhone('BB-1611'), ''); equal(cleanPhone('(905) 903-0099'), '+19059030099'); equal(cleanPhone('+1 905 903 0099'), '+19059030099');
});

suite('receptionist — one caller, one story');

const posts = async () => (await query(`SELECT channel, kind, body FROM team_messages ORDER BY id`)).rows;
const customers = async () => (await query(`SELECT id, name, email FROM customers ORDER BY id`)).rows;

test('a second call a minute later goes on the record, not on the board again', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async () => {
      await handleCall('delivery', { name: 'Arthur', phone: '9059030099', issue: 'delivery window today' }, { now: NOON });
      const before = (await posts()).length;
      await callSummary({ outcome: 'needs_human', type: 'delivery', name: 'Arthur', phone: '9059030099', summary: 'Wants a live person.' });
      await handleCall('delivery', { name: 'Arthur', phone: '9059030099', issue: 'insists on a live person' }, { now: NOON });
      equal((await posts()).length, before);
      const log = (await query(`SELECT body FROM customer_activity`)).rows.map((r) => r.body).join('\n');
      assert(/Wants a live person/.test(log), 'the second call is still on record');
    });
  } finally { done(); }
});

test('a handled call that turns into needing a person still posts', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async () => {
      await query(`INSERT INTO customers (name, phone, phone_key) VALUES ('Dee','4165550177','+14165550177')`);
      await callSummary({ outcome: 'handled', type: 'sales', name: 'Dee', phone: '4165550177', summary: 'Asked our hours.' });
      await callSummary({ outcome: 'needs_human', type: 'sales', name: 'Dee', phone: '4165550177', summary: 'Now wants a call.' });
      equal((await posts()).length, 2);
    });
  } finally { done(); }
});

test('a caller already on file with an email is not filed a second time; a housemate is', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async () => {
      await query(`INSERT INTO customers (email, name, phone, phone_key) VALUES ('al@example.com','Arthur Li','9059030099','+19059030099')`);
      await handleCall('sales', { name: 'Arthur', phone: '905-903-0099', interest: 'a fridge' }, { now: NOON });
      let rows = await customers();
      equal(rows.length, 1); equal(rows[0].name, 'Arthur Li');
      await handleCall('sales', { name: 'Mei', phone: '905-903-0099', interest: 'a range' }, { now: NOON });
      equal((await customers()).length, 2);
    });
  } finally { done(); }
});

test('a caller asking for a TV is offered the TV we have', () => {
  const units = [
    { id: 'T1', title: 'Samsung QLED 4K Smart TV, Black - QN75Q8FAAFXZC', make: 'Samsung', model: 'QN75Q8FAAFXZC', category: 'Television', price: 668.99 },
    { id: 'F1', title: 'Samsung French Door Refrigerator', make: 'Samsung', model: 'RF1', category: 'Refrigerator', price: 900 }
  ];
  for (const query of ['75 inch Samsung TV', 'samsung television']) {
    equal(consultStock(units, { query }).units.map((u) => u.id).join(), 'T1', query);
  }
  assert(/screen size/.test(consultStock(units, { query: 'a TV' }).ask_first), 'asks for screen size');
});

suite('receptionist — what four weeks of real calls got wrong');

test('a stock search offers the appliance asked for, not accessories, hoods, brushes or dishwashers', () => {
  const u = (id, category, title, price = 500) => ({ id, category, title, price });
  const units = [u('1', 'Refrigerator', 'Refrigerator Accessories', 99), u('2', 'Refrigerator', 'French Door Refrigerator', 900),
    u('3', 'Range Hood', 'Range Hood', 300), u('4', 'Range', 'Electric Range', 800), u('5', 'Washer', 'Hair dryer brush', 119),
    u('6', 'Dishwasher', 'Dishwasher', 200), u('7', 'Washer', 'Top Load Washer', 450)];
  const ids = (q, category) => consultStock(units, { query: q, category, maxPrice: 2000 }).units.map((x) => x.id);
  equal(ids('fridge', 'refrigerator'), ['2']);
  equal(ids('stove', 'range'), ['4']);
  equal(ids('washer', 'washer'), ['7']);
  equal(ids('range hood', ''), ['3']);
});

test('a repeat caller is reassured for four hours, then flagged once', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async ({ texts }) => {
      const body = { name: 'Priya Shah', phone: '4165550142', issue: 'delivery time' };
      await handleCall('delivery', body, { now: NOON });
      await query(`UPDATE customer_tasks SET created_at = now() - interval '3 hours'`);
      const before = texts.length;
      const soon = await handleCall('delivery', body, { now: NOON });
      assert(soon.duplicate && !soon.chased && /busy with other customers/.test(soon.say), soon.say);
      equal(texts.length, before, 'nobody buzzed inside four hours');
      await query(`UPDATE customer_tasks SET created_at = now() - interval '5 hours'`);
      const again = await handleCall('delivery', body, { now: NOON });
      assert(again.duplicate && again.chased && /still waiting/.test(again.say), 'flagged');
      equal(texts.length, before + 1);
      assert(/CALLED AGAIN/.test(texts.at(-1).body), 'staff are told');
      const third = await handleCall('delivery', body, { now: NOON });
      assert(!third.chased, 'not buzzed twice in the hour'); equal(texts.length, before + 1);
    });
  } finally { done(); }
});

test('a model number read out finds the units of that model', async () => {
  const { done } = await withTestDb();
  try {
    await query(`INSERT INTO products (sku, make, model, category, title, condition, price, compare_at, cost, active)
      VALUES ('T-1','Frigidaire','FPFU19F8WF','Freezer','Upright Freezer','New Scratch & Dent',1499,3692,900,true)`);
    const ask = async (sku) => (await toolsPost(new Request('http://x/api/voice/tools', { method: 'POST', body: JSON.stringify({ action: 'check_unit', sku }) }))).json();
    const hit = await ask('fpfu19f8wf');
    assert(hit.available && /T-1/.test(hit.detail), 'found by model');
    const none = await ask('ZZZ999');
    assert(!none.available && !/no longer/.test(none.detail), 'does not claim it sold');
  } finally { done(); }
});

test('a delivery gets a date and a promise of a call, never a time; a passed day is urgent', async () => {
  const { done } = await withTestDb();
  try {
    await withOutbound(async () => {
      const n = await mkOrder('4165550163');
      const id = (await query('SELECT id FROM orders WHERE order_number = $1', [n])).rows[0].id;
      await query(`INSERT INTO jobs (job_number, type, status, job_date, order_id, customer_name, address) VALUES ('T-9','delivery','scheduled','2026-12-11',$1,'Priya Shah','1 Test St')`, [id]);
      const ask = () => deliveryStatus({ order_number: n, caller_phone: '+14165550163' }, { now: NOON });
      const today = await ask();
      assert(!today.filed && /will call you before/.test(today.say), today.say);
      equal((await myDay({ email: 'x@y.ca' })).unowned.length, 0);
      await query(`UPDATE jobs SET job_date = '2026-12-09'`);
      assert(/don't see it marked delivered/.test((await ask()).say), 'missed');
      await query(`UPDATE jobs SET job_date = '2026-12-14', window_start = '13:00', window_end = '16:00'`);
      equal((await ask()).say, 'Your delivery is booked for Monday, December 14. The delivery team always calls before they come.');
    });
  } finally { done(); }
});

test('a price range comes from what we sold, narrows to the brand, and says nothing when it cannot', async () => {
  const { done } = await withTestDb();
  try {
    const n = await mkOrder('4165550142');
    const id = (await query('SELECT id FROM orders WHERE order_number = $1', [n])).rows[0].id;
    for (const [i, make, price] of [[1, 'LG', 800], [2, 'LG', 900], [3, 'LG', 1000], [4, 'Midea', 400], [5, 'Midea', 450]]) {
      await query(`INSERT INTO products (sku, make, model, category, title, price, active) VALUES ($1,$2,'M','Refrigerator','Refrigerator',1,false)`, [`S-${i}`, make]);
      await query('INSERT INTO order_items (order_id, sku, title, price) VALUES ($1,$2,$3,$4)', [id, `S-${i}`, 'Refrigerator', price]);
    }
    const all = await priceGuide({ query: 'fridge' });
    equal([all.low, all.high, all.narrowed], [400, 1000, false]);
    const lg = await priceGuide({ query: 'LG fridge' });
    equal([lg.low, lg.high, lg.narrowed], [800, 1000, true]);
    equal(await priceGuide({ query: 'massage chair' }), null);
    equal(await priceGuide({ query: 'dishwasher', category: 'dishwasher' }), null, 'too few sales to say');
  } finally { done(); }
});
