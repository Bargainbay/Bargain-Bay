// A driver's text reply is kept, passed to the owner and readable by the Manager;
// and drivers are told who to ring about delivery times.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createJob, ensureJobSchema } from '../lib/jobs.js';
import { staffReply, recentReplies } from '../lib/staff-replies.js';
import { driverRuns, callListText } from '../lib/call-list.js';
import { runToolJ } from '../lib/manager-tools-j.js';
import { PLANS } from '../lib/manager-auto-plans.js';
import { JOBS } from '../lib/manager-auto-rules.js';
import { torontoToday } from '../lib/constants.js';

suite('staff text replies and the call-your-customers list');

async function inDb(fn) {
  const { done } = await withTestDb();
  try {
    await ensureJobSchema();
    const { rows: [d] } = await query(
      `INSERT INTO users (email, name, phone, password_hash, is_driver) VALUES ('dh@x.test','Dhinesh','4165550101','x',true) RETURNING id`);
    await fn(d.id);
  } finally {
    done();
  }
}

const sink = () => { const out = []; return [out, async (m) => { out.push(m); return { ok: true }; }]; };

test('a reply is kept once, passed to the owner, and strangers and STOP are left alone', () => inDb(async () => {
  const [out, sms] = sink();
  const o = { sms, owner: '4165559999', sid: 'SM1' };
  equal(await staffReply('+14165550101', 'At Kennedy now, 20 mins', o), 'Got it, passed on.');
  assert(/Dhinesh .*texted: At Kennedy now/.test(out[0].body), out[0].body);
  equal(await staffReply('+14165550101', 'At Kennedy now, 20 mins', o), '');   // Twilio retry
  equal(out.length, 1);
  equal(await staffReply('+14165550101', 'STOP', o), null);
  equal(await staffReply('+19055550000', 'hello', o), null);
  const rows = await recentReplies({ who: 'dhin' });
  equal(rows.length, 1);
  const read = await runToolJ('staff_replies', {}, { dry: true });
  assert(/20 mins/.test(read.said), JSON.stringify(read));
}));

test('the call list names who to ring, with numbers and times', () => inDb(async (id) => {
  await createJob({ type: 'delivery', customerName: 'Ann Lee', phone: '4165550123', address: '1 Main St', city: 'Ajax', jobDate: torontoToday(), driverId: id, windowStart: '13:00', windowEnd: '15:00' });
  await createJob({ type: 'delivery', customerName: 'No Phone', address: '2 Main St', jobDate: torontoToday(), driverId: id });
  const [run] = await driverRuns(torontoToday());
  const text = callListText(run);
  assert(/Ann Lee, Ajax: .*555.0123 \(1:00pm-3:00pm\)/.test(text), text);
  assert(/no number, ask the office/.test(text), text);
  const dry = await runToolJ('text_call_list', {}, { dry: true });
  assert(dry.ok && /Dhinesh/.test(dry.said), JSON.stringify(dry));
  equal((await query(`SELECT 1 FROM staff_texts`).catch(() => ({ rows: [] }))).rows.length, 0);
  equal(JOBS.driver_call_list.defaultOn, false);
  const items = await PLANS.driver_call_list();
  equal(items.length, 1);
  assert(/call each customer/.test(items[0].body));
}));
