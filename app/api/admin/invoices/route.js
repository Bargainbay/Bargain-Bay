import { NextResponse } from 'next/server';
import { audit } from '../../../../lib/audit';
import { getSession, isAdmin, isStaff, validEmail, normalizeEmail } from '../../../../lib/auth';
import { hasDb, query } from '../../../../lib/db';
import { stockRuleProblem } from '../../../../lib/stock-reconcile';
import { createAndSendInvoice, priceInvoice, listInvoices, listInvoiceAuthors, markInvoicePaid, voidInvoice, refundInvoice, refundInvoiceItems, refundInvoiceAmount, deleteInvoice,
         updateInvoice, resendInvoice, backfillInvoiceOrder, backfillAllInvoiceOrders, recordInvoicePayment, voidInvoicePayment, applyStoreCreditToInvoice, PAYMENT_METHODS } from '../../../../lib/invoices';
import { confirmDoorCollection, rejectDoorCollection } from '../../../../lib/door-money';
import { QUICK_SALE_EMAIL } from '../../../../lib/constants';
import { consignmentFloorProblem } from '../../../../lib/consignment';
import { refundGuard } from '../../../../lib/refund-guard';
import { discountProblem } from '../../../../lib/flat-discount';
import { withFreeDelivery } from '../../../../lib/free-delivery-server';
import { deliveryLineProblem } from '../../../../lib/delivery-line';


export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function admin() {
  const s = await getSession();
  return !!(s && isAdmin(s));
}

// Selling surfaces (create/send/edit/mark-paid/void/refund invoices + quotes)
// are open to sales associates as well as admins.
// The floor is a rule about PRE-TAX money, and the figures arriving from a
// tax-inclusive invoice are not pre-tax yet — so convert them exactly the way
// the invoice itself will be stored (normalizeLines), rather than dividing by
// 1.13 here and drifting from it.
async function consignmentFloorCheck(items, { addHst, taxInclusive, onDate = null }) {
  try {
    const { lineItems } = priceInvoice(items, { addHst, taxInclusive: !!taxInclusive && !!addHst, onDate });
    return await consignmentFloorProblem(lineItems);
  } catch (e) {
    console.error('consignment floor check failed', e?.message || e);
    return ''; // degrade open: losing a sale to a failed check is the worse outcome
  }
}

async function staff() {
  const s = await getSession();
  return !!(s && isStaff(s));
}

function noDb() {
  return NextResponse.json({ error: 'Database not configured (set POSTGRES_URL).' }, { status: 503 });
}

// ?q= search (number, BB order number, customer, memo, line description, SKU),
// ?status= filter, ?limit= / ?offset= paging. No params = the recent invoices.
export async function GET(req) {
  if (!(await staff())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return NextResponse.json({ invoices: [], total: 0, owing: 0, hasMore: false });
  const sp = new URL(req.url).searchParams;
  try {
    const res = await listInvoices({
      q: (sp.get('q') || '').slice(0, 100),
      status: sp.get('status') || '',
      rep: (sp.get('rep') || '').slice(0, 200),
      limit: sp.get('limit') || 25,
      offset: sp.get('offset') || 0
    });
    return NextResponse.json({ ...res, authors: await listInvoiceAuthors().catch(() => []) });
  } catch (e) {
    return NextResponse.json({ invoices: [], total: 0, owing: 0, hasMore: false, error: e?.message || 'Could not load invoices.' }, { status: 200 });
  }
}


// An e-transfer entered by a person goes through the same check the Manager follows: backed by a bank email nothing
// else has used, and a second payment of the same amount needs a second e-transfer (lib/manager-payments.js).
async function checkedPayment(invoiceId, { method, amount = null, paidDate = null, body = {}, apply }) {
  const { withPaymentCheck } = await import('../../../../lib/manager-payments');
  const session = await getSession();
  return withPaymentCheck(invoiceId, { method, amount, paidDate, isAdmin: isAdmin(session), overrideReason: body.overrideReason, by: session?.name || session?.email || '', apply });
}
const blocked = (e) => (e?.code === 'DOUBLE_PAYMENT' ? NextResponse.json({ error: e.message, needsOverride: !!e.canOverride }, { status: 409 }) : null);

export async function POST(req) {
  if (!(await staff())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return noDb();
  let body;
  try { body = await req.json(); } catch { body = {}; }

  // Quick sale: a walk-in who wants no paperwork. No customer, nothing emailed, and
  // it can be taken as paid on the spot, by whichever method the rep picked (none assumed).
  const quickSale = !!body.quickSale;
  const email = quickSale ? QUICK_SALE_EMAIL : normalizeEmail(body.email);
  const name = quickSale ? String(body.name || '').trim() || 'Walk-in sale' : String(body.name || '').trim();
  const paidNowMethod = quickSale && PAYMENT_METHODS[body.paidNow] ? body.paidNow : null;
  const hideHstNumber = !!body.hideHstNumber && !!body.taxInclusive && !!body.addHst;
  const items = Array.isArray(body.items) ? body.items : [];
  const addHst = !!body.addHst;
  // The rep typed prices with the tax already in them. The split happens in the
  // lib, from these same amounts — the browser's preview is never taken as read.
  const taxInclusive = !!body.taxInclusive;
  const daysUntilDue = Math.min(Math.max(parseInt(body.daysUntilDue, 10) || 14, 1), 90);
  const memo = String(body.memo || '').trim();
  const deliveryMethod = body.deliveryMethod === 'delivery' ? 'delivery' : 'pickup';
  const address = String(body.address || '').trim();
  const city = String(body.city || '').trim();
  const postal = String(body.postal || '').trim();
  const billingAddress = String(body.billingAddress || '').trim();
  const billingCity = String(body.billingCity || '').trim();
  const billingPostal = String(body.billingPostal || '').trim();
  const phone = String(body.phone || '').trim();
  const sendEmail = quickSale ? false : body.sendEmail !== false; // default true; only false explicitly skips the email
  const invoiceDate = String(body.invoiceDate || '').trim(); // optional 'YYYY-MM-DD' backdate (validated in lib)
  // Where the lead came from, and who sent it. Normalised in the lib (an
  // unrecognised source becomes NULL rather than its own bucket), so nothing is
  // validated here — a rejected sale over a reporting field is the wrong trade.
  const leadSource = String(body.leadSource || '').trim();
  const leadBy = String(body.leadBy || '').trim();

  if (!quickSale && !validEmail(email)) return NextResponse.json({ error: 'Enter a valid customer email.' }, { status: 400 });
  if (!items.some((it) => String(it?.description || '').trim() && Number(it?.amount) > 0)) {
    return NextResponse.json({ error: 'Add at least one line item with a description and a positive amount.' }, { status: 400 });
  }
  if (deliveryMethod === 'delivery' && (!address || !city || !postal)) {
    return NextResponse.json({ error: 'Delivery requires a street address, city, and postal code.' }, { status: 400 });
  }

  // Appliances are picked from stock, not typed. Checked here — the manual
  // invoice screens' route — and nowhere else: quote conversion, salvage,
  // dispatch client billing and Sarah raise invoices through their own paths and
  // must keep working. Anything they type still surfaces on Stock gaps.
  const stockWrong = await stockRuleProblem(items).catch(() => null);
  if (stockWrong) return NextResponse.json({ error: stockWrong }, { status: 400 });

  // Nothing a vendor dropped off goes out under cost + 20% (the owner's rule,
  // 2026-09-22). Checked on the PRE-TAX lines, so a tax-inclusive invoice is
  // compared like for like against a tax-in cost we pay in full. An ADMIN can
  // override — a deal is sometimes worth doing — and the override is deliberate
  // and per-save, never a setting.
  const floorWrong = await consignmentFloorCheck(items, { addHst, taxInclusive, onDate: invoiceDate || null });
  if (floorWrong && !(body.belowFloorOk && isAdmin(await getSession()))) {
    return NextResponse.json({ error: floorWrong, belowFloor: true }, { status: 400 });
  }

  // Reps on the flat sales plan need the owner's OK past 10% off. `belowFloor`
  // is what makes the form offer "ask an admin", the same path as above.
  const discountWrong = await discountProblem(items, await getSession(), { addHst, taxInclusive, onDate: invoiceDate || null });
  if (discountWrong) return NextResponse.json({ error: discountWrong, belowFloor: true }, { status: 400 });

  // Stamp the invoice with whoever is signed in. Taken from the session, never
  // from the request body — otherwise one rep could raise an invoice in another's
  // name, and the whole point is knowing who actually did it.
  const session = await getSession();
  try {
    // Free delivery comes off by itself for the owner and the reps (checkout's own rule).
    const free = await withFreeDelivery(items, { deliveryMethod, address, city, postal, addHst, taxInclusive, onDate: invoiceDate || null });
    const noDeliveryLine = deliveryLineProblem(free.items, deliveryMethod, { free: free.applied });
    if (noDeliveryLine) return NextResponse.json({ error: noDeliveryLine }, { status: 400 });
    const invoice = await createAndSendInvoice({
      name, email, items: free.items, addHst, taxInclusive, daysUntilDue, memo, deliveryMethod, address, city, postal, billingAddress, billingCity, billingPostal, phone, sendEmail, invoiceDate,
      createdBy: { email: session?.email, name: session?.name },
      leadSource, leadBy, hideHstNumber
    });
    let paymentNote = null;
    if (paidNowMethod) {
      try {
        const done = await checkedPayment(invoice.id, { method: paidNowMethod, paidDate: invoiceDate || undefined, body, apply: () => markInvoicePaid(invoice.id, paidNowMethod, invoiceDate || undefined) });
        if (done?.check?.warnings?.length) paymentNote = done.check.warnings.join(' ');
      } catch (e) {
        // The sale is raised and stays OPEN; only the "paid" step was refused. Saying so matters: a retry would raise it twice.
        if (e?.code !== 'DOUBLE_PAYMENT') throw e;
        paymentNote = `${invoice.number} was raised but NOT marked paid: ${e.message}`;
      }
    }
    await audit(session, { action: 'invoice.create', entity: 'invoice', entityId: invoice?.number, summary: `${quickSale ? 'Quick sale' : 'Invoice'} raised, total ${invoice?.total ?? '?'}${paidNowMethod ? ', paid ' + paidNowMethod : ''}${hideHstNumber ? ', HST number hidden on customer copy' : ''}`, detail: { total: invoice?.total ?? null, lines: items.length } });
    return NextResponse.json({ ok: true, invoice, paymentNote, freeDelivery: free.applied });
  } catch (e) {
    console.error('create invoice failed', e?.message || e);
    return NextResponse.json({ error: e?.message || 'Something went wrong creating the invoice.' }, { status: 500 });
  }
}

// Mark an open invoice paid (cash / e-transfer / etc.) or void it.
export async function PATCH(req) {
  if (!(await staff())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return noDb();
  let body;
  try { body = await req.json(); } catch { body = {}; }

  // Bulk repair — no specific invoice. Backfills orders for every paid invoice
  // missing one (fixes paid invoices invisible to the dashboard).
  if (body.action === 'backfill_all') {
    try {
      // The Sync button is the owner explicitly asking for the full sweep.
      const r = await backfillAllInvoiceOrders({ all: true });
      return NextResponse.json({ ok: true, ...r });
    } catch (e) {
      return NextResponse.json({ error: e?.message || 'Backfill failed.' }, { status: 500 });
    }
  }

  // Money a driver reported at the door, confirmed (or refused) from the
  // invoice's own row. No invoiceId of its own — the collection knows which
  // invoice it belongs to — so it is handled before that check.
  // Admin only, on both surfaces: confirming is what books the revenue.
  if (body.action === 'confirm_collection' || body.action === 'reject_collection') {
    if (!(await admin())) {
      return NextResponse.json({ error: 'Only an admin can confirm money received.' }, { status: 403 });
    }
    const session = await getSession();
    const by = { email: session?.email, name: session?.name };
    try {
      const r = body.action === 'confirm_collection'
        ? await confirmDoorCollection(body.collectionId, by, { amount: body.amount, method: body.method })
        : await rejectDoorCollection(body.collectionId, by, body.note);
      return NextResponse.json({ ok: true, ...r });
    } catch (e) {
      return NextResponse.json({ error: e?.message || 'Could not update that collection.' }, { status: 400 });
    }
  }

  const invoiceId = Number(body.invoiceId);
  if (!invoiceId) return NextResponse.json({ error: 'invoiceId is required.' }, { status: 400 });

  try {
    if (body.action === 'edit') {
      // Customer / fulfilment fields are optional on an edit: only keys actually
      // present are forwarded, so an editor that submits just the line items
      // can't blank someone's address.
      const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
      if (has('email')) {
        const e = normalizeEmail(body.email);
        if (!validEmail(e)) return NextResponse.json({ error: 'Enter a valid customer email.' }, { status: 400 });
      }
      if (has('deliveryMethod') && body.deliveryMethod === 'delivery') {
        const need = ['address', 'city', 'postal'].filter((k) => !String(body[k] || '').trim());
        if (need.length) {
          return NextResponse.json({ error: 'Delivery requires a street address, city, and postal code.' }, { status: 400 });
        }
      }
      // Same stock rule as creating, except lines already on the invoice pass —
      // an old sale typed before the rule existed must stay correctable.
      if (Array.isArray(body.items)) {
        const { rows: previous } = await query(
          'SELECT description, sku, amount, kind FROM invoice_items WHERE invoice_id = $1', [invoiceId]
        ).catch(() => ({ rows: [] }));
        const stockWrong = await stockRuleProblem(body.items, { previous }).catch(() => null);
        if (stockWrong) return NextResponse.json({ error: stockWrong }, { status: 400 });
        const floorWrong = await consignmentFloorCheck(body.items, { addHst: !!body.addHst, taxInclusive: !!body.taxInclusive, onDate: String(body.invoiceDate || '').trim() || null });
        if (floorWrong && !(body.belowFloorOk && isAdmin(await getSession()))) {
          return NextResponse.json({ error: floorWrong, belowFloor: true }, { status: 400 });
        }
        const discountWrong = await discountProblem(body.items, await getSession(), { addHst: !!body.addHst, taxInclusive: !!body.taxInclusive, onDate: String(body.invoiceDate || '').trim() || null, previous });
        if (discountWrong) return NextResponse.json({ error: `${discountWrong} Ask the owner to save this change.` }, { status: 400 });
      }
      // Free delivery on an edit: only for a sale dated since the rule, and never over a delivery already charged.
      let editItems = body.items;
      let freeApplied = false;
      if (Array.isArray(body.items) && has('deliveryMethod')) {
        const { rows: [was] } = await query(
          `SELECT to_char(created_at AT TIME ZONE 'America/Toronto', 'YYYY-MM-DD') AS day FROM invoices WHERE id = $1`, [invoiceId]
        ).catch(() => ({ rows: [] }));
        const { rows: previous } = await query('SELECT description, amount, kind FROM invoice_items WHERE invoice_id = $1', [invoiceId]).catch(() => ({ rows: null }));
        // If the stored sale cannot be read, nothing is changed.
        if (was && previous) {
          const r = await withFreeDelivery(body.items, {
            deliveryMethod: body.deliveryMethod, address: body.address, city: body.city, postal: body.postal,
            addHst: !!body.addHst, taxInclusive: !!body.taxInclusive, onDate: String(body.invoiceDate || '').trim() || was.day, previous
          });
          editItems = r.items;
          freeApplied = r.applied;
        }
      }
      if (Array.isArray(body.items)) {
        // A field the editor did not send is judged as stored. An unreadable sale is not blocked.
        const { rows: [now] } = await query(
          `SELECT delivery_method, to_char(created_at AT TIME ZONE 'America/Toronto', 'YYYY-MM-DD') AS day FROM invoices WHERE id = $1`, [invoiceId]
        ).catch(() => ({ rows: [] }));
        const noDeliveryLine = deliveryLineProblem(editItems, has('deliveryMethod') ? body.deliveryMethod : now?.delivery_method,
          { date: String(body.invoiceDate || '').trim() || now?.day, free: freeApplied });
        if (noDeliveryLine) return NextResponse.json({ error: noDeliveryLine }, { status: 400 });
      }
      const updated = await updateInvoice(invoiceId, {
        items: Array.isArray(editItems) ? editItems : [],
        addHst: !!body.addHst,
        taxInclusive: !!body.taxInclusive,
        memo: body.memo,
        invoiceDate: String(body.invoiceDate || '').trim(),
        ...(has('name') ? { name: body.name } : {}),
        ...(has('email') ? { email: normalizeEmail(body.email) } : {}),
        ...(has('phone') ? { phone: body.phone } : {}),
        ...(has('deliveryMethod') ? { deliveryMethod: body.deliveryMethod } : {}),
        ...(has('address') ? { address: body.address } : {}),
        ...(has('city') ? { city: body.city } : {}),
        ...(has('postal') ? { postal: body.postal } : {}),
        ...(has('billingAddress') ? { billingAddress: body.billingAddress } : {}),
        ...(has('billingCity') ? { billingCity: body.billingCity } : {}),
        ...(has('billingPostal') ? { billingPostal: body.billingPostal } : {}),
        ...(has('leadSource') ? { leadSource: body.leadSource } : {}),
        ...(has('leadBy') ? { leadBy: body.leadBy } : {}),
        ...(has('brand') ? { brand: body.brand } : {})
      });
      // Optionally re-email the customer the updated invoice. The save already
      // succeeded, so a mail failure is reported as a warning, not an error.
      let emailed = false, emailError = null;
      if (body.resend) {
        try { await resendInvoice(invoiceId); emailed = true; }
        catch (e) { emailError = e?.message || 'The invoice saved, but the email failed to send.'; }
      }
      await audit(await getSession(), { action: 'invoice.edit', entity: 'invoice', entityId: updated?.number || invoiceId, summary: `Invoice edited${updated?.total != null ? `, total now ${updated.total}` : ''}`, detail: { total: updated?.total ?? null, lines: Array.isArray(body.items) ? body.items.length : null } });
      return NextResponse.json({ ok: true, invoice: updated, emailed, emailError });
    }
    // Re-send the invoice email as-is (customer lost it / wrong inbox found).
    if (body.action === 'resend') {
      const r = await resendInvoice(invoiceId);
      return NextResponse.json({ ok: true, invoice: r });
    }
    if (body.action === 'backfill') {
      const r = await backfillInvoiceOrder(invoiceId);
      return NextResponse.json({ ok: true, invoice: r });
    }
    // Partial payment (deposit / instalment). Auto-completes to fully paid when
    // the recorded payments reach the invoice total.
    if (body.action === 'record_payment') {
      const payMethod = String(body.method || '').trim();
      const r = await checkedPayment(invoiceId, { method: payMethod, amount: body.amount, paidDate: String(body.paidDate || '').trim(), body, apply: () => recordInvoicePayment(invoiceId, {
        amount: body.amount, method: payMethod,
        paidDate: String(body.paidDate || '').trim(), note: body.note
      }) });
      await audit(await getSession(), { action: 'invoice.payment', entity: 'invoice', entityId: r?.number || invoiceId, summary: `Payment of ${body.amount} by ${body.method || '?'} recorded${r?.check ? (r.check.overridden ? ' (double-payment check overridden)' : r.check.verified ? ' (bank e-transfer matched)' : ' (NOT verified against a bank email)') : ''}`, detail: { amount: body.amount, method: body.method, check: r?.check || null } });
      return NextResponse.json({ ok: true, invoice: r });
    }
    // Remove a payment recorded in error (only while the invoice isn't settled).
    if (body.action === 'void_payment') {
      const r = await voidInvoicePayment(invoiceId, body.paymentId);
      await audit(await getSession(), { action: 'invoice.payment_void', entity: 'invoice', entityId: r?.number || invoiceId, summary: `Payment ${body.paymentId} removed: $${r?.removed ?? '?'} by ${r?.method || '?'}`, detail: { paymentId: body.paymentId, amount: r?.removed ?? null, method: r?.method || null } });
      return NextResponse.json({ ok: true, invoice: r });
    }
    if (body.action === 'void') {
      const voided = await voidInvoice(invoiceId);
      if (!voided) return NextResponse.json({ error: 'Only an open invoice can be voided.' }, { status: 409 });
      await audit(await getSession(), { action: 'invoice.void', entity: 'invoice', entityId: voided.number, summary: 'Invoice voided' });
      return NextResponse.json({ ok: true, invoice: { id: voided.id, number: voided.number, status: 'void' } });
    }
    // Whoever is signed in owns the refund, same rule as invoice creation: taken
    // from the session, never from the body.
    const actor = (await getSession())?.email || null;
    if (body.action === 'apply_credit') {
      const r = await applyStoreCreditToInvoice(invoiceId, body.code, { amount: body.amount, by: actor });
      await audit(await getSession(), { action: 'invoice.store_credit_used', entity: 'invoice', entityId: r.number || invoiceId, summary: `Store credit ${r.creditCode} applied: $${Number(r.creditUsed).toFixed(2)}` });
      return NextResponse.json({ ok: true, invoice: r });
    }
    // The published returns policy: final sale items are not refunded and every refund keeps the
    // restocking fee. Only an admin may go outside it, deliberately and with a reason on record.
    const refundKind = { refund: 'full', refund_items: 'items', refund_amount: 'amount' }[body.action];
    let override = '';
    if (refundKind) {
      const outside = await refundGuard(invoiceId, {
        kind: refundKind, itemIds: body.itemIds, skus: body.skus,
        restockingPct: body.restockingPct, amount: body.amount, asCredit: !!body.asCredit
      });
      if (outside) {
        const who = await getSession();
        if (!isAdmin(who)) return NextResponse.json({ error: `${outside} Only an admin can make an exception.` }, { status: 403 });
        if (!body.policyOverride || !String(body.reason || '').trim()) {
          return NextResponse.json({ error: `${outside} To make an exception, tick "Override the returns policy" and give a reason.`, needsOverride: true }, { status: 409 });
        }
        override = ' [POLICY OVERRIDE]';
      }
    }
    if (body.action === 'refund') {
      const refunded = await refundInvoice(invoiceId, {
        restockingPct: body.restockingPct, reason: body.reason, by: actor, asCredit: body.asCredit === true
      });
      await audit(await getSession(), { action: 'invoice.refund', entity: 'invoice', entityId: refunded?.number || invoiceId, summary: `${override ? override.trim() + ' ' : ''}Full refund${refunded?.storeCredit ? ' to store credit ' + refunded.storeCredit.code : ''}${body.restockingPct ? ` with ${body.restockingPct}% restocking` : ''}${body.reason ? `: ${body.reason}` : ''}` });
      return NextResponse.json({ ok: true, invoice: refunded });
    }
    // Per-unit refund: refund only the selected line items (invoice_items.id).
    // `restockingPct` keeps that share of their value as a fee.
    if (body.action === 'refund_items') {
      const itemIds = Array.isArray(body.itemIds) ? body.itemIds : [];
      const refunded = await refundInvoiceItems(invoiceId, {
        itemIds, restockingPct: body.restockingPct, reason: body.reason, by: actor, asCredit: body.asCredit === true
      });
      await audit(await getSession(), { action: 'invoice.refund_items', entity: 'invoice', entityId: refunded?.number || invoiceId, summary: `${override ? override.trim() + ' ' : ''}${itemIds.length} line(s) refunded${refunded?.storeCredit ? ' to store credit ' + refunded.storeCredit.code : ''}${body.reason ? `: ${body.reason}` : ''}`, detail: { itemIds } });
      return NextResponse.json({ ok: true, invoice: refunded });
    }
    // Money-only refund of an arbitrary amount (price adjustment / goodwill /
    // deposit handed back). Moves no stock — the per-line refund does that.
    if (body.action === 'refund_amount') {
      const refunded = await refundInvoiceAmount(invoiceId, {
        amount: body.amount, reason: body.reason, by: actor, asCredit: body.asCredit === true
      });
      await audit(await getSession(), { action: 'invoice.refund_amount', entity: 'invoice', entityId: refunded?.number || invoiceId, summary: `${override ? override.trim() + ' ' : ''}${body.amount} refunded${refunded?.storeCredit ? ' to store credit ' + refunded.storeCredit.code : ''}${body.reason ? `: ${body.reason}` : ''}`, detail: { amount: body.amount } });
      return NextResponse.json({ ok: true, invoice: refunded });
    }
    const method = String(body.method || '').trim();
    if (!PAYMENT_METHODS[method]) return NextResponse.json({ error: 'Pick a valid payment method.' }, { status: 400 });
    const invoice = await checkedPayment(invoiceId, { method, paidDate: String(body.paidDate || '').trim(), body, apply: () => markInvoicePaid(invoiceId, method, String(body.paidDate || '').trim()) });
    await audit(await getSession(), { action: 'invoice.paid', entity: 'invoice', entityId: invoice?.number || invoiceId, summary: `Marked paid by ${method}${invoice?.check ? (invoice.check.overridden ? ' (double-payment check overridden)' : invoice.check.verified ? ' (bank e-transfer matched)' : method === 'etransfer' ? ' (NOT verified against a bank email)' : '') : ''}` });
    return NextResponse.json({ ok: true, invoice });
  } catch (e) {
    const b = blocked(e); if (b) return b;
    console.error('update invoice failed', e?.message || e);
    return NextResponse.json({ error: e?.message || 'Could not update the invoice.' }, { status: 500 });
  }
}

// Permanently delete an invoice created in error (open/void only — paid ones
// must be refunded). Body: { invoiceId }.
export async function DELETE(req) {
  if (!(await staff())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  if (!hasDb()) return noDb();
  let body;
  try { body = await req.json(); } catch { body = {}; }
  const invoiceId = Number(body.invoiceId);
  if (!invoiceId) return NextResponse.json({ error: 'invoiceId is required.' }, { status: 400 });
  try {
    const res = await deleteInvoice(invoiceId);
    await audit(await getSession(), { action: 'invoice.delete', entity: 'invoice', entityId: res?.number || invoiceId, summary: `Invoice deleted${res?.snapshot ? ` — ${res.snapshot.name || 'no name'}, total ${res.snapshot.total}, raised by ${res.snapshot.created_by_name || res.snapshot.created_by || 'unknown'}` : ''}`, detail: res?.snapshot || null });
    return NextResponse.json({ ok: true, invoice: res });
  } catch (e) {
    console.error('delete invoice failed', e?.message || e);
    return NextResponse.json({ error: e?.message || 'Could not delete the invoice.' }, { status: 400 });
  }
}
