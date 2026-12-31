import { NextResponse } from 'next/server';
import { getSession, isAdmin, isStaff, canSeeCost, validEmail, normalizeEmail } from '../../../../lib/auth';
import { hasDb } from '../../../../lib/db';
import {
  createAndSendQuote, updateQuote, listQuotes, convertQuoteToInvoice, voidQuote,
  setQuoteLostReason, quoteOutcomes, quotePreTaxLines, storedQuoteLines
} from '../../../../lib/quotes';
import { discountProblem } from '../../../../lib/flat-discount';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function admin() {
  const s = await getSession();
  return !!(s && isAdmin(s));
}

// Selling surfaces (create/send/edit/mark-paid/void/refund invoices + quotes)
// are open to sales associates as well as admins.
async function staff() {
  const s = await getSession();
  return !!(s && isStaff(s));
}
// A quote is a price said to a customer, so a rep's limit applies to it too.
const quoteTooCheap = (body, session) => discountProblem(
  quotePreTaxLines(body.items, { bundlePct: body.bundlePct, addHst: body.addHst !== false, cashDeal: body.cashDeal }), session);

function noDb() {
  return NextResponse.json({ error: 'Database not configured (set POSTGRES_URL).' }, { status: 503 });
}

export async function GET(req) {
  if (!(await staff())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return NextResponse.json({ quotes: [] });
  try {
    if (new URL(req.url).searchParams.get('view') === 'outcomes') {
      return NextResponse.json({ outcomes: await quoteOutcomes({}) });
    }
    return NextResponse.json({ quotes: await listQuotes(25) });
  } catch (e) {
    return NextResponse.json({ quotes: [], error: e?.message || 'Could not load quotes.' }, { status: 200 });
  }
}

export async function POST(req) {
  if (!(await staff())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return noDb();

  let body;
  try { body = await req.json(); } catch { body = {}; }

  const email = normalizeEmail(body.email);
  if (!validEmail(email)) return NextResponse.json({ error: 'Enter a valid customer email.' }, { status: 400 });
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.some((it) => String(it?.description || '').trim() && Number(it?.amount) > 0)) {
    return NextResponse.json({ error: 'Add at least one line item with a name and price.' }, { status: 400 });
  }

  const tooCheap = await quoteTooCheap(body, await getSession());
  if (tooCheap) return NextResponse.json({ error: tooCheap }, { status: 400 });

  try {
    const quote = await createAndSendQuote({
      name: body.name,
      email,
      items,
      bundlePct: body.bundlePct,
      cashDeal: body.cashDeal,
      freeDelivery: !!body.freeDelivery,
      addHst: body.addHst !== false,
      daysValid: body.daysValid,
      memo: body.memo,
      sourceQuoteId: body.sourceQuoteId ? Number(body.sourceQuoteId) : null,
      // Where the lead came from. Normalised in the lib (an unrecognised source
      // becomes NULL rather than its own bucket), so nothing is refused here.
      leadSource: body.leadSource,
      leadBy: body.leadBy,
      canSetCost: canSeeCost(await getSession())
    });
    return NextResponse.json({ ok: true, quote });
  } catch (e) {
    console.error('create quote failed', e?.message || e);
    return NextResponse.json({ error: e?.message || 'Could not create the quote.' }, { status: 500 });
  }
}

export async function PATCH(req) {
  if (!(await staff())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return noDb();

  let body;
  try { body = await req.json(); } catch { body = {}; }
  const quoteId = Number(body.quoteId);
  if (!quoteId) return NextResponse.json({ error: 'quoteId is required.' }, { status: 400 });

  try {
    if (body.action === 'lost') {
      // Recorded separately from closing the quote, because the answer usually
      // arrives later than the decision — the nightly sweep expires a quote and
      // cannot ask anybody anything.
      const s2 = await getSession();
      return NextResponse.json(await setQuoteLostReason(quoteId, {
        reason: body.reason || null, note: body.note || null, by: s2?.email || null
      }));
    }
    if (body.action === 'void') {
      const s2 = await getSession();
      const voided = await voidQuote(quoteId, {
        reason: body.reason || null, note: body.note || null, by: s2?.email || null
      });
      if (!voided) return NextResponse.json({ error: 'Only an open quote can be voided.' }, { status: 409 });
      return NextResponse.json({ ok: true, quote: { id: voided.id, number: voided.number, status: 'void' } });
    }
    if (body.action === 'convert') {
      const s = await getSession();
      const tooCheap = await discountProblem(await storedQuoteLines(quoteId), s);
      if (tooCheap) return NextResponse.json({ error: `${tooCheap} Ask the owner to convert this quote.` }, { status: 400 });
      const result = await convertQuoteToInvoice(quoteId, { email: s?.email, name: s?.name }, { phone: body.phone });
      return NextResponse.json({ ok: true, ...result });
    }
    if (body.action === 'update') {
      const email = normalizeEmail(body.email);
      if (!validEmail(email)) return NextResponse.json({ error: 'Enter a valid customer email.' }, { status: 400 });
      const tooCheap = await quoteTooCheap(body, await getSession());
      if (tooCheap) return NextResponse.json({ error: tooCheap }, { status: 400 });
      const quote = await updateQuote(quoteId, {
        canSetCost: canSeeCost(await getSession()),
        name: body.name,
        email,
        items: Array.isArray(body.items) ? body.items : [],
        bundlePct: body.bundlePct,
        cashDeal: body.cashDeal,
        freeDelivery: !!body.freeDelivery,
        addHst: body.addHst !== false,
        daysValid: body.daysValid,
        memo: body.memo,
        // Only forwarded when present, so a caller that doesn't know about them
        // can't blank what the quote already records.
        ...(Object.prototype.hasOwnProperty.call(body, 'leadSource') ? { leadSource: body.leadSource } : {}),
        ...(Object.prototype.hasOwnProperty.call(body, 'leadBy') ? { leadBy: body.leadBy } : {})
      });
      return NextResponse.json({ ok: true, quote });
    }
    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
  } catch (e) {
    if (e?.code === 'PHONE_REQUIRED') return NextResponse.json({ error: e.message, needsPhone: true }, { status: 400 });
    console.error('update quote failed', e?.message || e);
    return NextResponse.json({ error: e?.message || 'Could not update the quote.' }, { status: 500 });
  }
}
