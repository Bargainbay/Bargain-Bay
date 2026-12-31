import { NextResponse } from 'next/server';
import { normalizeEmail, validEmail, getSession } from '../../../lib/auth';
import { hasDb } from '../../../lib/db';
import { lotStock, canBuyLots } from '../../../lib/lots';
import { priceLot, tierFor, LOT_MIN, LOT_MAX, LOT_TERMS } from '../../../lib/lot-rules';
import { createLotQuote } from '../../../lib/quotes';
import { notifyOwner, esc } from '../../../lib/email';
import { contactPhoneProblem, money } from '../../../lib/constants';
import { SITE_URL } from '../../../lib/site';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const clip = (s, n) => String(s || '').trim().slice(0, n);
const bad = (error, status = 400, extra) => NextResponse.json({ error, ...extra }, { status });

// Approved resellers only: a buyer chose units for a lot. Every price is worked out here; nothing is reserved or charged.
export async function POST(req) {
  const session = await getSession();
  if (!(await canBuyLots(session))) return bad('Truckloads and lots are for approved resellers. Sign in with your reseller account.', 403);
  let body;
  try { body = await req.json(); } catch { body = {}; }
  if (clip(body.website, 10)) return NextResponse.json({ ok: true, number: '' }); // honeypot

  const email = normalizeEmail(body.email);
  const name = clip(body.name, 120);
  const phone = clip(body.phone, 40);
  if (!name) return bad('Enter your name.');
  if (!validEmail(email)) return bad('Enter a valid email.');
  if (contactPhoneProblem(phone)) return bad(contactPhoneProblem(phone));
  const skus = [...new Set((Array.isArray(body.skus) ? body.skus : []).map(String))];
  if (skus.length < LOT_MIN) return bad(`A lot starts at ${LOT_MIN} units.`);
  if (skus.length > LOT_MAX) return bad(`Please send no more than ${LOT_MAX} units at once.`);
  if (!hasDb()) return bad('Requests are unavailable right now. Please call us.', 503);

  try {
    const byId = new Map((await lotStock(session)).map((u) => [u.id, u]));
    const gone = skus.filter((s) => !byId.has(s));
    if (gone.length) return bad(`${gone.length} of those units just sold. We removed them; check your lot and send again.`, 409, { gone });

    const units = skus.map((s) => byId.get(s));
    const { total } = priceLot(units);
    const tier = tierFor(units.length);
    const delivery = body.delivery === 'delivery' ? `Delivery to ${clip(body.city, 80) || '(area not given)'} (fee to be quoted)` : 'Pickup in Pickering';
    const memo = [`${tier.label}, ${units.length} units`, delivery, `Phone: ${phone}`,
      clip(body.business, 120) && `Business: ${clip(body.business, 120)}`, clip(body.note, 500),
      `Terms: ${LOT_TERMS.join(' ')}`].filter(Boolean).join(' · ');
    const lineItems = units.map((u) => ({ description: `${u.title} (${u.id})`, sku: u.id, amount: u[tier.key], retail: u.retail, qty: 1, cost: null }));
    const quote = await createLotQuote({ name, email, phone, lineItems, memo });

    await notifyOwner(
      `📦 ${tier.label} request ${quote.number}: ${units.length} units, ${money(total)} + HST`,
      `<p><b>${esc(name)}</b> · ${esc(email)} · ${esc(phone)}</p>
       <p>${esc(memo)}</p>
       <p>${units.length} units, <b>${money(total)}</b> before HST. Nothing is reserved yet.</p>
       <p><a href="${SITE_URL}/admin/quotes?from=${quote.id}">Open the quote ${esc(quote.number)}</a></p>`
    ).catch((e) => console.error('lot request notify failed', e.message));
    return NextResponse.json({ ok: true, number: quote.number });
  } catch (e) {
    console.error('lot request failed', e?.message || e);
    return bad('Could not send your request. Please try again or call us.', 500);
  }
}
