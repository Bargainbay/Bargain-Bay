// A client who texts the delivery line (the number their screen showed when the
// driver rang) reaches that driver, not just the office.
//
// RingCentral forwards CALLS with a rule; it has no such rule for texts, so we
// read them and send each on from our operations number. A copy stays in
// RingCentral. The same-day rule from call-backs applies: only today's driver.
import { query } from './db';
import { phoneKey, torontoToday } from './constants';
import { sendSms, smsConfigured } from './sms';
import { outbound } from './environment';
import { ringCentralKeys, inboundTexts } from './ringcentral';
import { ringCentralNumber, ensureCallSchema } from './delivery-calls';
import { ensureJobSchema } from './jobs';

// Older than this is not passed on: nobody wants yesterday's texts in a burst.
const LOOKBACK_MS = 2 * 3600000;

const driverCols = `u1.name AS n1, u1.phone AS p1, u2.name AS n2, u2.phone AS p2`;
const driverJoin = `LEFT JOIN users u1 ON u1.id = j.driver_id LEFT JOIN users u2 ON u2.id = j.driver2_id`;

// Today's stop for this number: the one a driver last rang about, else the one
// on the board today.
async function stopFor(phone, today) {
  const { rows: called } = await query(
    `SELECT j.id, j.job_number, j.customer_name, ${driverCols}
       FROM delivery_calls c JOIN jobs j ON j.id = c.job_id ${driverJoin}
      WHERE c.customer_phone = $1 AND c.direction = 'out' AND (c.created_at AT TIME ZONE 'America/Toronto')::date = $2::date
      ORDER BY c.created_at DESC, c.id DESC LIMIT 1`,
    [phone, today]
  );
  if (called[0]) return called[0];
  const { rows } = await query(
    `SELECT j.id, j.job_number, j.customer_name, j.phone, j.pickup_phone, ${driverCols}
       FROM jobs j ${driverJoin}
      WHERE j.job_date = $1::date AND j.status <> 'cancelled' AND j.driver_id IS NOT NULL
      ORDER BY (j.status IN ('done','failed')), j.id`,
    [today]
  );
  return rows.find((j) => phoneKey(j.phone) === phone || phoneKey(j.pickup_phone) === phone) || null;
}

export async function forwardClientTexts({ fetchImpl = fetch, send = sendSms, now = new Date() } = {}) {
  if (!ringCentralKeys() || !smsConfigured()) return { ok: true, off: true, forwarded: 0 };
  // Off production nothing is sent, and no text is marked as passed on.
  if (!outbound('sms').allowed) return { ok: true, off: true, forwarded: 0 };
  await ensureCallSchema();
  await ensureJobSchema();
  const line = await ringCentralNumber();
  if (!line) return { ok: true, off: true, forwarded: 0 };

  const since = new Date(now.getTime() - LOOKBACK_MS);
  const texts = (await inboundTexts(since, fetchImpl))
    .filter((m) => (m.to || []).some((t) => phoneKey(t.phoneNumber) === line))
    .sort((a, b) => new Date(a.creationTime) - new Date(b.creationTime));

  let forwarded = 0;
  let failed = 0;
  for (const m of texts) {
    const phone = phoneKey(m.from?.phoneNumber);
    if (!phone) continue;
    const body = String(m.subject || '').trim();
    // Claim first, so two overlapping runs cannot both send it.
    const claim = await query(
      `INSERT INTO client_texts (rc_id, customer_phone, body, received_at) VALUES ($1,$2,$3,$4)
       ON CONFLICT (rc_id) DO NOTHING RETURNING id`,
      [String(m.id), phone, body, m.creationTime]
    );
    if (!claim.rows[0]) continue;
    const id = claim.rows[0].id;
    const stop = await stopFor(phone, torontoToday(now));
    const drivers = stop ? [{ name: stop.n1, phone: stop.p1 }, { name: stop.n2, phone: stop.p2 }].filter((d) => phoneKey(d.phone)) : [];
    if (!drivers.length) continue; // Not a delivery today: it stays with the office.

    const photo = (m.attachments || []).some((a) => a.type && a.type !== 'Text');
    const text = `Text from ${stop.customer_name || 'client'} (${stop.job_number}): ${body || '(no words)'}`
      + `${photo ? ' [sent a picture, ask the office]' : ''}\nTo answer, use Text or Call on the stop.`;
    const sent = [];
    for (const d of drivers) {
      const r = await send({ to: phoneKey(d.phone), body: text });
      if (r.ok) sent.push(d.name);
    }
    if (!sent.length) {
      // Release the claim so the next run tries again.
      await query('DELETE FROM client_texts WHERE id = $1', [id]);
      failed += 1;
      continue;
    }
    await query('UPDATE client_texts SET job_id = $2, driver_names = $3 WHERE id = $1', [id, stop.id, sent.join(', ')]);
    forwarded += 1;
  }
  return { ok: failed === 0, forwarded, failed };
}
