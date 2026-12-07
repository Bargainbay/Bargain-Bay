// Google Analytics' purchase event, sent only for website orders that have been
// PAID — the same rule, and the same definition of paid, as lib/meta-purchases.
// It goes through GA4's Measurement Protocol, which needs GA4_API_SECRET (made
// in Analytics under the web data stream). Google Ads reads it from Analytics.
import { hasDb, query } from './db';
import { PAID_WHERE } from './meta-purchases';
import { GA_ID } from './gtag';
import { isProduction } from './environment';

let ensured = null;
export async function ensureGooglePurchaseSchema() {
  if (!hasDb()) return;
  ensured ||= query(`CREATE TABLE IF NOT EXISTS google_purchases (
      order_id   integer PRIMARY KEY,
      client_id  text NOT NULL,
      session_id text,
      claimed_at timestamptz,
      sent_at    timestamptz,
      attempts   integer NOT NULL DEFAULT 0,
      last_error text,
      created_at timestamptz NOT NULL DEFAULT now()
    )`).catch((e) => { ensured = null; throw e; });
  await ensured;
}

// "_ga" reads GA1.1.<random>.<first seen>; the last two parts are the client id.
export function gaClientId(cookie) {
  const m = /^GA\d+\.\d+\.(\d+\.\d+)$/.exec(cookie || '');
  return m ? m[1] : null;
}

// The stream cookie holds the session id: "GS1.1.<id>.…" or "GS2.1.s<id>$…".
export function gaSessionId(cookie) {
  const m = /^GS\d+\.\d+\.s?(\d+)/.exec(cookie || '');
  return m ? m[1] : null;
}

// Called by the online checkout: the cookies only exist on the shopper's request.
export async function recordWebOrderForGoogle(orderId, req) {
  if (!hasDb() || !orderId) return;
  const cookie = (name) => req?.cookies?.get?.(name)?.value || null;
  const clientId = gaClientId(cookie('_ga'));
  if (!clientId) return;
  await ensureGooglePurchaseSchema();
  await query(
    `INSERT INTO google_purchases (order_id, client_id, session_id) VALUES ($1, $2, $3)
     ON CONFLICT (order_id) DO NOTHING`,
    [orderId, clientId, gaSessionId(cookie(`_ga_${GA_ID.replace(/^G-/, '')}`))]
  );
}

export async function postGaEvent(body, { secret = process.env.GA4_API_SECRET, fetchImpl = fetch } = {}) {
  const url = `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(GA_ID)}&api_secret=${encodeURIComponent(secret || '')}`;
  try {
    const res = await fetchImpl(url, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    return res.ok ? { ok: true } : { ok: false, error: `Google Analytics answered ${res.status}` };
  } catch (e) {
    return { ok: false, error: `Google Analytics unreachable: ${e?.message || e}` };
  }
}

export async function sendPaidGooglePurchases({ send = postGaEvent, ready = !!process.env.GA4_API_SECRET && isProduction(), now = Date.now() } = {}) {
  if (!hasDb()) return { skipped: 'no database', sent: 0, failed: [] };
  if (!ready) return { skipped: 'not configured', sent: 0, failed: [] };
  await ensureGooglePurchaseSchema();
  const { rows } = await query(
    `SELECT m.order_id, m.client_id, m.session_id, o.order_number, o.total, o.hst, o.created_at
       FROM google_purchases m
       JOIN orders o ON o.id = m.order_id
      WHERE ${PAID_WHERE}
      ORDER BY m.order_id
      LIMIT 25`);
  let sent = 0;
  const failed = [];
  for (const o of rows) {
    // Claim first, so two overlapping runs cannot both report one sale.
    const claim = await query(
      `UPDATE google_purchases SET claimed_at = now(), attempts = attempts + 1
        WHERE order_id = $1 AND sent_at IS NULL
          AND (claimed_at IS NULL OR claimed_at < now() - interval '5 minutes')
        RETURNING order_id`,
      [o.order_id]
    );
    if (!claim.rows.length) continue;
    const { rows: lines } = await query(
      `SELECT sku, title, price FROM order_items
        WHERE order_id = $1 AND sku IS NOT NULL AND COALESCE(kind, 'unit') = 'unit'`,
      [o.order_id]
    );
    // Analytics accepts a time up to 72 hours old; anything older is dated now.
    const placed = new Date(o.created_at).getTime();
    const recent = placed <= now && now - placed < 71 * 3600 * 1000;
    const r = await send({
      client_id: o.client_id,
      ...(recent ? { timestamp_micros: Math.floor(placed * 1000) } : {}),
      events: [{
        name: 'purchase',
        params: {
          transaction_id: o.order_number,
          currency: 'CAD',
          value: Number(o.total),
          tax: Number(o.hst),
          engagement_time_msec: 1,
          ...(o.session_id ? { session_id: o.session_id } : {}),
          items: lines.slice(0, 50).map((l) => ({ item_id: String(l.sku), item_name: l.title, price: Number(l.price), quantity: 1 }))
        }
      }]
    });
    if (r.ok) {
      await query('UPDATE google_purchases SET sent_at = now(), last_error = NULL WHERE order_id = $1', [o.order_id]);
      sent += 1;
    } else {
      await query('UPDATE google_purchases SET claimed_at = NULL, last_error = $2 WHERE order_id = $1',
        [o.order_id, String(r.error || '').slice(0, 300)]);
      failed.push({ order: o.order_number, error: r.error });
    }
  }
  return { sent, failed };
}
