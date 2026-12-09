// Delivery calls, recorded.
//
// A driver ringing a client from their own mobile leaves no trace, so when the
// two disagree about what was said there is nothing to check. Here the driver
// taps Call on the stop, Twilio rings the DRIVER, the driver presses 1, and the
// client is dialled from the delivery number with the call recorded. A client
// who rings that number back reaches the driver who called them, recorded too,
// and the office if the driver does not pick up.
//
// Both ends are told it is recorded. Do not remove that.
//
// "Press 1" is not politeness: without it a driver's voicemail answers and the
// client is dialled into a recording of nobody.
import crypto from 'crypto';
import { hasDb, query } from './db';
import { getSetting, setSetting } from './settings';
import { outbound } from './environment';
import { phoneKey, SALES_PHONE_TEL } from './constants';
import { brandFor } from './brands';
import { ringCentralKeys, ringOut, recordedCalls, recordingContent } from './ringcentral';

const base = () => brandFor('rs_solutions').url();
export const hookUrl = (step, qs = '') => `${base()}/api/delivery-calls/${step}${qs ? `?${qs}` : ''}`;

let _schema = null;
export function ensureCallSchema() {
  if (!hasDb()) return Promise.resolve();
  if (!_schema) {
    _schema = query(`
      CREATE TABLE IF NOT EXISTS delivery_calls (
        id serial PRIMARY KEY,
        job_id integer,
        driver_id integer,
        driver_name text,
        direction text NOT NULL DEFAULT 'out',
        customer_name text,
        customer_phone text NOT NULL,
        driver_phone text,
        call_sid text,
        recording_sid text,
        duration_sec integer,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_delivery_calls_phone ON delivery_calls (customer_phone, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_delivery_calls_job ON delivery_calls (job_id);
    `).catch((e) => { _schema = null; throw e; });
  }
  return _schema;
}

const twilioKeys = () => !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN);

// The number clients see. Set by an admin on /admin/delivery-calls; blank means
// the feature is off and drivers dial from their own phones as before.
export async function deliveryNumber() {
  const raw = process.env.DELIVERY_CALL_FROM || await getSetting('delivery_call_number', '');
  return phoneKey(raw) || '';
}
export async function officeNumber() {
  return phoneKey(await getSetting('delivery_call_office', '')) || SALES_PHONE_TEL;
}
// A RingCentral number here (and the RingCentral keys) means driver calls go out
// through RingCentral so the client's screen shows its caller name. The Twilio
// number still answers call-backs.
export async function ringCentralNumber() {
  return phoneKey(await getSetting('delivery_call_rc_number', '')) || '';
}
const ringCentralOn = async () => ringCentralKeys() && !!(await ringCentralNumber());
export async function recordedCallingOn() {
  return (await ringCentralOn()) || (twilioKeys() && !!(await deliveryNumber()));
}
// Every stop list sent to a driver must go through this, the first page render
// included: a stop without the flag draws a plain tel: link, which dials from
// the driver's own phone and records nothing.
export async function markRecordedCalls(day) {
  if (await recordedCallingOn().catch(() => false)) {
    for (const list of [day.stops, day.earlier, day.tomorrow]) for (const st of list || []) st.recordedCalls = true;
  }
  return day;
}
export async function saveCallSettings({ number, office, rcNumber }) {
  const n = String(number || '').trim();
  const o = String(office || '').trim();
  const bad = (v) => v && !/^\+1\d{10}$/.test(phoneKey(v) || '');
  const r = String(rcNumber || '').trim();
  if (bad(n) || bad(o) || bad(r)) throw new Error('Enter a 10-digit phone number, or leave it blank.');
  if (n && o && phoneKey(n) === phoneKey(o)) throw new Error('The office number cannot be the delivery number itself.');
  await setSetting('delivery_call_number', n ? phoneKey(n) : '');
  await setSetting('delivery_call_office', o ? phoneKey(o) : '');
  if (rcNumber != null) await setSetting('delivery_call_rc_number', r ? phoneKey(r) : '');
}

export function callToken(id) {
  const secret = process.env.AUTH_SECRET || process.env.TWILIO_AUTH_TOKEN || 'delivery';
  return crypto.createHmac('sha256', secret).update(`delivery-call:${id}`).digest('hex').slice(0, 32);
}
export function callTokenOk(id, token) {
  const a = Buffer.from(callToken(id));
  const b = Buffer.from(String(token || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Ring the driver so they can be connected to this stop's client.
 * The number dialled comes off the JOB, never from the phone's request.
 */
export async function startDriverCall({ jobId, userId, end = 'customer' }, { fetchImpl = fetch } = {}) {
  await ensureCallSchema();
  const from = await deliveryNumber();
  const viaRc = await ringCentralOn();
  if (!viaRc && (!twilioKeys() || !from)) throw new Error('Recorded calling is not switched on yet.');
  const { rows } = await query(
    `SELECT j.id, j.customer_name, j.phone, j.pickup_name, j.pickup_company, j.pickup_phone,
            u.name AS driver_name, u.phone AS driver_phone
       FROM jobs j JOIN users u ON u.id = $2
      WHERE j.id = $1 AND $2 IN (j.driver_id, j.driver2_id)`,
    [Number(jobId), Number(userId)]
  );
  const j = rows[0];
  if (!j) throw new Error('That stop is not assigned to you.');
  const pickup = end === 'pickup';
  const to = phoneKey(pickup ? j.pickup_phone : j.phone);
  if (!to) throw new Error('There is no phone number on this stop.');
  const me = phoneKey(j.driver_phone);
  if (!me) throw new Error('The office has no mobile number for you. Ask them to add it.');
  const recent = await query(
    `SELECT count(*)::int AS n FROM delivery_calls WHERE driver_id = $1 AND created_at > now() - interval '10 minutes'`,
    [Number(userId)]
  );
  if (recent.rows[0].n >= 15) throw new Error('Too many calls in a few minutes. Wait a moment.');
  const gate = outbound('voice');
  if (!gate.allowed) throw new Error(gate.reason);

  const name = (pickup ? (j.pickup_name || j.pickup_company) : j.customer_name) || '';
  const ins = await query(
    `INSERT INTO delivery_calls (job_id, driver_id, driver_name, customer_name, customer_phone, driver_phone)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [j.id, Number(userId), j.driver_name, name, to, me]
  );
  const id = ins.rows[0].id;
  if (viaRc) {
    try {
      const ref = await ringOut({ from: me, to, callerId: await ringCentralNumber() }, fetchImpl);
      await query('UPDATE delivery_calls SET call_sid = $2 WHERE id = $1', [id, `rc:${ref}`]);
    } catch (e) {
      await query('DELETE FROM delivery_calls WHERE id = $1', [id]);
      console.error('delivery call failed', e.message);
      throw new Error('The call could not be started.');
    }
    return { id, ringing: me };
  }
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ To: me, From: from, Url: hookUrl('connect', `id=${id}&t=${callToken(id)}`), Timeout: '30' }).toString()
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    await query('DELETE FROM delivery_calls WHERE id = $1', [id]);
    console.error('delivery call failed', res.status, data.message);
    throw new Error('The call could not be started.');
  }
  await query('UPDATE delivery_calls SET call_sid = $2 WHERE id = $1', [id, data.sid || null]);
  return { id, ringing: me };
}

// ── TwiML ───────────────────────────────────────────────────────────────────
const x = (s) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
const doc = (inner) => `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;
const say = (s) => `<Say voice="Polly.Joanna">${x(s)}</Say>`;
const record = (id) => `record="record-from-answer-dual" recordingStatusCallback="${x(hookUrl('recording', `id=${id}&t=${callToken(id)}`))}"`;

async function callRow(id) {
  const { rows } = await query('SELECT * FROM delivery_calls WHERE id = $1', [Number(id)]);
  return rows[0] || null;
}

// The driver has picked up: ask for a 1.
export async function connectTwiml(id) {
  const c = await callRow(id);
  if (!c) return doc(say('That call is no longer available.') + '<Hangup/>');
  const who = (c.customer_name || 'your client').split(/\s+/)[0];
  const action = x(hookUrl('dial', `id=${c.id}&t=${callToken(c.id)}`));
  return doc(`<Gather numDigits="1" timeout="8" action="${action}">${say(`Press 1 to call ${who}. This call is recorded.`)}</Gather><Hangup/>`);
}

export async function dialTwiml(id, digits) {
  const c = await callRow(id);
  if (!c || digits !== '1') return doc('<Hangup/>');
  const from = await deliveryNumber();
  const whisper = x(hookUrl('notice', `id=${c.id}&t=${callToken(c.id)}`));
  return doc(`<Dial callerId="${x(from)}" timeout="35" ${record(c.id)}><Number url="${whisper}">${x(c.customer_phone)}</Number></Dial>`);
}

// Played to the client who has just answered, before the two are joined.
export const noticeTwiml = () => doc(say('This call is recorded.'));

// A client ringing the delivery number back.
export async function inboundTwiml(fromRaw, callSid) {
  await ensureCallSchema();
  const from = phoneKey(fromRaw);
  const office = await officeNumber();
  const line = await deliveryNumber();
  let last = null;
  if (from) {
    const { rows } = await query(
      `SELECT * FROM delivery_calls WHERE customer_phone = $1 AND driver_phone IS NOT NULL
          AND created_at >= date_trunc('day', now() AT TIME ZONE 'America/Toronto') AT TIME ZONE 'America/Toronto' ORDER BY created_at DESC, id DESC LIMIT 1`,
      [from]
    );
    last = rows[0] || null;
  }
  const ins = await query(
    `INSERT INTO delivery_calls (job_id, driver_id, driver_name, direction, customer_name, customer_phone, driver_phone, call_sid)
     VALUES ($1,$2,$3,'in',$4,$5,$6,$7) RETURNING id`,
    [last?.job_id ?? null, last?.driver_id ?? null, last?.driver_name ?? null, last?.customer_name ?? null,
      from || 'withheld', last?.driver_phone ?? null, callSid || null]
  );
  const id = ins.rows[0].id;
  if (!last) {
    return doc(say('Sorry, this number can only reach your driver on the day of your delivery. Please contact Bargain Bay directly.') + '<Hangup/>');
  }
  const after = x(hookUrl('after', `id=${id}&t=${callToken(id)}`));
  // No press-1 screen: it dropped calls whenever a driver did not hear or press
  // it in time. Ringing 15s ends before carrier voicemail (~20s) answers.
  return doc(say('This call is recorded.')
    + `<Dial${from ? ` callerId="${x(from)}"` : ''} timeout="15" action="${after}" ${record(id)}><Number>${x(last.driver_phone)}</Number></Dial>`);
}

// The driver must press 1 to take a callback, so voicemail cannot swallow it.
export function screenTwiml(id, digits) {
  if (digits === '1') return doc('');
  if (digits != null) return doc('<Hangup/>');
  const action = x(hookUrl('screen', `id=${id}&t=${callToken(id)}`));
  return doc(`<Gather numDigits="1" timeout="8" action="${action}">${say('A client is calling back. This call is recorded. Press 1 to answer.')}</Gather><Hangup/>`);
}

// Driver did not take it. The office does not answer these.
export async function afterTwiml(id, status) {
  if (status === 'completed') return doc('<Hangup/>');
  return doc(say('Sorry, we could not connect you right now. Please try again in a few minutes.') + '<Hangup/>');
}

export async function saveRecording(id, { RecordingSid, RecordingDuration }) {
  if (!/^RE[0-9a-f]{32}$/i.test(String(RecordingSid || ''))) return;
  await query('UPDATE delivery_calls SET recording_sid = $2, duration_sec = $3 WHERE id = $1',
    [Number(id), RecordingSid, Number(RecordingDuration) || 0]);
}

// RingCentral does not tell us when a recording is ready, so the calls page
// asks its call log and matches on the client's number and the time. Its call
// starts the moment we ask for it, so the window is tight: a wide one let an
// abandoned attempt take the recording of the call made four minutes later.
const EARLY_MS = 60000;
const LATE_MS = 120000;
export async function syncRingCentralRecordings({ fetchImpl = fetch } = {}) {
  if (!ringCentralKeys()) return 0;
  await ensureCallSchema();
  const { rows } = await query(
    `SELECT id, customer_phone, created_at, recording_sid FROM delivery_calls
      WHERE call_sid LIKE 'rc:%' AND created_at > now() - interval '30 days'
      ORDER BY created_at`
  );
  const open = rows.filter((c) => !c.recording_sid);
  if (!open.length) return 0;
  const log = (await recordedCalls(new Date(open[0].created_at).getTime() - 600000, fetchImpl)).filter((r) => r.recording?.id);
  const gapOf = (r, c) => new Date(r.startTime).getTime() - new Date(c.created_at).getTime();
  const fits = (gap) => gap > -EARLY_MS && gap < LATE_MS;

  // Let go of a recording that belongs to a different attempt.
  const used = new Set();
  for (const c of rows.filter((x) => x.recording_sid)) {
    const r = log.find((l) => `rc:${l.recording.id}` === c.recording_sid);
    if (r && !fits(gapOf(r, c))) {
      await query('UPDATE delivery_calls SET recording_sid = NULL, duration_sec = NULL WHERE id = $1', [c.id]);
      open.push(c);
    } else used.add(c.recording_sid);
  }

  // Closest pairs first, so two quick attempts cannot swap recordings.
  const pairs = [];
  for (const c of open) {
    for (const r of log) {
      const gap = gapOf(r, c);
      if (fits(gap) && [r.to?.phoneNumber, r.from?.phoneNumber].some((p) => p && phoneKey(p) === c.customer_phone)) {
        pairs.push({ c, r, gap: Math.abs(gap) });
      }
    }
  }
  const done = new Set();
  for (const { c, r } of pairs.sort((x, y) => x.gap - y.gap)) {
    const sid = `rc:${r.recording.id}`;
    if (done.has(c.id) || used.has(sid)) continue;
    done.add(c.id);
    used.add(sid);
    await query('UPDATE delivery_calls SET recording_sid = $2, duration_sec = $3 WHERE id = $1',
      [c.id, sid, Number(r.duration) || 0]);
  }
  return done.size;
}

export async function listDeliveryCalls({ jobId = null, limit = 200 } = {}) {
  await ensureCallSchema();
  const { rows } = await query(
    `SELECT c.id, c.job_id, c.direction, c.driver_name, c.customer_name, c.customer_phone,
            c.recording_sid, c.duration_sec, c.created_at, j.job_number
       FROM delivery_calls c LEFT JOIN jobs j ON j.id = c.job_id
      ${jobId ? 'WHERE c.job_id = $2' : ''}
      ORDER BY c.created_at DESC, c.id DESC LIMIT $1`,
    jobId ? [limit, Number(jobId)] : [limit]
  );
  return rows;
}

export async function recordingAudio(id, { fetchImpl = fetch } = {}) {
  await ensureCallSchema();
  const c = await callRow(id);
  if (!c?.recording_sid) return null;
  if (c.recording_sid.startsWith('rc:')) return recordingContent(c.recording_sid.slice(3), fetchImpl);
  const sid = process.env.TWILIO_ACCOUNT_SID;
  return fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Recordings/${c.recording_sid}.mp3`, {
    headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64') }
  });
}
