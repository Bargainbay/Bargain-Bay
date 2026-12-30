// The CRM intake and screen: nothing lost, nothing doubled, a repeat enquiry is recorded rather than refused,
// and a rep only ever sees their own. All names and numbers here are invented.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { captureLead, markNotLead } from '../lib/lead-capture.js';
import { listCrm, person, updateLead, mergeLeads, bulk, exportCsv } from '../lib/crm-hub.js';
import { invoiceContact, leadsToAskAfterCancel, settleLeadAfterCancel } from '../lib/crm-hub.js';
import { createAndSendInvoice, voidInvoice } from '../lib/invoices.js';
import { logLeadActivity } from '../lib/leads.js';
import { pullLeads, pullCalls } from '../lib/lead-pull.js';
import { __resetStaffCache } from '../lib/staff.js';
import { commit, preview, readFile } from '../lib/lead-import.js';
import { readText, textFromZip } from '../lib/lead-read.js';
import { fromSheet } from '../lib/lead-sheet.js';
import { fromWhatsapp, fromVcf, fromFacebookThread, matchUnits, wantedFrom, phonesIn } from '../lib/crm-rules.js';

const OWNER = { email: 'owner@example.com', name: 'Owner', admin: true };
const REP = { email: 'rep@example.com', name: 'Rep', admin: false };
const UNITS = [
  { id: 'A-1', title: 'LG 30" Electric Range', make: 'LG', category: 'Range', price: 700, condition: 'New Open Box' },
  { id: 'A-2', title: 'Samsung 36" French Door Refrigerator', make: 'Samsung', category: 'Refrigerator', price: 1200 },
  { id: 'A-3', title: 'Bosch 24" Dishwasher', make: 'Bosch', category: 'Dishwasher', price: 500 }
];
const leads = async (client) => (await client.query('SELECT * FROM leads ORDER BY id')).rows;
const withDb = async (fn) => { const { client, done } = await withTestDb(); try { await fn(client); } finally { done(); } };
const call = (over = {}) => ({ channel: 'call', externalKey: 'k1', phone: '(416) 555-0101', message: 'Answered call', ...over });

suite('crm rules');

test('reads phone numbers and not prices or order numbers', () => {
  equal(phonesIn('call 416-555-0101 or +1 (905) 555 0199, budget $4165550101, ref 12345678901234'), ['4165550101', '9055550199']);
});
test('what they want', () => {
  equal([wantedFrom('need a dishwasher'), wantedFrom('washer and dryer'), wantedFrom('30in stove'), wantedFrom('range hood'), wantedFrom('hello')],
    ['dishwasher', 'laundry_set', 'range', 'microwave', null]);
});
test('stock match narrows by brand and size but never empties', () => {
  equal(matchUnits({ wanted: 'lg stove 30in' }, UNITS).map((u) => u.id), ['A-1']);
  equal(matchUnits({ wanted: 'miele dishwasher' }, UNITS).map((u) => u.id), ['A-3']);
});
test('WhatsApp export, iPhone and Android, across several messages', () => {
  const iphone = '[2026-12-20, 3:04:11 PM] Lead Team: Priya Shah\n[2026-12-20, 3:04:30 PM] Lead Team: 647-555-0111 wants a fridge\n[2026-12-20, 3:10:00 PM] Lead Team: ok thanks';
  const a = fromWhatsapp(iphone);
  equal([a.length, a[0].name, a[0].phone, a[0].sourceDetail, a[0].wantedCategory], [1, 'Priya Shah', '6475550111', 'Lead Team', 'refrigerator']);
  const b = fromWhatsapp('12/20/26, 3:04 p.m. - Raj: Name: Sam Lee\n416 555 0122\n12/20/26, 3:05 p.m. - Raj: Jo 4165550133 stove');
  equal(b.map((c) => c.phone), ['4165550122', '4165550133']);
});
test('contacts, spreadsheets and Meta lead export', () => {
  const v = fromVcf('BEGIN:VCARD\nFN:Ann Poe\nTEL;TYPE=CELL:+1 416 555 0144\nEND:VCARD\nBEGIN:VCARD\nFN:No Number\nEND:VCARD');
  equal(v.map((c) => [c.name, c.phone]), [['Ann Poe', '4165550144']]);
  const s = fromSheet('id\tcreated_time\tfull_name\tphone_number\twhat_do_you_need?\n1\t2026-12-01T10:00:00Z\tBo Kim\tp:+14165550155\tdryer');
  equal([s[0].name, s[0].phone, s[0].wantedCategory], ['Bo Kim', '4165550155', 'dryer']);
});
test('Facebook download thread', () => {
  const t = { title: 'Lee · LG stove', thread_path: 'inbox/x', participants: [{ name: 'Lee' }, { name: 'Me' }],
    messages: [{ sender_name: 'Me', content: 'sure', timestamp_ms: 2000 }, { sender_name: 'Lee', content: 'is the stove there? 416-555-0166', timestamp_ms: 1000 }] };
  const c = fromFacebookThread(t, 'Me');
  equal([c.name, c.phone, c.wantedCategory], ['Lee', '4165550166', 'range']);
});
test('encrypted-chat download reads the same way', () => {
  const t = { threadName: 'Lee_1', participants: ['Lee', 'Me'],
    messages: [{ senderName: 'Me', text: 'yes', timestamp: 2000 }, { senderName: 'Lee', text: 'fridge? 416-555-0166', timestamp: 1000 }] };
  const c = fromFacebookThread(t, 'Me');
  equal([c.name, c.phone, c.wantedCategory, c.message], ['Lee', '4165550166', 'refrigerator', 'fridge? 416-555-0166']);
});
test('a reader that invents a number is overruled', async () => {
  const before = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'x';
  const fetchImpl = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: '{"people":[{"name":"Kay","phone":"416-555-9999","want":"fridge"}]}' }] }) });
  const r = await readText('Kay wants a fridge', { fetchImpl });
  if (before === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = before;
  equal([r.candidates[0].name, r.candidates[0].phone], ['Kay', '']);
});
test('a zip that is not a zip says so', () => {
  let said = '';
  try { textFromZip(Buffer.from('nope')); } catch (e) { said = e.message; }
  assert(/could not be opened/.test(said));
});

suite('crm intake');

test('the same event twice adds nothing; a repeat enquiry is history, not a refusal', () => withDb(async (client) => {
  equal((await captureLead(call())).outcome, 'created');
  equal((await captureLead(call())).outcome, 'seen');
  const again = await captureLead(call({ externalKey: 'k2', channel: 'text', phone: '+14165550101', message: 'still have that fridge?', name: 'Dee' }));
  equal(again.outcome, 'repeat');
  const all = await leads(client);
  equal([all.length, all[0].contact_name, all[0].wanted_category], [1, 'Dee', 'refrigerator']);
  const acts = (await client.query('SELECT kind FROM lead_activities')).rows;
  equal(acts.length, 2);
}));

test('a lost lead that comes back reopens; junk does not', () => withDb(async (client) => {
  await captureLead(call());
  await client.query("UPDATE leads SET stage='lost', lost_reason='price'");
  await captureLead(call({ externalKey: 'k2' }));
  equal((await leads(client))[0].stage, 'new');
  await markNotLead((await leads(client))[0].id, OWNER.email);
  equal((await captureLead(call({ externalKey: 'k3' }))).outcome, 'ignored');
}));

test('old history is on record but nobody is waiting on it', () => withDb(async (client) => {
  await captureLead(call({ at: new Date(Date.now() - 90 * 86400000).toISOString() }));
  equal((await leads(client))[0].inbound_at, null);
}));

test('views, scoping, stock match, export', () => withDb(async () => {
  await captureLead(call({ name: 'Mine', message: 'looking for a stove' }), { by: REP.email, owner: REP.email });
  await captureLead(call({ externalKey: 'k2', phone: '9055550102', name: '=HYPERLINK(1)', message: 'dishwasher' }));
  const mine = await listCrm({ view: 'waiting' }, REP, { units: UNITS });
  equal([mine.rows.length, mine.rows[0].contact_name, mine.counts.all], [1, 'Mine', 1]);
  equal(mine.rows[0].matches[0].id, 'A-1');
  equal((await listCrm({ view: 'stock' }, OWNER, { units: UNITS })).total, 2);
  equal((await listCrm({ view: 'all', q: '555-0102', owner: 'pool' }, OWNER, { units: [] })).rows.length, 1);
  const theirs = (await listCrm({ view: 'all', owner: 'pool' }, OWNER, { units: [] })).rows[0].id;
  equal(await person(theirs, REP, { units: [] }), null);
  let denied = false; try { await exportCsv(REP); } catch { denied = true; }
  assert(denied);
  assert((await exportCsv(OWNER)).includes("'=HYPERLINK(1)"));
  // A rep cannot close or assign somebody else's.
  equal((await bulk([theirs], 'lost', 'price', REP)).done, 0);
  let refused = false; try { await bulk([theirs], 'assign', REP.email, REP); } catch { refused = true; }
  assert(refused);
}));

test('person view, edit clash, merge', () => withDb(async (client) => {
  await captureLead(call({ name: 'First' }));
  await captureLead({ channel: 'marketplace', externalKey: 'm1', name: 'Second', message: 'fridge?' });
  const [a, b] = await leads(client);
  let clash = null; try { await updateLead(b.id, { phone: '416 555 0101' }, OWNER); } catch (e) { clash = e.code; }
  equal(clash, 'duplicate');
  await mergeLeads(a.id, b.id, OWNER);
  const p = await person(a.id, OWNER, { units: UNITS });
  equal([(await leads(client)).length, p.lead.contact_name, p.matches[0].id], [1, 'First', 'A-2']);
  assert(p.timeline.length >= 3);
}));

test('preview writes nothing; committing the same list twice adds once', () => withDb(async (client) => {
  const list = [{ name: 'Zed', phone: '4165550177' }];
  equal((await preview(list))[0].known, null);
  equal((await leads(client)).length, 0);
  equal((await commit(list, { channel: 'whatsapp', sourceDetail: 'Team A' }, OWNER)).created, 1);
  equal((await commit(list, { channel: 'whatsapp' }, OWNER)).seen, 1);
  equal((await preview(list))[0].known, 'lead');
  equal((await leads(client))[0].source_detail, 'Team A');
}));

test('a rep’s import is theirs; personal contacts stay with the owner', () => withDb(async (client) => {
  await commit([{ name: 'R', phone: '4165550188' }], { channel: 'walk_in', assignTo: 'someone@example.com' }, REP);
  await commit((await readFile({ name: 'c.vcf', buf: Buffer.from('BEGIN:VCARD\nFN:Mum\nTEL:4165550189\nEND:VCARD') })).candidates, { channel: 'contacts' }, OWNER);
  equal((await leads(client)).map((l) => l.owner_email), [REP.email, OWNER.email]);
}));

test('automatic pull: calls, visit requests and quotes; safe to repeat', () => withDb(async (client) => {
  await client.query("INSERT INTO customers (name, phone, phone_key) VALUES ('Known', '4165550190', '+14165550190'), ('Visitor', '4165550191', '+14165550191')");
  const id = (await client.query("SELECT id FROM customers WHERE name='Visitor'")).rows[0].id;
  await client.query("INSERT INTO customer_tasks (customer_id, title, created_by) VALUES ($1, 'Visit Saturday', 'web:visit')", [id]);
  const at = new Date().toISOString();
  const rec = (n, dir, num, extra = {}) => ({ id: n, direction: dir, startTime: at, duration: 90, result: 'Accepted', from: { phoneNumber: dir === 'Inbound' ? num : '+16475550000' }, to: { phoneNumber: dir === 'Inbound' ? '+16479437714' : num }, ...extra });
  const log = async () => [
    rec('1', 'Inbound', '+14165550192', { result: 'Missed' }),
    rec('2', 'Inbound', '+14165550190'), // already a customer: service, not a lead
    rec('3', 'Inbound', '+18005550100'), // toll free
    rec('4', 'Outbound', '+14165550192', { startTime: new Date(Date.now() + 1000).toISOString() })
  ];
  const deps = { log, texts: async () => [], phoneReady: () => true };
  const first = await pullLeads(deps);
  equal([first.created, first.errors], [2, []]);
  const again = await pullLeads(deps);
  equal([again.created, again.repeat], [0, 0]);
  const all = await leads(client);
  equal(all.length, 2);
  equal(all.find((l) => l.phone_key.endsWith('0192')).stage, 'contacted');
}));

test('an answered call is not waiting on us; a missed one is; an email in the phone box is an email', () => withDb(async (client) => {
  const at = new Date().toISOString();
  const rec = (n, num, result) => ({ id: n, direction: 'Inbound', startTime: at, duration: 90, result, from: { phoneNumber: num }, to: { phoneNumber: '+16479437714' } });
  await pullLeads({ log: async () => [rec('a', '+14165550193', 'Accepted'), rec('b', '+14165550194', 'Missed')], texts: async () => [], phoneReady: () => true });
  const view = await listCrm({ view: 'waiting' }, OWNER, { units: [] });
  equal(view.rows.map((l) => l.phone.slice(-4)), ['0194']);
  await captureLead({ channel: 'cart', externalKey: 'c1', phone: 'kim@example.com' });
  const kim = (await leads(client)).at(-1);
  equal([kim.phone, kim.email], [null, 'kim@example.com']);
}));

test('a team member’s test cart is not a lead, and one already filed is removed', () => withDb(async (c) => {
  await c.query(`INSERT INTO staff_access (email, role) VALUES ('rep2@example.com','sales')`);
  __resetStaffCache();
  const { rows: [cu] } = await c.query(`INSERT INTO customers (name, email, phone) VALUES ('Sam Rep','rep2@example.com','416-555-0188') RETURNING id`);
  const task = () => c.query(`INSERT INTO customer_tasks (customer_id, title, created_by) VALUES ($1,'Abandoned cart: 1 unit','system')`, [cu.id]);
  await c.query(`INSERT INTO leads (contact_name, email, created_by) VALUES ('Sam Rep','rep2@example.com','crm:cart')`);
  await task();
  await pullLeads({ phoneReady: () => false });
  equal((await leads(c)).length, 0);
}));
test('a hair dryer is not a dryer; matches are cheapest first', () => {
  equal(wantedFrom('Shark heated comb & blow dryer'), null);
  equal(matchUnits({ wanted_category: 'dryer' }, [{ id: 'b', category: 'Dryer', price: 900, title: 'x' }, { id: 'a', category: 'Dryer', price: 300, title: 'y' }]).map((u) => u.id), ['a', 'b']);
});

test('a sale to the same phone closes the lead; a later enquiry opens it again', () => withDb(async (client) => {
  const two = 2 * 86400000;
  await captureLead(call({ at: new Date(Date.now() - two).toISOString() }));
  await listCrm({}, OWNER, { units: [] });
  equal((await leads(client))[0].stage, 'new');
  await client.query(`INSERT INTO orders (order_number, email, name, phone, delivery_method, subtotal, hst, total, status)
    VALUES ('BB-9001', 'buyer@example.com', 'Buyer', '+1 (416) 555-0101', 'pickup', 100, 13, 113, 'confirmed')`);
  await client.query(`UPDATE orders SET created_at = now() - interval '1 day'`);
  const after = await listCrm({}, OWNER, { units: [] });
  equal([after.rows.length, (await leads(client))[0].stage], [0, 'won']);
  await captureLead(call({ externalKey: 'k2', message: 'Calling again' }));
  const again = await listCrm({}, OWNER, { units: [] });
  equal([again.rows.length, (await leads(client))[0].stage], [1, 'new']);
}));

test('raising an invoice closes the lead before anyone opens the CRM, paid or not', () => withDb(async (client) => {
  await captureLead(call({ at: new Date(Date.now() - 86400000).toISOString() }));
  await createAndSendInvoice({ name: 'Buyer', email: 'buyer@example.com', phone: '416-555-0101', addHst: true, sendEmail: false,
    items: [{ kind: 'service', description: 'Delivery', amount: 100 }] });
  equal((await leads(client))[0].stage, 'won');
}));

test('a voided sale asks about the lead it closed, and takes the answer once', () => withDb(async (client) => {
  await captureLead(call({ at: new Date(Date.now() - 86400000).toISOString() }));
  const inv = await createAndSendInvoice({ name: 'Buyer', email: 'buyer@example.com', phone: '416-555-0101', addHst: true, sendEmail: false,
    items: [{ kind: 'service', description: 'Delivery', amount: 100 }] });
  const contact = await invoiceContact(inv.id);
  equal((await leadsToAskAfterCancel(contact)).length, 0);
  await voidInvoice(inv.id);
  const [ask] = await leadsToAskAfterCancel(contact);
  await settleLeadAfterCancel(ask.id, { lostReason: 'price' }, OWNER);
  const [l] = await leads(client);
  equal([l.stage, l.lost_reason], ['lost', 'price']);
  assert(await settleLeadAfterCancel(ask.id, {}, OWNER).then(() => false, () => true), 'answered once');
}));

test('a rep can log the result Closed, even on a lead marked lost', () => withDb(async (client) => {
  await captureLead(call());
  await client.query("UPDATE leads SET stage='lost', lost_reason='price'");
  await logLeadActivity((await leads(client))[0].id, { kind: 'call', outcome: 'closed' }, OWNER);
  const [l] = await leads(client);
  equal([l.stage, l.lost_reason], ['won', null]);
}));

test('a call just made shows on the lead, once', () => withDb(async () => {
  await captureLead({ channel: 'text', externalKey: 't1', phone: '416-555-0101', message: 'fridge?' });
  const log = async () => [{ id: 'z', direction: 'Outbound', startTime: new Date().toISOString(), duration: 130, result: 'Call connected',
    from: { name: 'Sam' }, to: { phoneNumber: '+14165550101' } }];
  const deps = { log, phoneReady: () => true };
  equal((await listCrm({ view: 'all' }, OWNER, { units: [] })).rows[0].last_call, null);
  equal((await pullCalls(deps)).logged, 1);
  equal((await pullCalls({ ...deps, now: new Date(Date.now() + 60000) })).logged, 0);
  const row = (await listCrm({ view: 'all' }, OWNER, { units: [] })).rows[0];
  equal([row.last_call.by, row.last_call.kind, row.stage], ['Sam', 'call', 'contacted']);
}));

suite('crm order: yesterday and today first');

test('fresh sales leads lead, fresh service follows, older ones after; a purchase does not close a service case', async () => {
  await withDb(async (client) => {
    const ago = (h) => new Date(Date.now() - h * 3600000).toISOString();
    await captureLead(call({ externalKey: 'old', phone: '4165550111', name: 'Old', at: ago(24 * 5) }));
    await captureLead(call({ externalKey: 'svc', phone: '4165550122', name: 'Service', at: ago(1) }));
    await captureLead(call({ externalKey: 'new', phone: '4165550133', name: 'Sales', at: ago(2) }));
    await client.query("UPDATE leads SET next_step = 'Service: washer lid' WHERE contact_name = 'Service'");
    await client.query("UPDATE leads SET temperature = 'hot' WHERE contact_name = 'Old'");
    await client.query("INSERT INTO orders (order_number, status, total, subtotal, hst, phone, name, email) VALUES ('BB-1','confirmed',10,9,1,'4165550122','S','s@example.com')");
    const r = await listCrm({ view: 'all' }, OWNER, { units: [] });
    equal(r.rows.map((l) => l.contact_name), ['Sales', 'Service', 'Old']);
    equal(r.rows.map((l) => l.stage), ['new', 'new', 'new']);
  });
});
