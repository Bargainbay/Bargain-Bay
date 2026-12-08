// Delivery calls: only the assigned driver can place one, the number comes off
// the stop, both sides hear it is recorded, and a call-back finds that driver.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { ensureJobSchema } from '../lib/jobs.js';
import {
  saveCallSettings, recordedCallingOn, startDriverCall, connectTwiml, dialTwiml, noticeTwiml,
  inboundTwiml, screenTwiml, afterTwiml, saveRecording, listDeliveryCalls, callToken, callTokenOk
} from '../lib/delivery-calls.js';

suite('lib/delivery-calls');

test('a recorded call from stop to client and back again', async () => {
  const { client, done } = await withTestDb();
  const env = { ...process.env };
  Object.assign(process.env, { TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'tok', ALLOW_REAL_OUTBOUND: 'yes-i-mean-it' });
  try {
    await ensureJobSchema();
    equal(await recordedCallingOn(), false);
    let threw = false;
    try { await saveCallSettings({ number: '123' }); } catch { threw = true; }
    assert(threw, 'short number refused');
    await saveCallSettings({ number: '(289) 555-0100', office: '(647) 555-0199' });
    equal(await recordedCallingOn(), true);

    const u = await client.query(`INSERT INTO users (email, name, phone, password_hash, is_driver) VALUES ('d@x.ca','Dee','416-555-0111','x',true) RETURNING id`);
    const other = await client.query(`INSERT INTO users (email, name, phone, password_hash, is_driver) VALUES ('o@x.ca','Oh','416-555-0122','x',true) RETURNING id`);
    const j = await client.query(`INSERT INTO jobs (job_number, type, status, customer_name, phone, driver_id) VALUES ('RS-9','delivery','scheduled','Pat Client','905-555-0133',$1) RETURNING id`, [u.rows[0].id]);

    const sent = [];
    const fetchImpl = async (url, opts) => { sent.push(Object.fromEntries(new URLSearchParams(opts.body))); return { ok: true, json: async () => ({ sid: 'CA1' }) }; };

    threw = false;
    try { await startDriverCall({ jobId: j.rows[0].id, userId: other.rows[0].id }, { fetchImpl }); } catch { threw = true; }
    assert(threw, 'another driver cannot ring this client');
    equal(sent.length, 0);

    const { id } = await startDriverCall({ jobId: j.rows[0].id, userId: u.rows[0].id }, { fetchImpl });
    equal(sent[0].To, '+14165550111');
    equal(sent[0].From, '+12895550100');
    assert(callTokenOk(id, callToken(id)) && !callTokenOk(id, 'nope'), 'token checked');

    assert((await connectTwiml(id)).includes('recorded'), 'driver told');
    assert(!(await dialTwiml(id, '2')).includes('<Dial'), 'only a 1 dials');
    const dial = await dialTwiml(id, '1');
    assert(dial.includes('+19055550133') && dial.includes('record-from-answer-dual') && dial.includes('callerId="+12895550100"'), 'records and shows our number');
    assert(noticeTwiml().includes('recorded'), 'client told');

    const back = await inboundTwiml('+19055550133', 'CA2');
    assert(back.includes('+14165550111') && back.includes('recorded'), 'call-back reaches the driver who called');
    const stranger = await inboundTwiml('+14375550000', 'CA3');
    assert(stranger.includes('+16475550199') && !stranger.includes('+14165550111'), 'strangers reach the office');

    assert(screenTwiml(id, null).includes('Press 1'), 'driver screened');
    assert(screenTwiml(id, '1').endsWith('<Response></Response>'), '1 joins');
    assert((await afterTwiml(id, 'no-answer')).includes('+16475550199'), 'missed goes to office');
    assert(!(await afterTwiml(id, 'completed')).includes('<Dial'), 'answered ends');

    await saveRecording(id, { RecordingSid: 'junk', RecordingDuration: '5' });
    await saveRecording(id, { RecordingSid: 'RE' + 'a'.repeat(32), RecordingDuration: '61' });
    const rows = await listDeliveryCalls({ jobId: j.rows[0].id });
    equal(rows.find((r) => r.id === id).duration_sec, 61);
    equal(rows.length, 2);
  } finally {
    for (const k of ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'ALLOW_REAL_OUTBOUND']) {
      if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
    }
    done();
  }
});
