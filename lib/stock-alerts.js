// "Tell me when one arrives". A shopper asks about a kind of appliance; the hourly pass tells them
// when a unit that was NOT on the tracker when they asked becomes available.
//
// "New" is a comparison of SKUs, not dates: `products` has no arrival date, but a SKU never comes
// back (same rule as the member watchlist). The baseline is every unit we know of, held and sold
// ones included, so a released hold is not announced as an arrival.
import { query, hasDb } from './db';
import { getAll, getAvailable } from './inventory';
import { decorate } from './pricing';
import { unitWidth } from './widths-server';
import { consentStatus, withdrawConsent } from './consent';
import { sendEmail, emailConfigured } from './email';
import { sendSms, marketingFrom } from './sms';
import { linkToken, verifyLinkToken, unsubToken } from './links';
import { phoneKey, money, productPath, BUSINESS_ADDRESS, SALES_EMAIL } from './constants';
import { SITE_URL } from './site';
import { isProduction } from './environment';
import { ensureGrowthSchema } from './growth-schema';
import { normalizeCriteria, matchesAlert, describeAlert, alertConsentText, ALERT_DAYS } from './stock-alert-rules';

const PER_CONTACT = 5;
const PER_IP_HOUR = 8;
const SEND_FROM_HOUR = 9;
const SEND_UNTIL_HOUR = 20;

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const torontoHour = () => Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));

export function parseContact(value) {
  const v = String(value || '').trim();
  if (v.includes('@')) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) && v.length <= 200 ? { channel: 'email', contact: v.toLowerCase() } : null;
  }
  const k = phoneKey(v);
  return k && /^\+1[2-9]\d{2}[2-9]\d{6}$/.test(k) ? { channel: 'sms', contact: k } : null;
}

const shopUrl = (c) => `${SITE_URL}/shop?collection=${c.collection}${c.sizes?.length ? `&size=${c.sizes.join(',')}` : c.maxWidth ? `&width=${c.maxWidth}` : ''}`;
export const cancelUrl = (id) => `${SITE_URL}/alerts/cancel?i=${id}&t=${linkToken('alert', String(id))}`;

export async function createStockAlert(input, { ip } = {}) {
  if (!hasDb()) return { ok: false, error: 'Alerts are briefly unavailable. Please try again soon.' };
  const who = parseContact(input.contact);
  if (!who) return { ok: false, error: 'Enter an email address or a 10-digit mobile number.' };
  const c = normalizeCriteria(input);
  if (!c) return { ok: false, error: 'Choose what kind of appliance you want.' };
  await ensureGrowthSchema();

  if (ip && ip !== 'unknown') {
    const { rows } = await query(`SELECT count(*)::int AS n FROM stock_alerts WHERE ip = $1 AND created_at > now() - interval '1 hour'`, [ip]);
    if (rows[0].n >= PER_IP_HOUR) return { ok: false, error: 'Too many alerts from this connection. Please try again later.' };
  }
  const live = (await query(
    `SELECT id, collection, max_price, max_width, sizes FROM stock_alerts WHERE channel = $1 AND contact = $2 AND cancelled_at IS NULL AND expires_at > now()`,
    [who.channel, who.contact])).rows;
  if (live.some((r) => r.collection === c.collection && r.max_price === c.maxPrice && r.max_width === c.maxWidth && String(r.sizes || []) === String(c.sizes))) return { ok: true, already: true };
  if (live.length >= PER_CONTACT) return { ok: false, error: `You already have ${PER_CONTACT} alerts. Stop one from any alert message first.` };

  const all = await getAll();
  // An empty list is a failed read: with no baseline, the whole shop would be announced as new.
  if (!all.length) return { ok: false, error: 'Alerts are briefly unavailable. Please try again soon.' };
  const seen = all.filter((u) => matchesAlert({ ...u, comingSoon: null, widthIn: unitWidth(u), price: 0 }, { ...c, maxPrice: null })).map((u) => u.id);

  await query(
    `INSERT INTO stock_alerts (channel, contact, collection, max_price, max_width, seen_skus, evidence, ip, expires_at, sizes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + ($9 || ' days')::interval, $10)`,
    [who.channel, who.contact, c.collection, c.maxPrice, c.maxWidth, seen, alertConsentText(who.channel), ip || null, String(ALERT_DAYS), c.sizes]);
  return { ok: true, channel: who.channel };
}

export async function cancelStockAlert(id, token) {
  if (!verifyLinkToken('alert', String(id), token)) return false;
  await ensureGrowthSchema();
  const { rows } = await query('UPDATE stock_alerts SET cancelled_at = COALESCE(cancelled_at, now()) WHERE id = $1 RETURNING id', [Number(id)]);
  return rows.length > 0;
}

function alertEmail({ alert, units, criteria }) {
  const what = describeAlert(criteria);
  const stop = cancelUrl(alert.id);
  const unsub = `${SITE_URL}/unsubscribe?i=${encodeURIComponent(alert.contact)}&t=${unsubToken(alert.contact)}`;
  const rows = units.slice(0, 8).map((u) =>
    `<li style="margin:8px 0"><a href="${esc(SITE_URL + productPath(u.id))}">${esc(u.title || `${u.make} ${u.model}`)}</a>, ${esc(u.condition)}, <b>${esc(money(u.price))}</b></li>`).join('');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;color:#2e2d2b;font-size:15px;line-height:1.6">
    <p>New since you asked about <b>${esc(what)}</b>:</p>
    <ul style="padding-left:18px">${rows}</ul>
    <p><a href="${esc(shopUrl(criteria))}" style="display:inline-block;background:#e8541c;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">See what's in stock</a></p>
    <hr style="border:none;border-top:1px solid #eee;margin:22px 0"/>
    <p style="font-size:12px;color:#888"><b>Bargain Bay</b>, ${esc(BUSINESS_ADDRESS)}, <a href="mailto:${esc(SALES_EMAIL)}">${esc(SALES_EMAIL)}</a><br/>
    You asked us to tell you when these arrive. <a href="${esc(stop)}" style="color:#666">Stop this alert</a> or <a href="${esc(unsub)}" style="color:#666">unsubscribe from all marketing email</a>.</p></div>`;
  return {
    subject: units.length === 1 ? `Just arrived: ${units[0].make} ${units[0].category}, ${money(units[0].price)}` : `${units.length} new arrivals from ${money(units[0].price)}`,
    html,
    headers: { 'List-Unsubscribe': `<${unsub}>, <mailto:${SALES_EMAIL}?subject=unsubscribe>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
  };
}

export function alertText({ units, criteria }) {
  return `Bargain Bay: ${units.length} new (${describeAlert(criteria)}) from ${money(units[0].price)}. ${shopUrl(criteria)} Reply STOP to unsubscribe.`;
}

export async function sendStockAlerts({ email = sendEmail, sms = sendSms, hour = torontoHour(), production = isProduction(), available = null } = {}) {
  const out = { sent: 0, failed: 0, blocked: 0, reason: null };
  if (!hasDb()) return out;
  if (hour < SEND_FROM_HOUR || hour >= SEND_UNTIL_HOUR) return { ...out, reason: 'quiet hours' };
  await ensureGrowthSchema();
  const { rows: alerts } = await query(
    `SELECT * FROM stock_alerts a WHERE cancelled_at IS NULL AND expires_at > now()
      AND NOT EXISTS (SELECT 1 FROM stock_alerts b WHERE b.channel = a.channel AND b.contact = a.contact AND b.last_sent_at > now() - interval '20 hours')
      ORDER BY created_at, id`);
  if (!alerts.length) return out;

  const units = (available || await decorate(await getAvailable(), null)).map((u) => ({ ...u, widthIn: u.widthIn ?? unitWidth(u) }));
  if (!units.length) return { ...out, reason: 'no stock read' };

  // Somebody who unsubscribed or texted STOP gets nothing. An unreadable list sends nothing.
  const withdrawn = new Set();
  try {
    for (const channel of ['email', 'sms']) {
      const state = await consentStatus(alerts.filter((a) => a.channel === channel).map((a) => a.contact), channel);
      for (const [id, s] of state) if (s.basis === 'withdrawn') withdrawn.add(`${channel}:${id}`);
    }
  } catch (e) {
    console.error('stock alerts: consent list unreadable', e.message);
    return { ...out, reason: 'consent unreadable' };
  }

  const told = new Set();
  for (const a of alerts) {
    const who = `${a.channel}:${a.contact}`;
    if (told.has(who)) continue;
    if (withdrawn.has(who)) { out.blocked++; continue; }
    const criteria = { collection: a.collection, maxPrice: a.max_price, maxWidth: a.max_width, sizes: a.sizes || [] };
    const seen = new Set(a.seen_skus || []);
    const fresh = units.filter((u) => !seen.has(u.id) && matchesAlert(u, criteria)).sort((x, y) => x.price - y.price);
    if (!fresh.length) continue;
    if (a.channel === 'email' && email === sendEmail && !emailConfigured()) continue;
    // Nothing real leaves a non-production deploy, so nothing is marked as told there.
    if (!production) continue;
    // The claim goes first: at most once beats twice.
    const claim = await query(
      `UPDATE stock_alerts SET seen_skus = seen_skus || $2::text[], last_sent_at = now(), sent_count = sent_count + 1
        WHERE id = $1 AND cancelled_at IS NULL AND sent_count = $3 RETURNING id`,
      [a.id, fresh.map((u) => u.id), a.sent_count]);
    if (!claim.rows.length) continue;
    told.add(who);
    try {
      const res = a.channel === 'email'
        ? await email({ to: a.contact, ...alertEmail({ alert: a, units: fresh, criteria }) })
        : await sms({ to: a.contact, body: alertText({ units: fresh, criteria }), from: marketingFrom() });
      if (res?.optedOut) await withdrawConsent({ channel: 'sms', phone: a.contact, source: 'sms_stop', evidence: 'Twilio refused: opted out (21610)' });
      if (res?.ok) out.sent++; else out.failed++;
    } catch (e) {
      console.error('stock alert send failed', e.message);
      out.failed++;
    }
  }
  return out;
}
