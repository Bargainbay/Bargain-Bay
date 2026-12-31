// Saving a change to an invoice, with every rule that guards it. One copy, used by the
// invoice screen (/api/admin/invoices) and by the owner approving a rep's change.
import { audit } from './audit';
import { isAdmin, validEmail, normalizeEmail } from './auth';
import { query } from './db';
import { stockRuleProblem } from './stock-reconcile';
import { priceInvoice, updateInvoice, resendInvoice } from './invoices';
import { consignmentFloorProblem } from './consignment';
import { discountProblem } from './flat-discount';
import { withFreeDelivery } from './free-delivery-server';
import { deliveryLineProblem } from './delivery-line';
import { applyInvoiceCoupon, syncEditedCoupon } from './invoice-coupon';
import { PROMO_PREFIX, isPromoLine, withoutPromoLines } from './promo-line';
import { phoneProblem } from './constants';

const fail = (data) => ({ status: 400, data });

// A promo line already on the sale (and not made bigger) is the company's
// discount, and so is the one the server is about to work out: neither counts
// against a rep's limit. A hand-typed or enlarged one still does.
function judgedForDiscount(items, previous, couponCode) {
  const size = (l) => Math.abs(Number(l.typed_amount ?? l.amount) || 0);
  const was = (previous || []).filter(isPromoLine);
  const unchanged = (l) => isPromoLine(l) && was.some((p) => p.description === l.description && Math.abs(Number(l.amount) || 0) <= size(p) + 0.05);
  return {
    items: couponCode ? withoutPromoLines(items) : items.filter((l) => !unchanged(l)),
    previous: withoutPromoLines(previous)
  };
}

// The floor is a rule about PRE-TAX money, and the figures arriving from a
// tax-inclusive invoice are not pre-tax yet — so convert them exactly the way
// the invoice itself will be stored (normalizeLines), rather than dividing by
// 1.13 here and drifting from it.
export async function consignmentFloorCheck(items, { addHst, taxInclusive, onDate = null }) {
  try {
    const { lineItems } = priceInvoice(items, { addHst, taxInclusive: !!taxInclusive && !!addHst, onDate });
    return await consignmentFloorProblem(lineItems);
  } catch (e) {
    console.error('consignment floor check failed', e?.message || e);
    return ''; // degrade open: losing a sale to a failed check is the worse outcome
  }
}

/** `body` is what the edit screen sends. Returns { status, data }; unexpected errors throw. */
export async function applyInvoiceEdit(invoiceId, body, session) {
  // Customer / fulfilment fields are optional on an edit: only keys actually
  // present are forwarded, so an editor that submits just the line items
  // can't blank someone's address.
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  if (has('email')) {
    const e = normalizeEmail(body.email);
    if (!validEmail(e)) return fail({ error: 'Enter a valid customer email.' });
  }
  if (has('phone') && phoneProblem(body.phone)) return fail({ error: phoneProblem(body.phone) });
  if (has('deliveryMethod') && body.deliveryMethod === 'delivery') {
    const need = ['address', 'city', 'postal'].filter((k) => !String(body[k] || '').trim());
    if (need.length) {
      return fail({ error: 'Delivery requires a street address, city, and postal code.' });
    }
  }
  const couponCode = String(body.couponCode || '').trim();
  // The promo lines and order the sale had before this edit.
  let promoBefore = [], orderBefore = null;
  // Same stock rule as creating, except lines already on the invoice pass —
  // an old sale typed before the rule existed must stay correctable.
  if (Array.isArray(body.items)) {
    const { rows: previous } = await query(
      'SELECT description, sku, amount, kind, typed_amount FROM invoice_items WHERE invoice_id = $1', [invoiceId]
    ).catch(() => ({ rows: [] }));
    promoBefore = previous.filter(isPromoLine);
    const stockWrong = await stockRuleProblem(body.items, { previous }).catch(() => null);
    if (stockWrong) return fail({ error: stockWrong });
    const floorWrong = await consignmentFloorCheck(body.items, { addHst: !!body.addHst, taxInclusive: !!body.taxInclusive, onDate: String(body.invoiceDate || '').trim() || null });
    if (floorWrong && !(body.belowFloorOk && isAdmin(session))) {
      return fail({ error: floorWrong, belowFloor: true });
    }
    const judged = judgedForDiscount(body.items, previous, couponCode);
    const discountWrong = await discountProblem(judged.items, session, { addHst: !!body.addHst, taxInclusive: !!body.taxInclusive, onDate: String(body.invoiceDate || '').trim() || null, previous: judged.previous });
    if (discountWrong) return fail({ error: `${discountWrong} Ask the owner to save this change.` });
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
    if (noDeliveryLine) return fail({ error: noDeliveryLine });
  }
  let promo = null;
  let saleEmail = null;
  if (Array.isArray(body.items)) {
    const { rows: [sale] } = await query(
      `SELECT order_id, email, to_char(created_at AT TIME ZONE 'America/Toronto', 'YYYY-MM-DD') AS day FROM invoices WHERE id = $1`, [invoiceId]
    ).catch(() => ({ rows: [] }));
    orderBefore = sale?.order_id || null;
    saleEmail = has('email') ? normalizeEmail(body.email) : sale?.email;
    if (couponCode) {
      promo = await applyInvoiceCoupon(editItems, couponCode, {
        email: saleEmail, addHst: !!body.addHst, taxInclusive: !!body.taxInclusive,
        onDate: String(body.invoiceDate || '').trim() || sale?.day || null, orderId: orderBefore
      });
      if (!promo.ok) return fail({ error: promo.error });
      editItems = promo.items;
    }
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
  // The code's use and the affiliate's sale follow the saved lines. The edit
  // already succeeded, so a failure here is logged, not thrown.
  if (Array.isArray(body.items)) {
    try {
      const orderId = orderBefore || (await query('SELECT order_id FROM invoices WHERE id = $1', [invoiceId])).rows[0]?.order_id;
      await syncEditedCoupon({ orderId, previous: promoBefore, items: editItems, promo, email: saleEmail });
    } catch (e) {
      console.error('promo code not booked on edit', e?.message || e);
    }
  }
  // Optionally re-email the customer the updated invoice. The save already
  // succeeded, so a mail failure is reported as a warning, not an error.
  let emailed = false, emailError = null;
  if (body.resend) {
    try { await resendInvoice(invoiceId); emailed = true; }
    catch (e) { emailError = e?.message || 'The invoice saved, but the email failed to send.'; }
  }
  await audit(session, { action: 'invoice.edit', entity: 'invoice', entityId: updated?.number || invoiceId, summary: `Invoice edited${updated?.total != null ? `, total now ${updated.total}` : ''}`, detail: { total: updated?.total ?? null, lines: Array.isArray(body.items) ? body.items.length : null } });
  return { status: 200, data: { ok: true, invoice: updated, emailed, emailError } };
}
