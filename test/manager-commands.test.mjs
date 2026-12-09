// The owner's three spoken commands, run through the same door a phone call uses.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createJob, ensureJobSchema } from '../lib/jobs.js';
import { ensureManagerSchema, runTool, managerTurn } from '../lib/manager-call.js';
import { torontoToday } from '../lib/constants.js';
import { listInvoices } from '../lib/invoices.js';
import { tryTool } from '../lib/manager-rehearse.js';

suite('manager — "dispatch it", "approve it", "tell John"');

async function onACall(fn) {
  const { done } = await withTestDb();
  try {
    await ensureManagerSchema();
    await ensureJobSchema();
    const { rows: [c] } = await query(`INSERT INTO manager_calls (to_number, trigger, status, caller) VALUES ('+1','inbound','answered','Owner') RETURNING id`);
    await fn((name, input, turn = 1) => runTool(c.id, name, input, { turn }));
  } finally {
    done();
  }
}

const driver = async (name) => (await query(
  `INSERT INTO users (email, password_hash, name, is_driver) VALUES ($1, 'x', $2, true) RETURNING id`,
  [`${name.split(' ')[0].toLowerCase()}@example.com`, name])).rows[0].id;

test("dispatch Ariel's order to Nicholas puts the stop on his run today", () => onACall(async (run) => {
  const nick = await driver('Nicholas Carter');
  await createJob({ type: 'delivery', customerName: 'Ariel Gomez', address: '1 Main St', city: 'Ajax' }, { name: 'Test' });
  const r = await run('dispatch_order', { who: 'Ariel', driver_name: 'Nicholas' });
  assert(r.ok, JSON.stringify(r));
  const { rows: [j] } = await query(`SELECT driver_id, job_date FROM jobs`);
  equal(j.driver_id, nick);
  equal(j.job_date.toISOString().slice(0, 10), torontoToday());
}));

test('two Ariels is a question, and nothing moves', () => onACall(async (run) => {
  await driver('Nicholas Carter');
  await createJob({ type: 'delivery', customerName: 'Ariel Gomez', address: '1 Main St' }, { name: 'Test' });
  await createJob({ type: 'delivery', customerName: 'Ariel Singh', address: '2 Main St' }, { name: 'Test' });
  const r = await run('dispatch_order', { who: 'Ariel', driver_name: 'Nicholas' });
  assert(/Which one/.test(r.error), JSON.stringify(r));
  const { rows } = await query(`SELECT 1 FROM jobs WHERE driver_id IS NOT NULL`);
  equal(rows.length, 0);
}));

test('approving needs his yes, and reads back what the RECORD says', () => onACall(async (run) => {
  const { rows: [a] } = await query(
    `INSERT INTO invoice_approval_requests (requested_by, requested_name, payload, payload_hash, reason, customer, total)
     VALUES ('r@example.com','Roushi','{"items":[{"description":"Fridge","amount":750}]}'::jsonb,'h','Under the floor','Rajani',847.5) RETURNING id`);
  const seen = await run('pending_approvals', {});
  equal(seen.waiting[0].askedBy, 'Roushi');
  const first = await run('decide_approval', { approval_id: a.id, decision: 'reject' }, 1);
  assert(first.needs_confirmation && /Roushi's sale to Rajani for \$847\.50/.test(first.read_back), JSON.stringify(first));
  equal((await query('SELECT status FROM invoice_approval_requests')).rows[0].status, 'pending');
  const done = await run('decide_approval', { approval_id: a.id, decision: 'reject' }, 2);
  assert(done.ok, JSON.stringify(done));
  equal((await query('SELECT status FROM invoice_approval_requests')).rows[0].status, 'rejected');
}));

test('an order that is not on the board yet is put there and assigned', () => onACall(async (run) => {
  const nick = await driver('Nicholas Carter');
  await query(`INSERT INTO orders (order_number, name, email, phone, address, city, delivery_method, status, subtotal, hst, total)
               VALUES ('BB-9001','Ariel Gomez','a@example.com','4165550100','1 Main St','Ajax','delivery','confirmed',100,13,113)`);
  const r = await run('dispatch_order', { who: 'Ariel', driver_name: 'nicholas' });
  assert(r.ok, JSON.stringify(r));
  const { rows: [j] } = await query(`SELECT j.driver_id, o.driver_id AS order_driver FROM jobs j JOIN orders o ON o.id = j.order_id`);
  equal(j.driver_id, nick);
  equal(j.order_driver, nick);
}));

test('"tell John to call Peter" is a task in John\'s name, and says if he was not texted', () => onACall(async (run) => {
  await query(`INSERT INTO employees (email, name, phone) VALUES ('john@example.com','John Tomais','4165550123')`);
  const r = await run('assign_task', { who: 'John', title: 'Call Peter 416-555-0199 about the $500 owing on INV-1' });
  assert(r.ok && r.person === 'John Tomais', JSON.stringify(r));
  assert(r.texted || /not texted/.test(r.said), r.said);
  equal((await query('SELECT owner_name FROM manager_tasks')).rows[0].owner_name, 'John Tomais');
}));

test('a practice call finds the real delivery and moves nothing', () => onACall(async (run) => {
  await driver('Nicholas Carter');
  await createJob({ type: 'delivery', customerName: 'Ariel Gomez', address: '1 Main St' }, { name: 'Test' });
  await query(`UPDATE manager_calls SET trigger = 'rehearsal'`);
  const r = await run('dispatch_order', { who: 'Ariel', driver_name: 'Nicholas' });
  assert(/would have/.test(r.said), JSON.stringify(r));
  equal((await query(`SELECT 1 FROM jobs WHERE driver_id IS NOT NULL`)).rows.length, 0);
}));

test('a turn never ends silent after a lookup fails', () => onACall(async () => {
  const had = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'test-key';
  const replies = [
    [{ type: 'text', text: 'Sending it now.' }, { type: 'tool_use', id: 't1', name: 'dispatch_order', input: { who: 'Nobody', driver_name: 'Nicholas' } }],
    []
  ];
  const fetchImpl = async () => {
    const body = { content: replies.shift() || [], usage: {}, stop_reason: 'end_turn' };
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
  try {
    const { rows: [c] } = await query('SELECT id FROM manager_calls LIMIT 1');
    const out = await managerTurn(c.id, 'dispatch it', { fetchImpl });
    assert(/driver called Nicholas|no open delivery/.test(out.say), out.say);
  } finally {
    if (had === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = had;
  }
}));

const owes = (number, name) => query(
  `INSERT INTO invoices (number, name, email, status, total, subtotal, hst) VALUES ($1, $2, $3, 'open', 113, 100, 13)`,
  [number, name, `${name.split(' ').join('.').toLowerCase()}@example.com`]);

test('two Peters who both look alike: no task goes out until he says which', () => onACall(async (run) => {
  await listInvoices();
  await owes('INV-9001', 'Peter Claydon');
  await owes('INV-9002', 'Peter Brown');
  await run('find_invoice', { q: 'Peter' }, 3);
  const task = { who: 'John', title: 'Call Peter Claydon about INV-9001' };
  const blocked = await run('assign_task', task, 3);
  assert(/2 people match/.test(blocked.error || ''), JSON.stringify(blocked));
  await run('find_invoice', { q: 'Peter' }, 4);
  const after = await run('assign_task', task, 4);
  assert(!/people match/.test(after.error || ''), JSON.stringify(after));
}));

test('a rep’s name that matches their customers’ invoices is not "which one"', () => onACall(async (run) => {
  await listInvoices();
  await owes('INV-9003', 'Ann Lee');
  await owes('INV-9004', 'Bo Kim');
  await query(`UPDATE invoices SET created_by_name = 'Roushi'`);
  await run('find_invoice', { q: 'Roushi' }, 1);
  const r = await run('assign_task', { who: 'John', title: 'Ask Roushi for the paperwork' }, 1);
  assert(!/people match/.test(r.error || ''), JSON.stringify(r));
}));

test('find_invoice lists every unpaid match, however old', () => onACall(async (run) => {
  await listInvoices();
  await owes('INV-9100', 'Sam Old');
  for (let i = 1; i <= 8; i += 1) await owes(`INV-91${10 + i}`, 'Sam Old');
  await query(`UPDATE invoices SET status = 'paid' WHERE number <> 'INV-9100'`);
  await query(`UPDATE invoices SET created_at = now() - interval '90 days' WHERE number = 'INV-9100'`);
  const r = await run('find_invoice', { q: 'Sam Old' });
  equal(r.owing_count, 1);
  equal(r.owing_invoices[0].number, 'INV-9100');
}));

test('two Peters, one with nothing paid: it goes with that one and says why', () => onACall(async (run) => {
  await listInvoices();
  await owes('INV-9201', 'Peter Claydon');
  await owes('INV-9202', 'Peter Brown');
  await query(`UPDATE invoices SET status = 'paid' WHERE number = 'INV-9202'`);
  const found = await run('find_invoice', { q: 'Peter' }, 2);
  assert(/He means Peter Claydon/.test(found.probably || ''), JSON.stringify(found.probably));
  const wrong = await run('assign_task', { who: 'John', title: 'Call Peter Brown about payment' }, 2);
  assert(/most likely means Peter Claydon/.test(wrong.error || ''), JSON.stringify(wrong));
  const right = await run('assign_task', { who: 'John', title: 'Call Peter Claydon about INV-9201' }, 2);
  assert(!/people match|most likely/.test(right.error || ''), JSON.stringify(right));
}));

test('trying a command reads the real records and changes nothing', () => onACall(async () => {
  const nick = await driver('Nicholas Carter');
  const job = await createJob({ type: 'delivery', customerName: 'Ariel Gomez', address: '1 Main St', city: 'Ajax' }, { name: 'Test' });
  const r = await tryTool('dispatch_order', { who: 'Ariel', driver_name: 'Nicholas' });
  assert(/would have/.test(r.result?.said || ''), JSON.stringify(r));
  const { rows: [j] } = await query('SELECT driver_id FROM jobs WHERE id = $1', [job.id]);
  assert(Number(j.driver_id) !== Number(nick), 'the stop must not have moved');
}));

test('a unit given as plain words is still looked for, not garbled', () => onACall(async () => {
  const r = await tryTool('send_quote', { who: 'Ann Lee', items: ['zzz fridge'] });
  assert(!/native code/.test(JSON.stringify(r)), JSON.stringify(r));
}));

test('several proposals can wait at once, and a yes to the first is not lost when a second is put after it', () => onACall(async (run) => {
  const mk = async (n) => (await query(
    `INSERT INTO invoice_approval_requests (requested_by, requested_name, payload, payload_hash, reason, customer, total)
     VALUES ('r@example.com','Roushi','{"items":[{"description":"Fridge","amount":750}]}'::jsonb,$1,'Under the floor','Cust',847.5) RETURNING id`, ['h' + n])).rows[0].id;
  const a = await mk(1); const b = await mk(2);
  assert((await run('decide_approval', { approval_id: a, decision: 'reject' }, 1)).needs_confirmation);
  assert((await run('decide_approval', { approval_id: b, decision: 'reject' }, 1)).needs_confirmation);
  // The yes arrives on a later turn for the FIRST one, spelled with different case and spacing.
  const done = await run('decide_approval', { approval_id: a, decision: ' Reject ' }, 2);
  assert(!done.needs_confirmation, JSON.stringify(done));
  // The second, proposed in the same breath, is still waiting for its own yes.
  const second = await run('decide_approval', { approval_id: b, decision: 'reject' }, 3);
  assert(!second.needs_confirmation, JSON.stringify(second));
}));

test('a tool on the quiet list runs without a read-back; the same tool off the list asks first', () => onACall(async (run) => {
  const { changePerms } = await import('../lib/manager-perms.js');
  const quiet = await run('set_tracker_status', { sku: 'A-1', status: 'Sold' }, 1);
  assert(!quiet.needs_confirmation, JSON.stringify(quiet));
  await changePerms({ action: 'quiet_off', tool: 'set_tracker_status' });
  const asked = await run('set_tracker_status', { sku: 'A-1', status: 'Sold' }, 2);
  assert(asked.needs_confirmation, JSON.stringify(asked));
  // Money is never quiet, whatever the list says.
  const money = await run('record_payment', { number: 'INV-1', amount: 10 }, 3);
  assert(money.needs_confirmation || money.error, JSON.stringify(money));
}));
