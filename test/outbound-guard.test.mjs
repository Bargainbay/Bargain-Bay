// The cross-check that runs before any machine-sent message.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { crossCheck, sameMessage, describeCheck, refusal, NOT_SEEN } from '../lib/outbound-guard.js';
import { ensureJobSchema } from '../lib/jobs.js';

suite('lib/outbound-guard');

test('sameMessage ignores case and punctuation, not meaning', () => {
  assert(sameMessage('Customer not home!', 'customer not home'));
  assert(!sameMessage('Customer not home', 'Customer is home'));
  assert(!sameMessage('', ''));
});

test('a clean stop passes and names what was checked and what was NOT', async () => {
  const { client, done } = await withTestDb();
  try {
    await ensureJobSchema();
    const j = (await client.query(`INSERT INTO jobs (job_number, type, status) VALUES ('RS-1','delivery','scheduled') RETURNING id`)).rows[0];
    const r = await crossCheck({ channel: 'dispatch', body: 'Running late', jobId: j.id });
    assert(r.ok);
    assert(r.checked.some((c) => c.includes('RS-1')));
    equal(r.notSeen.length, NOT_SEEN.length);
    assert(describeCheck(r).includes('Indeed'), 'the read-back says what was not visible');
  } finally { done(); }
});

test('a message dispatch already has is held back; a missing stop fails closed', async () => {
  const { client, done } = await withTestDb();
  try {
    await ensureJobSchema();
    const j = (await client.query(`INSERT INTO jobs (job_number, type, status) VALUES ('RS-2','delivery','scheduled') RETURNING id`)).rows[0];
    await client.query(`INSERT INTO job_events (job_id, event, detail, by_name) VALUES ($1,'note','Driver message: Customer not home','Ruban')`, [j.id]);
    const dup = await crossCheck({ channel: 'dispatch', body: 'customer not home.', jobId: j.id });
    assert(!dup.ok);
    assert(refusal(dup).includes('already told'));
    const gone = await crossCheck({ channel: 'dispatch', body: 'x', jobId: 999999 });
    assert(!gone.ok && gone.unreadable.length === 1, 'unknown stop = could not read = no send');
  } finally { done(); }
});

test('a person already in touch with the customer blocks a machine text', async () => {
  const { client, done } = await withTestDb();
  try {
    const c = (await client.query(`INSERT INTO customers (email, name, phone, phone_key) VALUES ('a@b.c','A','4165550101','+14165550101') RETURNING id`)).rows[0];
    const clear = await crossCheck({ channel: 'sms', body: 'hello', phone: '+14165550101' });
    assert(clear.ok, 'no recent contact, nothing blocks');
    await client.query(`INSERT INTO customer_activity (customer_id, kind, body, by_email, by_name) VALUES ($1,'call','Rang about the fridge','rep@x','Bishakha')`, [c.id]);
    const r = await crossCheck({ channel: 'sms', body: 'hello', phone: '+14165550101' });
    assert(!r.ok);
    assert(r.conflicts[0].includes('Bishakha'));
  } finally { done(); }
});

test('a cancelled order blocks a customer-facing message only', async () => {
  const { client, done } = await withTestDb();
  try {
    await client.query(`INSERT INTO orders (order_number, name, email, total, status) VALUES ('BB-5','A','a@b.c',1,'cancelled')`);
    assert(!(await crossCheck({ channel: 'sms', body: 'x', orderNumber: 'BB-5', customerFacing: true })).ok);
    assert((await crossCheck({ channel: 'dispatch', body: 'x', orderNumber: 'BB-5' })).ok);
    assert(!(await crossCheck({ channel: 'sms', body: 'x', orderNumber: 'BB-404', customerFacing: true })).ok, 'no such order');
  } finally { done(); }
});
