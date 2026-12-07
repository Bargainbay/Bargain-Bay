// One follow-up asking for a Google review, a few days after an order is delivered or picked up.
// The delivered email already asks; this is the second and last time.
//
// EVERY buyer is asked the same way: Google forbids asking only the happy ones.
// It is a commercial message, so it goes through filterAudience (a purchase is implied consent,
// an unsubscribe wins) and carries an unsubscribe link. OFF until REVIEW_REMINDERS=on.
import { query, hasDb } from './db';
import { sendEmail } from './email';
import { filterAudience } from './consent';
import { unsubToken } from './links';
import { REVIEW_URL, BUSINESS_ADDRESS, SALES_EMAIL, CUSTOMER_SERVICE_EMAIL } from './constants';
import { SITE_URL } from './site';
import { isProduction } from './environment';
import { ensureGrowthSchema } from './growth-schema';

export const AFTER_DAYS = 3;
export const NOT_AFTER_DAYS = 10;
export const reviewRemindersEnabled = () => String(process.env.REVIEW_REMINDERS || '').trim().toLowerCase() === 'on';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function reviewEmail(order) {
  const first = String(order.name || '').trim().split(/\s+/)[0] || 'there';
  const unsub = `${SITE_URL}/unsubscribe?i=${encodeURIComponent(order.email.toLowerCase())}&t=${unsubToken(order.email)}`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#2e2d2b;font-size:15px;line-height:1.6">
    <p>Hi ${esc(first)},</p>
    <p>You received order <b>${esc(order.order_number)}</b> a few days ago. Would you tell other shoppers how it went? A Google review takes about a minute and helps a local business a lot.</p>
    <p><a href="${esc(REVIEW_URL)}" style="display:inline-block;background:#1a73e8;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Write a Google review</a></p>
    <p>If something isn't right with your appliance, email <a href="mailto:${esc(CUSTOMER_SERVICE_EMAIL)}">${esc(CUSTOMER_SERVICE_EMAIL)}</a> and we'll look into it.</p>
    <hr style="border:none;border-top:1px solid #eee;margin:22px 0"/>
    <p style="font-size:12px;color:#888"><b>Bargain Bay</b>, ${esc(BUSINESS_ADDRESS)}, <a href="mailto:${esc(SALES_EMAIL)}">${esc(SALES_EMAIL)}</a><br/>
    You're getting this because you bought from us. <a href="${esc(unsub)}" style="color:#666">Unsubscribe</a>.</p></div>`;
  return {
    subject: 'How did we do?', html,
    headers: { 'List-Unsubscribe': `<${unsub}>, <mailto:${SALES_EMAIL}?subject=unsubscribe>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
  };
}

export async function sendReviewReminders({ send = sendEmail, force = false, production = isProduction(), limit = 40 } = {}) {
  const out = { sent: 0, failed: 0, blocked: 0, reason: null };
  if (!hasDb()) return out;
  if (!force && !reviewRemindersEnabled()) return { ...out, reason: 'off' };
  if (!production) return { ...out, reason: 'not production' };
  await ensureGrowthSchema();
  // One per order, and never twice to one address within 90 days.
  const { rows } = await query(
    `SELECT DISTINCT ON (lower(o.email)) o.id, o.order_number, o.name, o.email
       FROM orders o
      WHERE o.status = 'delivered' AND o.email LIKE '%@%' AND o.email NOT LIKE '%@drivers.bargainbay.ca'
        AND o.delivered_at < now() - ($1 || ' days')::interval
        AND o.delivered_at > now() - ($2 || ' days')::interval
        AND NOT EXISTS (SELECT 1 FROM review_reminders r WHERE r.order_id = o.id
             OR (r.email = lower(o.email) AND r.claimed_at > now() - interval '90 days'))
      ORDER BY lower(o.email), o.delivered_at DESC
      LIMIT $3`, [String(AFTER_DAYS), String(NOT_AFTER_DAYS), limit]);
  if (!rows.length) return out;
  const gate = await filterAudience(rows, 'email');
  if (gate.failed) return { ...out, reason: 'consent unreadable' };
  out.blocked = gate.blocked.length;
  for (const o of gate.allowed) {
    const claim = await query(
      'INSERT INTO review_reminders (order_id, email) VALUES ($1, lower($2)) ON CONFLICT DO NOTHING RETURNING order_id', [o.id, o.email]);
    if (!claim.rows.length) continue;
    const res = await send({ to: o.email, ...reviewEmail(o) }).catch((e) => ({ ok: false, error: e.message }));
    await query('UPDATE review_reminders SET status = $2 WHERE order_id = $1', [o.id, res?.ok ? 'sent' : 'failed']);
    if (res?.ok) out.sent++; else out.failed++;
  }
  return out;
}
