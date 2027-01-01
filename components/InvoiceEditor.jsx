'use client';
import { useState } from 'react';
import InvoiceLines, { fromInvoice, toPayload, stockLineProblem } from './InvoiceLines';
import { phoneProblem, isCardFeeLine } from '../lib/constants';
import TaxMode, { previewTotals, modeOf, NO_TAX, servicesBeforeTax } from './TaxMode';
import useFreeDelivery from './useFreeDelivery';
import { deliveryLineProblem, withDeliveryLine, withoutAutoDeliveryLine } from '../lib/delivery-line';
import { toInclusiveLines } from '../lib/tax';
import { isCreditLine } from '../lib/invoice-lines';
import LeadSource, { whatsWrongWithLead } from './LeadSource';
import { searchStockUnits } from '../lib/stock-match';
import { INVOICE_SERVICES } from '../lib/constants';
import AskOwner from './AskOwner';
import PromoCode, { usePromoCode } from './PromoCode';

// Edit an invoice: the customer's details, the line items (add, remove, reprice,
// change warranty, add a service or a unit from stock), HST, memo and issue date.
// Works on a settled invoice too — correcting a three-month-old sale adjusts that
// sale in the month it happened, rather than booking anything new today.
// Saves via PATCH action 'edit'.
const fmtMoney = (n) => '$' + (Number(n) || 0).toFixed(2);

export default function InvoiceEditor({ invoice, inventory = [], senders = [], admin = false }) {
  const status = invoice.status || 'open';
  const settled = status === 'paid';
  const paidSoFar = Number(invoice.amountPaid) || 0;
  const originalTotal = Number(invoice.total) || 0;
  const [name, setName] = useState(invoice.name || '');
  const [email, setEmail] = useState(invoice.email || '');
  const [phone, setPhone] = useState(invoice.phone || '');
  const [deliveryMethod, setDeliveryMethod] = useState(invoice.deliveryMethod === 'delivery' ? 'delivery' : 'pickup');
  const [address, setAddress] = useState(invoice.address || '');
  const [city, setCity] = useState(invoice.city || '');
  const [postal, setPostal] = useState(invoice.postal || '');
  const [billingAddress, setBillingAddress] = useState(invoice.billingAddress || '');
  const [billingCity, setBillingCity] = useState(invoice.billingCity || '');
  const [billingPostal, setBillingPostal] = useState(invoice.billingPostal || '');
  // Reopen in the terms it was quoted in. Stored line amounts are ALWAYS pre-tax;
  // an invoice keyed tax-in is shown back as the figures the rep typed, or they
  // open a $1,000 sale and find $884.96 in the box.
  const [taxMode, setTaxMode] = useState(() => modeOf(Number(invoice.hst) > 0, invoice.taxInclusive));
  const [items, setItems] = useState(() => {
    const rows = fromInvoice(invoice.items, { servicesAsStored: servicesBeforeTax(invoice.invoiceDate) });
    if (!invoice.taxInclusive || !(Number(invoice.hst) > 0)) return rows;
    // A tax-in invoice raised since we started keeping typed_amount comes back
    // exactly as it was keyed — nothing to reconstruct.
    if (rows.every((r) => r.typedAmount != null)) return rows;
    // Older ones only have the pre-tax amounts, so the tax-in figures have to be
    // derived, and a derivation cannot land on the cent — the split moved a
    // rounding cent onto the biggest line and grossing back up can't put it back.
    // All-or-nothing on purpose: deriving only SOME rows would leave the boxes
    // not adding up to the invoice total.
    //
    // toInclusiveLines works in the SIGNED amounts an invoice is stored in, so
    // the credits have to go back to negative first. fromInvoice hands them over
    // positive, the way the form shows them, and feeding those straight in made
    // a $50 trade-in read as +$50: the total it was reconciling against was then
    // $100 adrift, and the fix-up spread that error across every line. A washer
    // typed at $750 came back as $716.65.
    const shown = toInclusiveLines(toPayload(rows).map((r) => Number(r.amount) || 0), Number(invoice.total) || null);
    return rows.map((r, i) => ({ ...r, amount: (isCreditLine(r.kind) ? Math.abs(shown[i]) : shown[i]).toFixed(2) }));
  });
  // A salvage / parts-only invoice was raised with no HST on it. Re-saving one
  // must not quietly add 13% to a sale that's already been settled.
  const addHst = taxMode !== NO_TAX;
  const [memo, setMemo] = useState(invoice.memo || '');
  // Correcting where a sale came from is ordinary — the answer often arrives
  // after the fact ("that was Dave's customer"). An invoice raised before this
  // existed opens blank, which is correct: nobody has answered for it yet.
  const [leadSource, setLeadSource] = useState(invoice.leadSource || '');
  const [leadBy, setLeadBy] = useState(invoice.leadBy || '');
  const [brand, setBrand] = useState(invoice.brand || 'bargain_bay');
  const [invoiceDate, setInvoiceDate] = useState(invoice.invoiceDate || '');
  const todayToronto = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [belowFloor, setBelowFloor] = useState(false);
  const [belowFloorOk, setBelowFloorOk] = useState(false);
  const [done, setDone] = useState('');
  // The invoice email is a payment request, so it's only offered — and only
  // pre-ticked — while money is still owed.
  const [resend, setResend] = useState(!settled);

  const promo = usePromoCode({ items, setItems, email, addHst, taxInclusive: taxMode === 'inclusive', invoiceDate: invoiceDate || invoice.invoiceDate, invoiceId: invoice.id });

  // The shared stock search — stove finds ranges, 24\" is a size (lib/stock-match.js).
  const matches = searchStockUnits(inventory, q).units;
  function pickInventory(u) {
    setItems((xs) => [...xs, { description: u.description, amount: String(u.price), sku: u.id, kind: 'unit', warrantyMonths: u.warrantyMonths || 12 }]);
    setQ('');
  }

  const free = useFreeDelivery({ lines: toPayload(items), taxInclusive: taxMode === 'inclusive', deliveryMethod, address, city, postal,
    date: invoiceDate || invoice.invoiceDate, previous: invoice.items });
  const signed = free.lines.map((it) => Number(it.amount) || 0);
  const preview = previewTotals(signed, taxMode, free.lines.map((it) => it.kind), invoiceDate || invoice.invoiceDate);
  const { subtotal, hst, total } = preview;
  // What a credit card fee is charged on: the sale without the fee, before tax.
  const feeless = free.lines.filter((it) => !isCardFeeLine(it.kind, it.description));
  const goodsTotals = previewTotals(feeless.map((it) => Number(it.amount) || 0), taxMode, feeless.map((it) => it.kind), invoiceDate || invoice.invoiceDate);
  // With money already in, the fee is only on what is still owed.
  const owingShare = paidSoFar > 0 && paidSoFar < goodsTotals.total ? (goodsTotals.total - paidSoFar) / goodsTotals.total : 1;
  const cardFeeBase = goodsTotals.subtotal * owingShare;

  // Same as the new-invoice form: switching only re-reads what's in the boxes,
  // it never rewrites them. Choosing "prices include HST" on 750 + 100 - 50
  // makes this an $800 sale with the tax backed out of it, not an $800 subtotal
  // grossed up to $904. The boxes still open showing the figures the rep
  // originally typed (see the items initialiser above) — that part is display,
  // and stays.
  const changeTaxMode = setTaxMode;
  const fmt = (n) => '$' + n.toFixed(2);
  // How this edit lands: which way the sale moves, and where that leaves the
  // customer against what they've already handed over.
  const delta = total - originalTotal;
  const owing = Math.max(0, total - paidSoFar);
  const overpaid = Math.max(0, paidSoFar - total);

  // What a save sends; also what "Ask the owner" hands over for approval.
  function editBody() {
    return { invoiceId: invoice.id, action: 'edit', belowFloorOk, items: toPayload(items), addHst, couponCode: promo.code,
          taxInclusive: taxMode === 'inclusive', memo,
          resend: resend && !settled,
          name, email, phone, deliveryMethod, address, city, postal, billingAddress, billingCity, billingPostal,
          leadSource, leadBy, brand,
          // Only send a date the owner actually changed — sending the original
          // back unchanged would still re-stamp created_at to noon that day.
          invoiceDate: invoiceDate !== (invoice.invoiceDate || '') ? invoiceDate : '' };
  }

  async function save() {
    // Deliberately NOT the new-invoice rule. An invoice raised before this
    // existed has no source, and forcing one here would make somebody fixing a
    // typo on a three-month-old sale guess where that lead came from — and a
    // guessed source is worse than a blank one, because it counts. So: adding
    // one is welcome, clearing one that was recorded is refused, and a source
    // that needs a name still needs one.
    if (phoneProblem(phone)) { setErr(phoneProblem(phone)); return; }
    const hadSource = !!invoice.leadSource;
    if (hadSource && !leadSource) {
      setErr('This sale already says where the customer came from — pick a source rather than clearing it. If it was recorded wrongly, choose the right one.');
      return;
    }
    const leadWrong = leadSource ? whatsWrongWithLead(leadSource, leadBy) : '';
    if (leadWrong) { setErr(leadWrong); return; }
    // New appliance lines are picked from stock. Lines typed before that rule
    // existed are marked legacy and pass untouched.
    const stockWrong = stockLineProblem(items);
    if (stockWrong) { setErr(stockWrong); return; }
    const noLine = deliveryLineProblem(free.lines, deliveryMethod, { date: invoiceDate || invoice.invoiceDate, free: free.applied });
    if (noLine) { setErr(noLine); return; }
    setBusy(true); setErr('');
    try {
      const res = await fetch('/api/admin/invoices', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editBody())
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error || 'Could not save.'); setBelowFloor(!!d.belowFloor && admin); return; }
      setBelowFloor(false);
      if (d.emailError) {
        // Saved, but the email didn't go out — stay on the page so it's seen.
        setErr(`Saved, but the email failed: ${d.emailError} Use “Resend email” on the invoice list to retry.`);
        return;
      }
      setDone(d.emailed ? `✓ Saved — updated invoice emailed to ${invoice.email}. Returning…` : '✓ Saved. Returning to invoices…');
      setTimeout(() => { window.location.href = '/admin/invoices'; }, 900);
    } catch {
      setErr('Network error — please try again.');
    } finally {
      setBusy(false);
    }
  }

  if (done) return <div className="notice-box">{done}</div>;

  return (
    <div>

      {settled && (
        <div className="notice-box" style={{ marginTop: 0 }}>
          This invoice is <b>paid</b>. Correcting it adjusts the original sale <b>on its own date</b> —
          drop a $1,500 line to $1,300 and that month&apos;s revenue moves by −$200. Nothing is booked today
          and nothing is counted twice.
          <div style={{ marginTop: 4 }}>
            Repricing a line leaves its unit sold and off the website. Only <b>removing</b> a line puts that
            unit back on sale.
          </div>
        </div>
      )}

      <div className="form-2col">
        <div className="field">
          <label>Customer name</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Jane Smith" />
        </div>
        <div className="field">
          <label>Customer email *</label>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="jane@example.com" autoComplete="off" />
        </div>
      </div>

      <div className="field">
        <label>Fulfilment</label>
        <div style={{ display: 'flex', gap: 18, margin: '2px 0 6px' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, fontWeight: 400 }}>
            <input type="radio" name="edm" style={{ width: 'auto' }} checked={deliveryMethod === 'pickup'} onChange={() => { setDeliveryMethod('pickup'); setItems(withoutAutoDeliveryLine); }} /> Pickup
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, fontWeight: 400 }}>
            <input type="radio" name="edm" style={{ width: 'auto' }} checked={deliveryMethod === 'delivery'} onChange={() => { setDeliveryMethod('delivery'); setItems(withDeliveryLine); }} /> Delivery
          </label>
        </div>
        {deliveryMethod === 'delivery' && (
          <div style={{ marginTop: 4 }}>
            <input style={{ marginBottom: 8 }} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street address" />
            <div style={{ display: 'flex', gap: 8 }}>
              <input value={city} onChange={(e) => setCity(e.target.value)} placeholder="City" />
              <input style={{ width: 150 }} value={postal} onChange={(e) => setPostal(e.target.value)} placeholder="Postal code" />
            </div>
          </div>
        )}
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Billing address (the address on the customer&rsquo;s card)</div>
          <input style={{ marginBottom: 8 }} value={billingAddress} onChange={(e) => setBillingAddress(e.target.value)} placeholder="Billing street address" />
          <div style={{ display: 'flex', gap: 8 }}>
            <input value={billingCity} onChange={(e) => setBillingCity(e.target.value)} placeholder="City" />
            <input style={{ width: 150 }} value={billingPostal} onChange={(e) => setBillingPostal(e.target.value)} placeholder="Postal code" />
          </div>
        </div>
        <input style={{ marginTop: 8 }} value={phone} onChange={(e) => setPhone(e.target.value)} type="tel" placeholder="Customer phone *" />
        <div className="hint">These flow onto the matching BB order too, so the two never disagree.</div>
      </div>

      {inventory.length > 0 && (
        <div className="field">
          <label>Add a unit from stock</label>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search stock by model, name, or SKU…" />
          {matches.length > 0 && (
            <div style={{ border: '1px solid var(--line)', borderRadius: 8, marginTop: 4, maxHeight: 230, overflowY: 'auto' }}>
              {matches.map((u) => (
                <button type="button" key={u.id} onClick={() => pickInventory(u)}
                  style={{ display: 'flex', justifyContent: 'space-between', gap: 12, width: '100%', textAlign: 'left', padding: '8px 11px', background: 'none', border: 'none', borderBottom: '1px solid var(--line-soft)', cursor: 'pointer', fontSize: 13.5, color: 'var(--ink)' }}>
                  <span>{u.description}</span>
                  <span style={{ whiteSpace: 'nowrap', color: 'var(--muted)', fontWeight: 600 }}>${u.price.toFixed(2)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <InvoiceLines cardFeeBase={cardFeeBase} items={items} setItems={setItems} services={INVOICE_SERVICES} showCost={admin} stock={inventory} taxInclusive={taxMode === 'inclusive'} />
      {free.note && <div className="hint" style={{ color: 'var(--ok)', marginTop: 6, fontWeight: 600 }}>✓ {free.note}</div>}

      <PromoCode promo={promo} />

      <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap', margin: '6px 0 12px' }}>
        <TaxMode mode={taxMode} onChange={changeTaxMode} onDate={invoiceDate || invoice.invoiceDate} />
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}
          title="Backdate for a sale rung up late — the invoice shows this date. Revenue counts on the PAID date, set when you mark it paid.">
          Invoice date
          <input style={{ width: 150 }} type="date" max={todayToronto} value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
        </label>
      </div>

      <label className="field" style={{ maxWidth: 280 }}
             title="Decides the letterhead, the sender and the contact details. Services we deliver are RS Solutions; appliances are Bargain Bay.">
        Issued by
        <select value={brand} onChange={(e) => setBrand(e.target.value)}>
          <option value="bargain_bay">Bargain Bay</option>
          <option value="rs_solutions">RS Solutions</option>
        </select>
      </label>

      <LeadSource source={leadSource} setSource={setLeadSource} by={leadBy} setBy={setLeadBy} senders={senders} />

      <div className="field">
        <label>Memo / notes (optional)</label>
        <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="Shown on the invoice" />
      </div>

      {/* What this edit actually does to the money, before it's saved. */}
      {(Math.abs(total - originalTotal) > 0.005 || paidSoFar > 0) && (
        <div className={overpaid > 0.005 ? 'error-box' : 'notice-box'} style={{ lineHeight: 1.6 }}>
          {Math.abs(total - originalTotal) > 0.005 && (
            <div>
              Total {delta < 0 ? 'drops' : 'rises'} from <b>{fmtMoney(originalTotal)}</b> to <b>{fmtMoney(total)}</b> —
              this sale&apos;s revenue moves by <b>{delta < 0 ? '−' : '+'}{fmtMoney(Math.abs(delta))}</b>
              {invoice.invoiceDate ? <> on <b>{invoice.invoiceDate}</b>, its original date</> : null}.
            </div>
          )}
          {paidSoFar > 0 && (
            <div>
              {fmtMoney(paidSoFar)} received so far.{' '}
              {overpaid > 0.005
                ? <b>You&apos;ll owe the customer {fmtMoney(overpaid)} back</b>
                : owing > 0.005
                  ? <>The invoice will show <b>{fmtMoney(owing)} still owing</b>{settled ? ' and go back to part-paid' : ''}.</>
                  : <>That covers it in full.</>}
            </div>
          )}
          {overpaid > 0.005 && (
            <div style={{ marginTop: 4 }}>
              Saving records the corrected sale. Handing the money back is a separate step —
              this doesn&apos;t move any cash on its own.
            </div>
          )}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 8 }}>
        <div style={{ fontSize: 14, color: 'var(--muted)' }}>
          Subtotal {fmt(subtotal)}{addHst ? ` · HST ${fmt(hst)}` : ''} · <b style={{ color: 'var(--charcoal)' }}>Total {fmt(total)}</b>
          {taxMode === 'inclusive' && <span> — the {fmt(preview.quoted)} you typed</span>}
        </div>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          {!settled && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13.5 }}
              title={`Re-send the invoice email (with e-transfer instructions) to ${email} after saving`}>
              <input type="checkbox" style={{ width: 'auto' }} checked={resend} onChange={(e) => setResend(e.target.checked)} />
              Email the updated invoice
            </label>
          )}
          <a className="btn" href="/admin/invoices">Cancel</a>
          <button className="btn accent" disabled={busy} onClick={save}>{busy ? 'Saving…' : (resend && !settled) ? 'Save & email' : 'Save changes'}</button>
        </div>
        {/* With the button, not at the top of the page — see InvoiceForm. */}
        {err && <div className="error-box" style={{ marginTop: 10 }}>{err}</div>}
        <AskOwner error={err} edit={editBody} what={`Change to invoice ${invoice.number}: ${items.map((i) => `${i.description} $${i.amount}`).join('; ')}`} />
        {belowFloor && (
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 8, fontSize: 13.5 }}>
            <input type="checkbox" checked={belowFloorOk} onChange={(e) => setBelowFloorOk(e.target.checked)} />
            <span>Sell it under the floor anyway. <span className="hint" style={{ margin: 0 }}>We still owe the vendor their cost in full. Admin only, and only this save.</span></span>
          </label>
        )}
      </div>
    </div>
  );
}
