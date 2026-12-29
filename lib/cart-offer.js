// An extra 5% for a shopper who left a cart, good for 30 minutes from when they claim it.
//
// The timer is REAL: claim stamps expires_at here and checkout refuses the discount after it. A
// countdown that resets would be a false claim to a customer. The clock starts on a button press,
// not on opening the link, because mail scanners open links.
//
// Sent by hand (app/api/admin/cart-offers) and automatically about an hour after a cart is left
// (/api/cron/cart-offers; CART_OFFER_AUTO=off stops that). Someone who has unsubscribed is never
// sent one. It only ever comes off the named units, and never takes one under cost (cost + 20% for
// consigned stock).
import { hasDb, query, withTransaction } from './db';
import { isProduction } from './environment';
import { abandonedCarts } from './abandoned-carts';
import { getMany } from './inventory';
import { resolvePrices } from './pricing';
import { consignmentFloors } from './consignment';
import { consentStatus } from './consent';
import { sendEmail, esc } from './email';
import { emailImage } from './campaign-design';
import { unsubscribeUrl } from './campaigns';
import { linkToken, verifyLinkToken } from './links';
import { SALES_EMAIL, BUSINESS_ADDRESS, money, round2 } from './constants';
import { SITE_URL } from './site';
import { CART_OFFER_PCT, CART_OFFER_MINUTES, CART_OFFER_CLAIM_DAYS } from './cart-offer-rules';

export async function ensureCartOfferSchema() {
  await query(`CREATE TABLE IF NOT EXISTS cart_offers (
    id serial PRIMARY KEY, cart_id int, email text NOT NULL, skus text[] NOT NULL,
    pct numeric(5,2) NOT NULL, claim_by timestamptz NOT NULL, sent_at timestamptz,
    claimed_at timestamptz, expires_at timestamptz, used_order_id int, used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now())`);
  await query('CREATE INDEX IF NOT EXISTS idx_cart_offers_email ON cart_offers(email)');
}

const offerCode = (id) => `CART${CART_OFFER_PCT}-${id}`;
export { offerCode as cartOfferCode };

async function findOffer(ref) {
  const id = parseInt(ref?.id, 10);
  if (!hasDb() || !Number.isFinite(id) || !verifyLinkToken('cartoffer', String(id), ref?.t)) return null;
  await ensureCartOfferSchema();
  const { rows } = await query(
    `SELECT *, (expires_at > now()) AS running, (claim_by > now()) AS claimable FROM cart_offers WHERE id = $1`, [id]);
  return rows[0] || null;
}

/** 'open' (not yet claimed) | 'running' | 'expired' | 'used', or null for a bad link. */
export async function cartOfferState(ref) {
  const o = await findOffer(ref);
  if (!o) return null;
  const state = o.used_at ? 'used' : o.claimed_at ? (o.running ? 'running' : 'expired') : o.claimable ? 'open' : 'expired';
  return { id: o.id, skus: o.skus, pct: Number(o.pct), state, expiresAt: o.expires_at };
}

/** Starts the clock. A second press never restarts it. */
export async function claimCartOffer(ref) {
  const o = await findOffer(ref);
  if (!o) return null;
  await query(
    `UPDATE cart_offers SET claimed_at = now(), expires_at = now() + ($2::int * interval '1 minute')
      WHERE id = $1 AND claimed_at IS NULL AND claim_by > now()`, [o.id, CART_OFFER_MINUTES]);
  return cartOfferState(ref);
}

/**
 * What the offer takes off this cart, on top of whatever else it earns (`otherDiscount`).
 * `items` are our own catalogue units, `priced` is resolvePrices' map.
 */
export async function cartOfferDiscount(offer, items, priced, { otherDiscount = 0 } = {}) {
  const own = items.filter((u) => !u.marketplace);
  const priceOf = (u) => Number(priced.get(u.id)?.price ?? u.price) || 0;
  const subtotal = own.reduce((a, u) => a + priceOf(u), 0);
  const floors = await consignmentFloors(own.map((u) => u.id));
  let off = 0;
  for (const u of own) {
    if (!offer.skus.includes(u.id)) continue;
    const price = priceOf(u);
    const floor = floors.has(u.id) ? floors.get(u.id).floor : Number(u.cost) || 0;
    const spare = price - floor - (subtotal > 0 ? (price / subtotal) * otherDiscount : 0);
    off += Math.max(0, Math.min(round2(price * offer.pct / 100), spare));
  }
  return round2(off);
}

/** Inside the checkout transaction: spends the offer, or throws OFFER_GONE. */
export async function useCartOfferWithClient(client, offerId, orderId) {
  const { rows } = await client.query(
    `UPDATE cart_offers SET used_at = now(), used_order_id = $2
      WHERE id = $1 AND used_at IS NULL AND expires_at > now() RETURNING id`, [offerId, orderId]);
  if (!rows.length) throw Object.assign(new Error('Your 30-minute offer just ran out.'), { code: 'OFFER_GONE' });
}

/** The newest offer sent to each address in the last 30 days, keyed by lower-case email. */
export async function recentCartOffers(emails = []) {
  const list = [...new Set(emails.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))];
  if (!hasDb() || !list.length) return new Map();
  await ensureCartOfferSchema();
  const { rows } = await query(
    `SELECT DISTINCT ON (email) email, sent_at, claimed_at, used_at, (expires_at > now()) AS running, (claim_by > now()) AS claimable
       FROM cart_offers WHERE email = ANY($1) AND sent_at > now() - interval '30 days'
      ORDER BY email, sent_at DESC`, [list]);
  return new Map(rows.map((r) => [r.email, {
    sentAt: r.sent_at,
    state: r.used_at ? 'ordered' : r.claimed_at ? (r.running ? 'claimed, timer running' : 'claimed, ran out') : r.claimable ? 'not claimed yet' : 'never claimed'
  }]));
}

export function cartOfferEmail({ name, email, units, url }) {
  const unsub = unsubscribeUrl(email);
  const F = 'font-family:Arial,Helvetica,sans-serif';
  const first = String(name || '').trim().split(/\s+/)[0] || 'there';
  const cards = units.map((u) => {
    const img = emailImage(u.image);
    return `<tr><td style="padding:10px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e4e0d8;border-radius:10px">
${img ? `<tr><td align="center" style="padding:12px"><a href="${esc(url)}"><img src="${esc(img)}" width="320" alt="${esc(u.title)}" style="display:block;width:100%;max-width:320px;height:auto;border:0"/></a></td></tr>` : ''}
<tr><td align="center" style="padding:4px 16px 16px;${F}">
<div style="font-size:16px;font-weight:bold;color:#222;line-height:1.35">${esc(u.title)}</div>
<div style="font-size:15px;color:#777;padding-top:8px"><s>${money(u.price)}</s></div>
<div style="font-size:36px;font-weight:bold;color:#b3261e">${money(round2(u.price - u.off))}</div>
<div style="font-size:13px;font-weight:bold;color:#1d7a46">You save an extra ${money(u.off)}, before HST</div>
</td></tr></table></td></tr>`;
  }).join('');
  const button = `<a href="${esc(url)}" style="display:inline-block;background:#ffd24a;color:#111;${F};font-size:18px;font-weight:bold;padding:16px 34px;border-radius:40px;text-decoration:none">CLAIM MY EXTRA ${CART_OFFER_PCT}% OFF</a>`;
  const html = `<div style="display:none;max-height:0;overflow:hidden">Your cart is waiting, with an extra ${CART_OFFER_PCT}% off.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#fff">
<tr><td align="center" bgcolor="#b3261e" style="padding:22px 16px 26px;${F};color:#fff">
<img src="${esc(SITE_URL)}/bargain-bay-logo-on-charcoal.png" width="96" alt="Bargain Bay" style="display:block;border:0;border-radius:8px;margin:0 auto"/>
<div style="font-size:13px;font-weight:bold;letter-spacing:.18em;color:#ffd24a;padding-top:14px">YOU LEFT SOMETHING IN YOUR CART</div>
<div style="font-size:40px;font-weight:bold;line-height:1.1;padding-top:8px">EXTRA ${CART_OFFER_PCT}% OFF</div>
<div style="font-size:18px;font-weight:bold;padding:6px 0 14px">if you check out within ${CART_OFFER_MINUTES} minutes</div>
<img src="${esc(SITE_URL)}/cart-offer-timer.gif" width="300" alt="${CART_OFFER_MINUTES}:00 on the clock" style="display:block;border:0;margin:0 auto;width:100%;max-width:300px;height:auto"/>
<div style="padding-top:18px">${button}</div></td></tr>
<tr><td style="padding:18px 20px 4px;${F};font-size:15px;line-height:1.6;color:#2e2d2b;text-align:center">Hi ${esc(first)}, we saved your cart. Press the button and your ${CART_OFFER_MINUTES}-minute timer starts; place your order before it hits zero and the extra ${CART_OFFER_PCT}% comes off automatically.</td></tr>
${cards}
<tr><td align="center" style="padding:14px 16px 22px">${button}</td></tr>
<tr><td align="center" bgcolor="#f5f2ec" style="padding:18px 16px;${F};font-size:12px;line-height:1.7;color:#6d6963">
Claim within ${CART_OFFER_CLAIM_DAYS} days. One use, on the item${units.length === 1 ? '' : 's'} above, while still available. Adding to your cart does not hold it.<br/>
<b>Bargain Bay</b>, ${esc(BUSINESS_ADDRESS)} · <a href="mailto:${esc(SALES_EMAIL)}">${esc(SALES_EMAIL)}</a><br/>
You are receiving this because you entered this address at our checkout. <a href="${esc(unsub)}" style="color:#6d6963">Unsubscribe</a></td></tr></table>`;
  return {
    subject: `Extra ${CART_OFFER_PCT}% off your cart: ${CART_OFFER_MINUTES}-minute timer`,
    html,
    headers: {
      'List-Unsubscribe': `<${unsub}>, <mailto:${SALES_EMAIL}?subject=unsubscribe>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
    }
  };
}

/**
 * Send the offer to the named abandoned carts (all of them if none named). dryRun builds
 * everything and writes and sends nothing.
 */
export async function sendCartOffers({ cartIds = null, dryRun = true, send = sendEmail, auto = false } = {}) {
  const out = { sent: [], skipped: [], preview: null };
  if (!hasDb()) return out;
  await ensureCartOfferSchema();
  const want = Array.isArray(cartIds) && cartIds.length ? new Set(cartIds.map(Number)) : null;
  const carts = (await abandonedCarts({ hours: 1, limit: 300 })).filter((c) => !want || want.has(c.id));
  const status = await consentStatus(carts.map((c) => c.email).filter(Boolean), 'email'); // throws = send nothing
  const done = new Set();
  for (const c of carts) {
    const skip = (why) => out.skipped.push({ cartId: c.id, name: c.name, why });
    const email = String(c.email || '').trim().toLowerCase();
    if (!email) { skip('no email'); continue; }
    if (done.has(email)) { skip('already in this send'); continue; }
    if (status.get(email)?.basis === 'withdrawn') { skip('unsubscribed'); continue; }
    const open = c.units.filter((u) => u.state === 'available').map((u) => u.sku);
    const items = open.length ? (await getMany(open)).filter((u) => !u.marketplace) : [];
    if (!items.length) { skip('nothing in the cart is still for sale'); continue; }
    const priced = await resolvePrices(items, null);
    const units = [];
    for (const u of items) {
      const price = Number(priced.get(u.id)?.price ?? u.price);
      const off = await cartOfferDiscount({ skus: [u.id], pct: CART_OFFER_PCT }, [u], priced);
      // Never advertise 5% that the floor would cut down.
      if (off >= round2(price * CART_OFFER_PCT / 100)) {
        units.push({ sku: u.id, title: u.title || `${u.make} ${u.model}`, image: u.image, price, off });
      }
    }
    if (!units.length) { skip(`no room for ${CART_OFFER_PCT}% above cost`); continue; }
    done.add(email);
    const row = { cartId: c.id, name: c.name, email, units: units.map((u) => ({ sku: u.sku, price: u.price, off: u.off })) };
    // One per address per 30 days, checked and written under a lock so the button and the schedule
    // (or two overlapping runs) cannot both send. The automatic send also counts a FAILED attempt:
    // a timeout may still have delivered, and it must not retry every few minutes.
    const claim = async (db) => {
      const { rows: had } = await db.query(
        `SELECT 1 FROM cart_offers WHERE email = $1 AND created_at > now() - interval '30 days'
            ${auto ? '' : 'AND sent_at IS NOT NULL'} LIMIT 1`, [email]);
      return had.length === 0;
    };
    if (dryRun) {
      if (!(await claim({ query }))) { skip('already sent an offer in the last 30 days'); continue; }
      out.sent.push(row);
      out.preview ||= cartOfferEmail({ name: c.name, email, units, url: `${SITE_URL}/cart-offer` }).html;
      continue;
    }
    const id = await withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`cart_offer:${email}`]);
      if (!(await claim(client))) return null;
      const { rows } = await client.query(
        `INSERT INTO cart_offers (cart_id, email, skus, pct, claim_by)
         VALUES ($1,$2,$3,$4, now() + ($5::int * interval '1 day')) RETURNING id`,
        [c.id, email, units.map((u) => u.sku), CART_OFFER_PCT, CART_OFFER_CLAIM_DAYS]);
      return rows[0].id;
    });
    if (!id) { skip('already sent an offer in the last 30 days'); continue; }
    const url = `${SITE_URL}/cart-offer?o=${id}&t=${linkToken('cartoffer', String(id))}`;
    const res = await send({ to: email, replyTo: SALES_EMAIL, ...cartOfferEmail({ name: c.name, email, units, url }) });
    if (res?.ok) {
      await query('UPDATE cart_offers SET sent_at = now() WHERE id = $1', [id]);
      out.sent.push(row);
    } else skip(`send failed: ${res?.error || res?.skipped || 'unknown'}`);
  }
  return out;
}

// ---- automatic send ---------------------------------------------------------
export const AUTO_AFTER_HOURS = 1;
const AUTO_UNTIL_HOURS = 24;          // an outage must not turn into a late blast
export const AUTO_SINCE = '2026-12-29T00:12:19Z';       // only carts left after this was switched on
export const AUTO_DAILY_CAP = 30;     // the capture endpoint is public: bound what a stranger can trigger
const OWN_DOMAINS = /@(bargainbay\.ca|rssolutions\.ca)$/i;

export async function sendAutoCartOffers({ send = sendEmail, hour = null, since = AUTO_SINCE } = {}) {
  const none = (reason) => ({ sent: [], skipped: [], reason });
  if (!hasDb()) return none('no database');
  if (process.env.CART_OFFER_AUTO === 'off') return none('off');
  if (!isProduction()) return none('not production');
  const h = hour ?? Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
  if (h < 8 || h >= 21) return none('quiet hours');
  await ensureCartOfferSchema();
  const { rows } = await query(`SELECT COUNT(*)::int AS n FROM cart_offers WHERE created_at > now() - interval '24 hours'`);
  let room = AUTO_DAILY_CAP - rows[0].n;
  if (room <= 0) return none('daily limit reached');
  const due = (await abandonedCarts({ hours: AUTO_AFTER_HOURS, limit: 300 })).filter((c) =>
    c.email && !OWN_DOMAINS.test(c.email) && c.availableCount > 0 && c.ageHours <= AUTO_UNTIL_HOURS
    && new Date(c.updatedAt) >= new Date(since));
  if (!due.length) return none(null);
  return sendCartOffers({ cartIds: due.slice(0, room).map((c) => c.id), dryRun: false, send, auto: true });
}
