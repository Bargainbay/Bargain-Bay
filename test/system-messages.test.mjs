import { suite, test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { redactMessage } from '../lib/system-messages.js';
import { isThanksOnly } from '../lib/manager-auto-service.js';
import { newSince } from '../lib/whats-new.js';

suite('message log, thank-you replies and pitch screening');

test('sign-in codes and private links never reach the message log', () => {
  assert.ok(!redactMessage('Your sign-in code is 481516').includes('481516'));
  assert.ok(!redactMessage('Tap to sign in: https://dispatch.rssolutions.ca/d/abcdef123456789').includes('abcdef123456789'));
  assert.ok(!redactMessage('https://bargainbay.ca/invoice/INV-1?t=9f8e7d6c5b4a').includes('9f8e7d6c5b4a'));
  assert.equal(redactMessage('Lead not called: Jeff Johnson (289) 356-2997 - missed twice.'), 'Lead not called: Jeff Johnson (289) 356-2997 - missed twice.');
});

test('a thank-you after our answer is not an unanswered customer', () => {
  assert.ok(isThanksOnly('Thank you so much! On Mon, Dec 14, 2026 at 9:00 AM Bargain Bay wrote: can we help?'));
  assert.ok(isThanksOnly('Ok thanks'));
  assert.ok(!isThanksOnly('Thanks, but the fridge is still not cooling'));
  assert.ok(!isThanksOnly('Thanks. What time can you come?'));
  assert.ok(!isThanksOnly('My fridge stopped working'));
  assert.ok(!isThanksOnly(''));
});

test('what is new drops off after its window', () => {
  const list = [{ date: '2026-12-14', title: 'a' }, { date: '2026-10-01', title: 'b' }];
  assert.deepEqual(newSince(7, Date.parse('2026-12-15T12:00:00Z'), list).map((n) => n.title), ['a']);
});

test('a pitch is screened out only on a clear answer; doubt means customer', async () => {
  const { looksLikePitch } = await import('../lib/pitch-screen.js');
  const note = 'I built an AI receptionist that would answer your calls, can I show you?';
  const says = (text) => async () => ({ ok: true, content: [{ type: 'text', text }] });
  assert.equal(await looksLikePitch({ note }, { call: says('PITCH'), key: 'x' }), true);
  assert.equal(await looksLikePitch({ note }, { call: says('CUSTOMER'), key: 'x' }), false);
  assert.equal(await looksLikePitch({ note }, { call: async () => { throw new Error('down'); }, key: 'x' }), false);
  assert.equal(await looksLikePitch({ note: 'see the fridge' }, { call: says('PITCH'), key: 'x' }), false);
});

test('the log, the Manager tools and a pitch on the visit form, against a real database', async () => {
  const { withTestDb } = await import('./db.mjs');
  const { recordMessage } = await import('../lib/system-messages.js');
  const { runToolO } = await import('../lib/manager-tools-o.js');
  const { requestVisit } = await import('../lib/visit-requests.js');
  const { client, done } = await withTestDb();
  try {
    await recordMessage('sms', '+14165550100', { body: 'Lead not called: Jeff Johnson (289) 356-2997 - missed twice.' }, { ok: true });
    const found = await runToolO('system_messages', { q: '289-356-2997' });
    assert.equal(found.messages.length, 1);
    const sent = [];
    const send = async (m) => { sent.push(m); return { ok: true }; };
    const slots = [{ value: '2026-12-15T17:00' }];
    const body = { name: 'Liam Cook', phone: '416-555-0111', slot: slots[0].value, note: 'I built an AI receptionist, can I show it to you?' };
    assert.equal((await requestVisit({ body }, { send, slots, screen: async () => true })).ok, true);
    assert.equal(sent.length, 1);
    assert.ok(sent[0].subject.startsWith('Not sent to sales'));
    assert.deepEqual((await runToolO('leads_and_visits')).open_visit_requests, []);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM customer_tasks WHERE created_by = 'web:pitch' AND done_at IS NOT NULL")).rows[0].n, 1);
    await requestVisit({ body: { ...body, name: 'Jeff Johnson', phone: '289-356-2997', note: '' } }, { send, slots, screen: async () => false });
    const after = await runToolO('leads_and_visits');
    assert.equal(after.open_visit_requests.length, 1);
    assert.ok(Array.isArray(after.waiting_for_a_call));
  } finally { done(); }
});

test('a tech brief is texted to the assigned technician and nobody else', async () => {
  const { withTestDb } = await import('./db.mjs');
  const { techBriefs } = await import('../lib/rx-service.js');
  const { ensureJobSchema } = await import('../lib/jobs.js');
  const { client, done } = await withTestDb();
  try {
    await ensureJobSchema();
    const one = async (sql, p) => (await client.query(sql, p)).rows[0];
    const tech = await one("INSERT INTO users (email, name, phone, password_hash, is_driver) VALUES ('t@x.ca','Tech','4165550122','x',true) RETURNING id");
    const t = await one("INSERT INTO service_tickets (ticket_number, customer_name, issue) VALUES ('SC-9','Pat','not cooling') RETURNING id");
    const job = await one("INSERT INTO jobs (job_number, type, status, job_date, customer_name, address, ticket_id) VALUES ('RS-9','service_call','scheduled','2026-12-15','Pat','1 Main St',$1) RETURNING id", [t.id]);
    const sent = [];
    const send = async (m) => { sent.push(m); return { ok: true }; };
    const now = new Date('2026-12-15T10:00:00-05:00');
    assert.equal(await techBriefs(now, { send }), 0);
    await client.query('UPDATE jobs SET driver_id = $1 WHERE id = $2', [tech.id, job.id]);
    assert.equal(await techBriefs(now, { send }), 1);
    assert.equal(await techBriefs(now, { send }), 0);
    assert.ok(sent[0].to.endsWith('4165550122'));
    assert.ok(sent[0].body.includes('not cooling'));
  } finally { done(); }
});
