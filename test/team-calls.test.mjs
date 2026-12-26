import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { sweepTeamCalls } from '../lib/team-calls.js';
import { callerContext } from '../lib/receptionist-extra.js';
import { upsertCustomer } from '../lib/customers.js';
import { addTask } from '../lib/crm.js';

suite('team calls — a call already made is seen');

test('a real conversation closes the follow-up; a ring-out only goes on the record', async () => {
  const db = await withTestDb();
  try {
    const a = await upsertCustomer({ phone: '+14165550111', name: 'Ann Lee' });
    const b = await upsertCustomer({ phone: '+14165550122', name: 'Bo Kim' });
    await addTask({ customerId: a, title: 'Call back: stove', createdBy: 'phone receptionist' });
    await addTask({ customerId: b, title: 'Collect INV-1', note: 'Ring them and ask.', createdBy: 'manager@bargainbay.ca' });
    const at = new Date(Date.now() + 60000).toISOString();
    const log = async () => [
      { id: '1', direction: 'Outbound', to: { phoneNumber: '+14165550111' }, from: { name: 'Roushi' }, startTime: at, duration: 200, result: 'Call connected' },
      { id: '2', direction: 'Outbound', to: { phoneNumber: '+14165550122' }, startTime: at, duration: 15, result: 'No Answer' }
    ];
    const r = await sweepTeamCalls({ now: new Date(Date.now() + 120000), log, ready: () => true });
    equal([r.logged, r.closed], [2, 1]);
    const { rows } = await query('SELECT title FROM customer_tasks WHERE done_at IS NULL');
    equal(rows.map((x) => x.title), ['Collect INV-1']);
    const ann = await callerContext('+14165550111');
    assert(/already spoke with them/.test(ann.caller_context), ann.caller_context);
    const bo = await callerContext('+14165550122');
    assert(/tried to reach them/.test(bo.caller_context), bo.caller_context);
  } finally { db.done(); }
});

test('a reschedule the team has since talked through on the phone is closed', async () => {
  const db = await withTestDb();
  try {
    const a = await upsertCustomer({ phone: '+14165550133', name: 'Arthur' });
    await addTask({ customerId: a, title: 'Reschedule delivery BB-1611: after 4', note: 'Taken by the phone receptionist.', createdBy: 'phone receptionist' });
    const log = async () => [{ id: '9', direction: 'Outbound', to: { phoneNumber: '+14165550133' }, startTime: new Date(Date.now() + 60000).toISOString(), duration: 120, result: 'Call connected' }];
    equal((await sweepTeamCalls({ now: new Date(Date.now() + 120000), log, ready: () => true })).closed, 1);
  } finally { db.done(); }
});
