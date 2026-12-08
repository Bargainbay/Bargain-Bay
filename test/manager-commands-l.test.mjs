// Seven more spoken commands: access given and taken away, a new driver, a
// connected call, an email draft, a supplier price request and a warranty claim.
// No real network: fetch and Gmail are stubbed.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { ensureJobSchema, openTicket } from '../lib/jobs.js';
import { createSupplier } from '../lib/suppliers.js';
import { grantRole, __resetStaffCache } from '../lib/staff.js';
import { grantAccountant, listAccountants } from '../lib/accountants.js';
import { TOOLS_L, TIERS_L, NAMES_L, runToolL, readBackL, precheckL, bridgeTwimlL, __setDepsL } from '../lib/manager-tools-l.js';

suite('manager — access, drivers, connected calls, drafts, quotes, warranty');

const ENV = {
  VERCEL_ENV: 'production', RESEND_API_KEY: 'test-key', AUTH_SECRET: 'test-secret-for-bridge-links-1234567890',
  TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+15550000000',
  MANAGER_CALLERS: 'Ravi:4165550101', MANAGER_CALL_TO: '4165550100',
  ADMIN_EMAILS: 'boss@example.com', SALES_EMAILS: 'envsales@example.com', SALES_REP_EMAILS: '', MANAGER_VOICE_GRANTS: 'on'
};

async function inDb(fn, env = {}) {
  const before = {};
  for (const [k, v] of Object.entries({ ...ENV, ...env })) { before[k] = process.env[k]; process.env[k] = v; }
  const realFetch = globalThis.fetch;
  const net = { mail: [], calls: [], mailFails: false };
  globalThis.fetch = async (url, opts = {}) => {
    if (String(url).includes('api.resend.com')) {
      if (net.mailFails) return new Response('refused', { status: 422 });
      net.mail.push(JSON.parse(opts.body));
      return new Response('{"id":"m1"}', { status: 200 });
    }
    if (String(url).includes('api.twilio.com')) {
      net.calls.push(Object.fromEntries(new URLSearchParams(opts.body)));
      return new Response('{"sid":"CA1"}', { status: 201 });
    }
    throw new Error(`unexpected network call: ${url}`);
  };
  const { done } = await withTestDb();
  try {
    __resetStaffCache();
    await ensureJobSchema();
    const log = [];
    const run = (name, input, ctx = {}) => runToolL(name, input, { callId: 1, dept: 'gm', caller: 'Owner', ...ctx }, async (...a) => { log.push(a); });
    await fn(run, net, log);
  } finally {
    done();
    __resetStaffCache();
    __setDepsL();
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

const count = async (sql) => (await query(sql)).rows.length;
const user = (email, name, phone = null, driver = false) => query(
  `INSERT INTO users (email, name, phone, password_hash, is_driver) VALUES ($1,$2,$3,'x',$4)`, [email, name, phone, driver]);

test('names and tiers', () => {
  equal(TOOLS_L.map((t) => t.name), ['add_staff_access', 'remove_staff_access', 'add_driver', 'call_customer', 'draft_email_reply', 'request_supplier_quote', 'warranty_to_maker']);
  equal(NAMES_L.size, 7);
  equal(TIERS_L.add_staff_access, 'owner');
  equal(TIERS_L.draft_email_reply, undefined);
});

test('voice gives sales access only, and tells him', () => inDb(async (run, net) => {
  for (const role of ['admin', 'accountant', 'dispatcher', 'sales and admin']) {
    assert(/only give sales access/.test((await run('add_staff_access', { email: 'new@example.com', role })).error), role);
  }
  assert(/already has admin/.test((await run('add_staff_access', { email: 'boss@example.com' })).error));
  const dry = await run('add_staff_access', { email: 'new@example.com' }, { dry: true });
  assert(/^I would give/.test(dry.said), JSON.stringify(dry));
  equal(await count('SELECT 1 FROM staff_access'), 0);
  equal(net.mail.length, 0);
  const r = await run('add_staff_access', { email: 'New@Example.com', role: 'sales' });
  assert(r.ok && /emailed you a notice/.test(r.said), JSON.stringify(r));
  equal((await query('SELECT email, role FROM staff_access')).rows, [{ email: 'new@example.com', role: 'sales' }]);
  equal(net.mail.length, 1);
  assert(/already has sales/.test((await run('add_staff_access', { email: 'new@example.com' })).error));
}));

test('a notice that does not send is said, not hidden', () => inDb(async (run, net) => {
  net.mailFails = true;
  const r = await run('add_staff_access', { email: 'new@example.com' });
  assert(r.ok && /did NOT send/.test(r.said), JSON.stringify(r));
}));

test('removing access: database grants only, never the owner or this line', () => inDb(async (run, net) => {
  await user('sam@example.com', 'Sam Lee');
  await user('ravi@example.com', 'Ravi Kumar');
  await grantRole({ email: 'sam@example.com', role: 'sales' });
  await grantRole({ email: 'ravi@example.com', role: 'admin' });
  await grantRole({ email: 'envsales@example.com', role: 'admin' });
  await grantAccountant({ email: 'sam@example.com' });
  assert(/Vercel list/.test((await run('remove_staff_access', { who: 'boss@example.com' })).error));
  assert(/on this line/.test((await run('remove_staff_access', { who: 'Ravi' })).error));
  assert(/would STILL have sales/.test(await readBackL('remove_staff_access', { who: 'envsales@example.com' })));
  assert(/cannot find/.test((await run('remove_staff_access', { who: 'Nobody' })).error));
  assert(/^I would remove/.test((await run('remove_staff_access', { who: 'Sam' }, { dry: true })).said));
  equal(await count('SELECT 1 FROM staff_access WHERE revoked_at IS NOT NULL'), 0);
  const r = await run('remove_staff_access', { who: 'Sam' });
  assert(r.ok && /sales and accountant/.test(r.said), JSON.stringify(r));
  equal((await query(`SELECT email FROM staff_access WHERE revoked_at IS NOT NULL`)).rows, [{ email: 'sam@example.com' }]);
  equal((await listAccountants())[0].active, false);
  equal(net.mail.length, 1);
}));

test('a driver is added once: same name or same number is refused', () => inDb(async (run) => {
  assert(/ten-digit/.test((await run('add_driver', { name: 'Ardy', mobile: '12345' })).error));
  assert(/^I would add/.test((await run('add_driver', { name: 'Ardy', mobile: '416 555 0177' }, { dry: true })).said));
  equal(await count('SELECT 1 FROM users WHERE is_driver'), 0);
  const r = await run('add_driver', { name: 'Ardy', mobile: '416 555 0177' });
  assert(r.ok, JSON.stringify(r));
  assert(/already drives/.test((await precheckL('add_driver', { name: 'Ardy', mobile: '4165550188' })).error));
  assert(/already belongs to the driver/.test((await precheckL('add_driver', { name: 'Someone Else', mobile: '4165550177' })).error));
  await user('pat@example.com', 'Pat Jones', '4165550199');
  assert(/in the name of Pat Jones/.test((await precheckL('add_driver', { name: 'Ruban', mobile: '4165550199' })).error));
  equal(await count('SELECT 1 FROM users WHERE is_driver'), 1);
}));

const order = (n, name, phone) => query(
  `INSERT INTO orders (order_number, name, email, phone, delivery_method, status, subtotal, hst, total)
   VALUES ($1,$2,'c@example.com',$3,'pickup','confirmed',100,13,113) RETURNING id`, [n, name, phone]);

test('a connected call rings OUR number first and needs a key press', () => inDb(async (run, net) => {
  await order('BB-1', 'Peter <Dial> & Co', '(647) 555-0142');
  await order('BB-2', 'Peter Singh', '6475550143');
  assert(/Which one/.test((await precheckL('call_customer', { who: 'Peter' })).error));
  assert(/no phone number/.test((await precheckL('call_customer', { who: 'Zed' })).error));
  assert(/no phone number/.test((await precheckL('call_customer', { who: '9055550000' })).error));
  assert(/647.*555.*0142/.test(await readBackL('call_customer', { who: '6475550142' })));
  assert((await run('call_customer', { who: '6475550142' }, { dry: true })).ok);
  equal(net.calls.length, 0);

  const r = await run('call_customer', { who: '6475550142' }, { caller: 'Ravi' });
  assert(r.ok && /NOT been called yet/.test(r.said), JSON.stringify(r));
  equal(net.calls[0].To, '+14165550101');
  const twiml = net.calls[0].Twiml;
  assert(!/<Dial|<Number/.test(twiml), `the customer must not be dialled before a key: ${twiml}`);

  const action = new URL(twiml.match(/action="([^"]+)"/)[1].replace(/&amp;/g, '&'));
  equal(action.pathname, '/api/manager/bridge');
  const p = Object.fromEntries(action.searchParams);
  assert(/<Number>\+16475550142<\/Number>/.test(bridgeTwimlL({ ...p, digits: '1' })));
  assert(!/<Dial/.test(bridgeTwimlL({ ...p, digits: '2' })));
  assert(!/<Dial/.test(bridgeTwimlL({ ...p, n: '+19005550000', digits: '1' })));
  assert(!/<Dial/.test(bridgeTwimlL({ ...p, exp: '1', digits: '1' })));

  await run('call_customer', { who: '6475550142' });
  equal(net.calls[1].To, '+14165550100');
}));

test('no real call outside production', () => inDb(async (run, net) => {
  await order('BB-1', 'Peter Singh', '6475550143');
  const r = await run('call_customer', { who: 'Peter' });
  assert(/Nobody was called/.test(r.error), JSON.stringify(r));
  equal(net.calls.length, 0);
}, { VERCEL_ENV: 'preview' }));

function fakeGmail(emails, { draftFails = false } = {}) {
  const drafts = [];
  __setDepsL({
    gmail: async () => ({
      gmailConfigured: () => true, inboxes: () => ['sales@example.com'],
      listRecent: async () => ({ emails }),
      readEmail: async (box, id) => ({ ...emails.find((e) => e.id === id), threadId: 't1', messageId: '<a@b>', references: '', body: 'Is the fridge still available?' })
    }),
    createDraft: async (box, d) => { if (draftFails) throw new Error('no scope'); drafts.push({ box, ...d }); return { id: 'd1' }; }
  });
  return drafts;
}
const MAIL = { id: 'e1', threadId: 't1', from: 'Jo <jo@example.com>', subject: 'Fridge', date: '2026-12-01' };

test('an email reply is a draft, never a send', () => inDb(async (run, net) => {
  const drafts = fakeGmail([MAIL]);
  assert(/What should the reply say/.test((await run('draft_email_reply', { about: 'Jo' })).error));
  assert((await run('draft_email_reply', { about: 'Jo', reply: 'Yes it is.' }, { dry: true })).ok);
  equal(drafts.length, 0);
  const r = await run('draft_email_reply', { about: 'Jo', reply: 'Yes it is.' });
  assert(r.ok && /NOT been sent/.test(r.said), JSON.stringify(r));
  equal([drafts[0].to, drafts[0].subject, drafts[0].body], ['jo@example.com', 'Re: Fridge', 'Yes it is.']);
  equal(net.mail.length, 0);
}));

test('if Gmail will not take the draft, the text goes to him and not the sender', () => inDb(async (run, net) => {
  fakeGmail([MAIL], { draftFails: true });
  const r = await run('draft_email_reply', { about: 'Jo', reply: 'Yes it is.' });
  assert(r.ok && /emailed you the text/.test(r.said), JSON.stringify(r));
  equal(net.mail.length, 1);
  assert(!net.mail[0].to.includes('jo@example.com'));
  net.mailFails = true;
  assert(/could not save the draft/.test((await run('draft_email_reply', { about: 'Jo', reply: 'Yes.' })).error));
}));

test('a price request goes only to a supplier with an email', () => inDb(async (run, net) => {
  await createSupplier({ name: 'SecondShop', email: 'orders@secondshop.example' });
  await createSupplier({ name: 'Abi' });
  assert(/no email/.test((await precheckL('request_supplier_quote', { supplier: 'Abi', items: ['fridge'] })).error));
  assert(/do not have a supplier/.test((await precheckL('request_supplier_quote', { supplier: 'Nope', items: ['x'] })).error));
  const input = { supplier: 'second shop', items: ['2 x LG <WM3400CW>'] };
  assert(/orders@secondshop\.example/.test(await readBackL('request_supplier_quote', input)));
  await run('request_supplier_quote', input, { dry: true });
  equal(net.mail.length, 0);
  const r = await run('request_supplier_quote', input);
  assert(r.ok, JSON.stringify(r));
  equal(net.mail[0].to, ['orders@secondshop.example']);
  assert(net.mail[0].html.includes('&lt;WM3400CW&gt;'));
  net.mailFails = true;
  assert(/has not been asked/.test((await run('request_supplier_quote', input)).error));
}));

test('a warranty claim goes to the office unless he gives the maker, and is noted', () => inDb(async (run, net) => {
  const t = await openTicket({ customerName: 'Mary Chen', phone: '4165550123', address: '9 Elm St', appliance: 'LG washer', issue: 'Will not drain' });
  assert(/serial/.test((await precheckL('warranty_to_maker', { call: 'Mary', model: 'WM3400CW' })).error));
  const input = { call: t.ticket_number, make: 'LG', model: 'WM3400CW', serial: '305TNAB1' };
  assert(/office to forward, not to the maker/.test(await readBackL('warranty_to_maker', input)));
  await run('warranty_to_maker', input, { dry: true });
  equal(net.mail.length, 0);
  net.mailFails = true;
  assert(/nothing was noted/.test((await run('warranty_to_maker', input)).error));
  equal((await query('SELECT issue FROM service_tickets')).rows[0].issue, 'Will not drain');
  net.mailFails = false;
  const r = await run('warranty_to_maker', input);
  assert(r.ok && /maker has not been sent it/.test(r.said) && /noted it on SC-/.test(r.said), JSON.stringify(r));
  const issue = (await query('SELECT issue FROM service_tickets')).rows[0].issue;
  assert(/^Will not drain\n\[Warranty claim .*NOT yet sent to the maker\]$/.test(issue), issue);
  assert(!/Mary|Elm|4165550123/.test(net.mail[0].html), 'no customer details to a maker');
  assert(/already has a warranty claim/.test((await run('warranty_to_maker', input)).error));
  const again = await run('warranty_to_maker', { ...input, maker_email: 'claims@lg.example', again: true });
  assert(again.ok, JSON.stringify(again));
  equal(net.mail[1].to, ['claims@lg.example']);
  assert(!net.mail[1].html.includes('[Warranty claim'));
  equal(net.mail.length, 3);
}));

test('giving a login by phone is off unless the owner switched it on', () => inDb(async (run) => {
  const r = await run('add_staff_access', { email: 'new@example.com' });
  assert(/switched off/.test(r.error || ''), JSON.stringify(r));
}, { MANAGER_VOICE_GRANTS: '' }));
