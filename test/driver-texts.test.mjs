// A driver texts the client on their stop; replies find their way back.
import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { ensureJobSchema } from '../lib/jobs.js';
import { saveCallSettings } from '../lib/delivery-calls.js';
import { sendDriverText, relayClientReply } from '../lib/driver-texts.js';
import { forgetRingCentralToken } from '../lib/ringcentral.js';
import { torontoToday } from '../lib/constants.js';

suite('lib/driver-texts');

test('delivery line first, operations number if refused, never to a stranger\'s stop', async () => {
  const { client, done } = await withTestDb();
  const env = { ...process.env };
  Object.assign(process.env, { TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM: '+12895550100',
    RC_CLIENT_ID: 'c', RC_CLIENT_SECRET: 's', RC_JWT: 'j', ALLOW_REAL_OUTBOUND: 'yes-i-mean-it' });
  forgetRingCentralToken();
  try {
    await ensureJobSchema();
    await saveCallSettings({ number: '', office: '', rcNumber: '(647) 555-0142' });
    const user = async (email) => (await client.query(`INSERT INTO users (email, name, phone, password_hash, is_driver) VALUES ($1,'Dee Driver','416-555-0111','x',true) RETURNING id`, [email])).rows[0].id;
    const me = await user('d@x.ca');
    const other = await user('e@x.ca');
    const job = (await client.query(`INSERT INTO jobs (job_number, type, status, customer_name, phone, driver_id, job_date)
      VALUES ('RS-9','delivery','on_the_way','Pat Client','905-555-0133',$1,$2) RETURNING id`, [me, torontoToday()])).rows[0].id;

    let refuse = false;
    const texted = [];
    const fetchImpl = async (url, opts) => {
      if (String(url).includes('oauth')) return { ok: true, status: 200, json: async () => ({ access_token: 't', expires_in: 600 }) };
      texted.push(JSON.parse(opts.body));
      return { ok: !refuse, status: refuse ? 403 : 200, json: async () => ({ id: 1 }) };
    };
    const sms = [];
    const send = async (m) => { sms.push(m); return { ok: true }; };
    const say = (userId, message = 'On my way') => sendDriverText({ jobId: job, userId, message }, { send, fetchImpl });

    let stranger = '';
    await say(other).catch((e) => { stranger = e.message; });
    assert(stranger.includes('not assigned'), 'another driver cannot text');

    equal((await say(me)).via, 'delivery line');
    equal(texted[0].to[0].phoneNumber, '+19055550133');
    equal(texted[0].from.phoneNumber, '+16475550142');
    equal(sms.length, 0);
    equal(await relayClientReply('+19055550133', 'ok', { send }), false);

    refuse = true;
    equal((await say(me)).via, 'operations number');
    equal(sms[0].to, '+19055550133');
    equal(await relayClientReply('+19055550133', 'Gate code 12', { send }), true);
    equal(sms[1].to, '+14165550111');
    assert(sms[1].body.includes('Gate code 12') && sms[1].body.includes('Pat Client'), 'says who and what');
    const ev = await client.query(`SELECT count(*)::int AS n FROM job_events WHERE event = 'client_text'`);
    equal(ev.rows[0].n, 2);
  } finally {
    process.env = env;
    await done();
  }
});
