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

const fail = (data) => ({ status: 400, data });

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
  if (has('deliveryMethod') && body.deliveryMethod === 'delivery') {
    const need = ['address', 'city', 'postal'].filter((k) => !String(body[k] || '').trim());
    if (need.length) {
      return fail({ error: 'Delivery requires a street address, city, and postal code.' });
    }
  }
  // Same stock rule as creating, except lines already on the invoice pass —
  // an old sale typed before the rule existed must stay correctable.
  if (Array.isArray(body.items)) {
    const { rows: previous } = await query(
      'SELECT description, sku, amount, kind FROM invoice_items WHERE invoice_id = $1', [invoiceId]
    ).catch(() => ({ rows: [] }));
    const stockWrong = await stockRuleProblem(body.items, { previous }).catch(() => null);
    if (stockWrong) return fail({ error: stockWrong });
    const floorWrong = await consignmentFloorCheck(body.items, { addHst: !!body.addHst, taxInclusive: !!body.taxInclusive, onDate: String(body.invoiceDate || '').trim() || null });
    if (floorWrong && !(body.belowFloorOk && isAdmin(session))) {
      return fail({ error: floorWrong, belowFloor: true });
    }
    const discountWrong = await discountProblem(body.items, session, { addHst: !!body.addHst, taxInclusive: !!body.taxInclusive, onDate: String(body.invoiceDate || '').trim() || null, previous });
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
  await audit(session, { action: 'invoice.edit', entity: 'invoice', entityId: updated?.number || invoiceId, summary: `Invoice edited${updated?.total != null ? `, total now ${updated.total}` : ''}`, detail: { total: updated?.total ?? null, lines: Array.isArray(body.items) ? body.items.length : null } });
  return { status: 200, data: { ok: true, invoice: updated, emailed, emailError } };
}
