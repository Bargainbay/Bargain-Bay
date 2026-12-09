// Clover Hosted Checkout for bargainbay.ca, on the RS Solutions Clover account (the same one the
// store terminal and the rssolutions.ca workshop use). Card details are typed on Clover's page and
// never touch this site. Shapes follow the working workshop integration in the rs-solutions repo.
import crypto from 'crypto';
import { isProduction } from './environment';
import { CARD_MAX_ONLINE } from './constants';

export const CARD_PAGE_NAME = 'Bargain Bay, powered by RS Solutions';

export function cloverConfig() {
  const env = String(process.env.CLOVER_ENV || '').toLowerCase();
  const merchantId = process.env.CLOVER_MERCHANT_ID || '';
  const token = process.env.CLOVER_PRIVATE_TOKEN || '';
  const webhookSecret = process.env.CLOVER_WEBHOOK_SECRET || '';
  if (!['sandbox', 'production'].includes(env) || !merchantId || !token || !webhookSecret) return null;
  // A preview or local copy must never be able to charge a real card.
  if (env === 'production' && !isProduction()) return null;
  const apiBase = (process.env.CLOVER_API_BASE || (env === 'production' ? 'https://api.clover.com' : 'https://apisandbox.dev.clover.com')).replace(/\/$/, '');
  return {
    env, merchantId, token, webhookSecret, apiBase,
    ecomBase: (process.env.CLOVER_ECOM_BASE || (env === 'production' ? 'https://scl.clover.com' : 'https://scl-sandbox.dev.clover.com')).replace(/\/$/, ''),
    pageConfigId: process.env.CLOVER_PAGE_CONFIG_ID || ''
  };
}

// The one switch. Keys can be in place while card payment stays off.
export const cardPaymentsOn = () => process.env.CARD_PAYMENTS === 'on' && !!cloverConfig();

function isCloverHref(href) {
  try {
    const u = new URL(href);
    return u.protocol === 'https:' && (u.hostname === 'clover.com' || u.hostname.endsWith('.clover.com'));
  } catch { return false; }
}

// One line for the exact total: HST, delivery and discounts are already worked out by us, and
// Clover must not recompute any of them.
export async function createHostedCheckout({ amountCents, reference, details, name, email, phone, successUrl, failureUrl }) {
  const cfg = cloverConfig();
  if (!cfg) throw new Error('Card payment is not set up.');
  if (!(amountCents > 0 && amountCents <= CARD_MAX_ONLINE * 100)) throw new Error('Amount is over the online card limit.');
  const [firstName, ...rest] = String(name || '').trim().split(/\s+/);
  const res = await fetch(`${cfg.apiBase}/invoicingcheckoutservice/v1/checkouts`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'X-Clover-Merchant-Id': cfg.merchantId, authorization: `Bearer ${cfg.token}` },
    body: JSON.stringify({
      customer: { firstName: firstName || 'Customer', lastName: rest.join(' ') || firstName || 'Customer', email, phoneNumber: phone || undefined },
      shoppingCart: { lineItems: [{ name: `${CARD_PAGE_NAME}: ${reference}`.slice(0, 127), note: String(details || '').slice(0, 250), price: amountCents, unitQty: 1 }] },
      redirectUrls: { success: successUrl, failure: failureUrl },
      ...(cfg.pageConfigId ? { pageConfigUuid: cfg.pageConfigId } : {})
    }),
    signal: AbortSignal.timeout(12000)
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Clover refused the checkout (${res.status}): ${text.slice(0, 300)}`);
  const j = JSON.parse(text);
  if (!j.href || !j.checkoutSessionId || !isCloverHref(j.href)) throw new Error('Clover did not return a usable payment link.');
  return { url: j.href, sessionId: j.checkoutSessionId };
}

export function verifyCloverSignature(raw, header, secret, nowMs = Date.now()) {
  if (!secret || !header) return false;
  const parts = Object.fromEntries(String(header).split(',').map((p) => {
    const i = p.indexOf('=');
    return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
  }));
  const t = Number(parts.t);
  const v1 = String(parts.v1 || '').toLowerCase();
  if (!Number.isFinite(t) || !/^[a-f0-9]{64}$/.test(v1)) return false;
  const want = crypto.createHmac('sha256', secret).update(`${parts.t}.${raw}`).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(want)) && Math.abs(nowMs / 1000 - t) <= 300;
}

const WALLET = /apple[\s_-]?pay|google[\s_-]?pay|gpay|android[\s_-]?pay|samsung[\s_-]?pay/i;

// Read the payment back from Clover: the webhook only says one happened, this proves it.
// Returns { unreadable: true } when this token is not allowed to look.
export async function fetchPayment(paymentId) {
  const cfg = cloverConfig();
  if (!cfg) throw new Error('Card payment is not set up.');
  if (!/^[A-Za-z0-9]{6,40}$/.test(paymentId)) throw new Error('Bad payment id.');
  const headers = { accept: 'application/json', authorization: `Bearer ${cfg.token}`, 'X-Clover-Merchant-Id': cfg.merchantId };
  const res = await fetch(`${cfg.apiBase}/v3/merchants/${encodeURIComponent(cfg.merchantId)}/payments/${paymentId}?expand=cardTransaction&expand=tender`,
    { headers, signal: AbortSignal.timeout(12000) });
  if (res.status === 401 || res.status === 403) {
    const alt = await fetch(`${cfg.ecomBase}/v1/payments/${paymentId}`, { headers, signal: AbortSignal.timeout(12000) }).catch(() => null);
    if (!alt?.ok) return { unreadable: true };
    const p = await alt.json();
    return {
      ok: p.paid === true || ['paid', 'succeeded', 'success', 'approved', 'captured'].includes(String(p.status || '').toLowerCase()),
      amountCents: typeof p.amount === 'number' ? p.amount : null,
      last4: p.source?.last4, wallet: WALLET.test(JSON.stringify([p.source, p.tender] || ''))
    };
  }
  if (!res.ok) throw new Error(`Could not read payment ${paymentId} from Clover (${res.status}).`);
  const p = await res.json();
  return {
    ok: String(p.result || '').toUpperCase() === 'SUCCESS',
    amountCents: typeof p.amount === 'number' ? p.amount : null,
    last4: p.cardTransaction?.last4,
    wallet: WALLET.test(JSON.stringify([p.tender, p.cardTransaction?.entryType, p.cardTransaction?.extra]))
  };
}
