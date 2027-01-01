import { NextResponse } from 'next/server';
import { getInvoiceByNumber } from '../../../lib/invoices';
import { verifyLinkToken, linkToken } from '../../../lib/links';
import { cardPaymentsOn, createHostedCheckout } from '../../../lib/clover';
import { rememberCardCheckout, tooManyCardTries, recordCardEvent } from '../../../lib/card-pay';
import { isBlocked, clientIp } from '../../../lib/antifraud';
import { CARD_MAX_ONLINE } from '../../../lib/constants';
import { SITE_URL } from '../../../lib/site';

export const dynamic = 'force-dynamic';

// "Pay by card" on a Bargain Bay invoice. The amount is the balance on record, never a figure
// from the browser, and the caller needs the invoice's own link token or its email.
export async function POST(req) {
  const form = await req.formData().catch(() => null);
  const number = String(form?.get('number') || '');
  const t = String(form?.get('t') || '');
  const email = String(form?.get('email') || '').trim().toLowerCase();
  const invoice = number ? await getInvoiceByNumber(number).catch(() => null) : null;
  const allowed = invoice && (verifyLinkToken('invoice', invoice.number, t) || (email && email === String(invoice.email || '').toLowerCase()));
  if (!allowed) return NextResponse.json({ error: 'Invoice not found.' }, { status: 404 });
  const page = `${SITE_URL}/invoice/${encodeURIComponent(invoice.number)}?t=${linkToken('invoice', invoice.number)}`;
  const amountCents = Math.round(Number(invoice.balance) * 100);
  if (!cardPaymentsOn() || invoice.brand === 'rs_solutions' || !['open', 'partial'].includes(invoice.status) || !(amountCents > 0) || amountCents > CARD_MAX_ONLINE * 100) {
    return NextResponse.redirect(page, 303);
  }
  // Somebody on the blocklist, or hammering one invoice with card after card, gets no payment page.
  const failed = { invoiceId: invoice.id, orderId: invoice.order_id || null, amountCents };
  const blocked = await isBlocked({ email: invoice.email, ip: clientIp(req), phone: invoice.phone });
  if (blocked || await tooManyCardTries(invoice.id)) {
    await recordCardEvent({ ...failed, kind: 'blocked', detail: blocked ? 'On the blocked list.' : 'Too many tries on this invoice in one hour.' });
    return NextResponse.redirect(`${page}&card=failed`, 303);
  }
  try {
    const { url, sessionId } = await createHostedCheckout({
      amountCents, reference: `invoice ${invoice.number}`, name: invoice.name, email: invoice.email, phone: invoice.phone,
      successUrl: `${page}&card=done`, failureUrl: `${page}&card=failed`
    });
    await rememberCardCheckout({ sessionId, invoiceId: invoice.id, orderId: invoice.order_id || null, amountCents });
    return NextResponse.redirect(url, 303);
  } catch (e) {
    console.error('invoice card checkout failed', invoice.number, e.message);
    await recordCardEvent({ ...failed, kind: 'no_page', detail: e.message });
    return NextResponse.redirect(`${page}&card=failed`, 303);
  }
}
