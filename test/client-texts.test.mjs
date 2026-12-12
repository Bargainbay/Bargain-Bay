// A client's text to the delivery line reaches today's driver, once.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { ensureJobSchema } from '../lib/jobs.js';
import { saveCallSettings } from '../lib/delivery-calls.js';
import { forwardClientTexts } from '../lib/client-texts.js';
import { forgetRingCentralToken } from '../lib/ringcentral.js';
import { torontoToday } from '../lib/constants.js';

suite('lib/client-texts');

test('forwarded to the stop driver once; strangers stay with the office; a failed send retries', async () => {
  const { client, done } = await withTestDb();
  const env = { ...process.env };
  Object.assign(process.env, { TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+12895550100',
    RC_CLIENT_ID: 'c', RC_CLIENT_SECRET: 's', RC_JWT: 'j', ALLOW_REAL_OUTBOUND: 'yes-i-mean-it' });
  forgetRingCentralToken();
  try {
    await ensureJobSchema();
    await saveCallSettings({ number: '', office: '', rcNumber: '(647) 555-0142' });
    const u = await client.query(`INSERT INTO users (email, name, phone, password_hash, is_driver) VALUES ('d@x.ca','Dee','416-555-0111','x',true) RETURNING id`);
    await client.query(`INSERT INTO jobs (job_number, type, status, customer_name, phone, driver_id, job_date)
      VALUES ('RS-9','delivery','scheduled','Pat Client','905-555-0133',$1,$2)`, [u.rows[0].id, torontoToday()]);

    const text = (id, from, to = '+16475550142') => ({ id, subject: 'Gate code is 12', creationTime: new Date().toISOString(),
      from: { phoneNumber: from }, to: [{ phoneNumber: to }] });
    const records = [text(1, '+19055550133'), text(2, '+14375550000'), text(3, '+19055550133', '+16475550999')];
    const fetchImpl = async (url) => ({ ok: true, status: 200,
      json: async () => (String(url).includes('oauth') ? { access_token: 't', expires_in: 600 } : { records }) });

    const failing = await forwardClientTexts({ fetchImpl, send: async () => ({ ok: false }) });
    equal(failing.failed, 1);

    const sent = [];
    const send = async (m) => { sent.push(m); return { ok: true }; };
    equal((await forwardClientTexts({ fetchImpl, send })).forwarded, 1);
    equal(sent.length, 1);
    equal(sent[0].to, '+14165550111');
    assert(sent[0].body.includes('Pat Client') && sent[0].body.includes('Gate code is 12'), 'says who and what');
    equal((await forwardClientTexts({ fetchImpl, send })).forwarded, 0);
    equal(sent.length, 1);
  } finally {
    process.env = env;
    await done();
  }
});
