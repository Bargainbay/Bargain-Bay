// Delivery calls: only the assigned driver can place one, the number comes off
// the stop, both sides hear it is recorded, and a call-back finds that driver.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { ensureJobSchema } from '../lib/jobs.js';
import {
  saveCallSettings, recordedCallingOn, startDriverCall, connectTwiml, dialTwiml, noticeTwiml,
  inboundTwiml, screenTwiml, afterTwiml, saveRecording, syncRingCentralRecordings, recordingAudio, listDeliveryCalls, callToken, callTokenOk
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
    assert(!(await afterTwiml(id, 'no-answer')).includes('<Dial'), 'missed ends, office not rung');
    assert(!back.includes('Press 1') && back.includes('timeout="15"'), 'no screen, short ring');
    assert(!(await afterTwiml(id, 'completed')).includes('<Dial'), 'answered ends');

    await saveRecording(id, { RecordingSid: 'junk', RecordingDuration: '5' });
    await saveRecording(id, { RecordingSid: 'RE' + 'a'.repeat(32), RecordingDuration: '61' });
    const rows = await listDeliveryCalls({ jobId: j.rows[0].id });
    equal(rows.find((r) => r.id === id).duration_sec, 61);
    equal(rows.length, 2);

    // With RingCentral keys and its number saved, the call goes out that way.
    Object.assign(process.env, { RC_CLIENT_ID: 'c', RC_CLIENT_SECRET: 's', RC_JWT: 'j' });
    await saveCallSettings({ number: '(289) 555-0100', office: '(647) 555-0199', rcNumber: '(647) 555-0142' });
    const rc = [];
    let recording = [];
    const rcFetch = async (url, opts = {}) => {
      rc.push({ url, body: opts.body });
      const data = url.includes('/oauth/token') ? { access_token: 't', expires_in: 3600 }
        : url.includes('/ring-out') ? { id: 'r1' } : { records: recording };
      return { ok: true, json: async () => data };
    };
    const viaRc = await startDriverCall({ jobId: j.rows[0].id, userId: u.rows[0].id }, { fetchImpl: rcFetch });
    const out = JSON.parse(rc.find((r) => r.url.includes('/ring-out')).body);
    equal(out.from.phoneNumber, '+14165550111');
    equal(out.to.phoneNumber, '+19055550133');
    equal(out.callerId.phoneNumber, '+16475550142');
    equal(await syncRingCentralRecordings({ fetchImpl: rcFetch }), 0);
    recording = [{ startTime: new Date().toISOString(), duration: 30, to: { phoneNumber: '+19055550133' }, recording: { id: '77' } }];
    equal(await syncRingCentralRecordings({ fetchImpl: rcFetch }), 1);
    await recordingAudio(viaRc.id, { fetchImpl: rcFetch });
    assert(rc.at(-1).url.endsWith('/recording/77/content'), 'plays from RingCentral');

    // An attempt that never reached the client must not take the next call's recording.
    await client.query(`UPDATE delivery_calls SET created_at = now() - interval '4 minutes' WHERE id = $1`, [viaRc.id]);
    const second = await startDriverCall({ jobId: j.rows[0].id, userId: u.rows[0].id }, { fetchImpl: rcFetch });
    recording = [{ startTime: new Date().toISOString(), duration: 30, to: { phoneNumber: '+19055550133' }, recording: { id: '77' } }];
    equal(await syncRingCentralRecordings({ fetchImpl: rcFetch }), 1);
    const after = await listDeliveryCalls();
    equal(after.find((r) => r.id === viaRc.id).recording_sid, null);
    equal(after.find((r) => r.id === second.id).recording_sid, 'rc:77');
  } finally {
    for (const k of ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'ALLOW_REAL_OUTBOUND', 'RC_CLIENT_ID', 'RC_CLIENT_SECRET', 'RC_JWT']) {
      if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
    }
    done();
  }
});
