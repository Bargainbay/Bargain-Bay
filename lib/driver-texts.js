// A driver texting the client on a stop.
//
// Sent from the delivery line (the number the client's screen shows when the
// driver calls), so a reply reaches the driver through lib/client-texts.js. If
// RingCentral refuses it, it goes from our operations number instead and the
// reply is passed on by relayClientReply (from /api/sms/inbound).
import { hasDb, query } from './db';
import { phoneKey } from './constants';
import { sendSms, smsConfigured } from './sms';
import { outbound } from './environment';
import { ringCentralKeys, sendText } from './ringcentral';
import { ringCentralNumber } from './delivery-calls';
import { noteJobEvent } from './jobs';
import { consentStatus } from './consent';

export const MAX_TEXT = 400;

let _schema = null;
export function ensureDriverTextSchema() {
  if (!hasDb()) return Promise.resolve();
  if (!_schema) {
    _schema = query(`
      CREATE TABLE IF NOT EXISTS driver_texts (
        id serial PRIMARY KEY, job_id integer NOT NULL, driver_id integer NOT NULL,
        customer_phone text NOT NULL, body text NOT NULL, via text,
        created_at timestamptz NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS idx_driver_texts_phone ON driver_texts (customer_phone, created_at DESC);
    `).catch((e) => { _schema = null; throw e; });
  }
  return _schema;
}

/** The number texted comes off the JOB, never from the phone's request. */
export async function sendDriverText({ jobId, userId, end = 'customer', message }, { send = sendSms, fetchImpl = fetch } = {}) {
  const body = String(message || '').replace(/\s+/g, ' ').trim();
  if (!body) throw new Error('Write a message first.');
  if (body.length > MAX_TEXT) throw new Error(`Keep it under ${MAX_TEXT} characters.`);
  await ensureDriverTextSchema();
  const { rows } = await query(
    `SELECT j.id, j.phone, j.pickup_phone, u.name AS driver_name, u.email AS driver_email
       FROM jobs j JOIN users u ON u.id = $2
      WHERE j.id = $1 AND $2 IN (j.driver_id, j.driver2_id) AND j.status <> 'cancelled'`,
    [Number(jobId), Number(userId)]
  );
  const j = rows[0];
  if (!j) throw new Error('That stop is not assigned to you.');
  const to = phoneKey(end === 'pickup' ? j.pickup_phone : j.phone);
  if (!to) throw new Error('There is no phone number on this stop.');
  // Somebody who texted STOP is not texted again. Unreadable means no text.
  const basis = (await consentStatus([to], 'sms')).get(to)?.basis;
  if (basis === 'withdrawn') throw new Error('They asked not to be texted. Call them instead.');
  const recent = await query(
    `SELECT count(*)::int AS n FROM driver_texts WHERE driver_id = $1 AND created_at > now() - interval '10 minutes'`,
    [Number(userId)]
  );
  if (recent.rows[0].n >= 15) throw new Error('Too many texts in a few minutes. Wait a moment.');
  const gate = outbound('sms');
  if (!gate.allowed) throw new Error(gate.reason);

  let via = null;
  const line = ringCentralKeys() && !gate.redirectTo ? await ringCentralNumber() : '';
  if (line) {
    const r = await sendText({ from: line, to, text: body }, fetchImpl)
      .catch((e) => ({ ok: false, unknown: true, error: e?.message }));
    if (r.ok) via = 'delivery line';
    // No answer is not a refusal: it may have gone, so it is not sent twice.
    else if (r.unknown) throw new Error('We could not tell whether it was sent. Wait a minute before trying again.');
    else console.error('driver text: RingCentral refused', r.status, r.error);
  }
  if (!via && smsConfigured()) {
    const r = await send({ to, body });
    if (r?.ok) via = 'operations number';
  }
  if (!via) throw new Error('The text could not be sent.');

  await query('INSERT INTO driver_texts (job_id, driver_id, customer_phone, body, via) VALUES ($1,$2,$3,$4,$5)',
    [j.id, Number(userId), to, body, via]);
  await noteJobEvent(j.id, 'client_text', body, { name: j.driver_name, email: j.driver_email });
  return { via };
}

/**
 * A reply to a driver's text that came to the operations number: pass it to the
 * driver who sent it today. True when it was passed on.
 */
export async function relayClientReply(from, body, { media = [], send = sendSms } = {}) {
  const phone = phoneKey(from);
  const text = String(body || '').trim();
  if (!phone || (!text && !media?.length)) return false;
  await ensureDriverTextSchema();
  const { rows } = await query(
    `SELECT j.job_number, j.customer_name, u.phone AS driver_phone
       FROM driver_texts t JOIN jobs j ON j.id = t.job_id JOIN users u ON u.id = t.driver_id
      WHERE t.customer_phone = $1 AND t.via = 'operations number'
        AND (t.created_at AT TIME ZONE 'America/Toronto')::date = (now() AT TIME ZONE 'America/Toronto')::date
      ORDER BY t.id DESC LIMIT 1`,
    [phone]
  );
  const s = rows[0];
  const to = phoneKey(s?.driver_phone);
  if (!to) return false;
  const r = await send({ to, body: `Text from ${s.customer_name || 'client'} (${s.job_number}): ${text || '(a picture)'}\nTo answer, use Text or Call on the stop.` });
  return !!r?.ok;
}
