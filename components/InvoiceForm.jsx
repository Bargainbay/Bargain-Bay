'use client';
import { useState, useRef, useEffect } from 'react';
import { PROMO_PREFIX, isPromoLine, withoutPromoLines } from '../lib/promo-line';
import { loadGoogleMaps, placesReady, mapsKey } from '../lib/maps';
import InvoiceLines, { blankItem, toPayload, stockLineProblem, creditItem } from './InvoiceLines';
import { isCardFeeLine } from '../lib/constants';
import TaxMode, { previewTotals } from './TaxMode';
import LeadSource, { whatsWrongWithLead } from './LeadSource';
import useFreeDelivery from './useFreeDelivery';
import { deliveryLineProblem, withDeliveryLine, withoutAutoDeliveryLine } from '../lib/delivery-line';
import { priceToType } from '../lib/invoice-lines';
import { searchStockUnits } from '../lib/stock-match';
import { INVOICE_SERVICES, QUICK_SALE_EMAIL } from '../lib/constants';
// Business days run on Toronto time (same as the dashboard's buckets).
const todayToronto = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });

export default function InvoiceForm({ inventory = [], customers = [], senders = [], hideCost = false, repCost = false, myLead = '' }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [items, setItems] = useState([blankItem()]);
  const [q, setQ] = useState('');
  const [custOpen, setCustOpen] = useState(false);
  // 'exclusive' | 'inclusive' — how to read the amounts in the boxes. Every sale
  // here carries HST; the only question is whether it's already in the price.
  const [taxMode, setTaxMode] = useState('exclusive');
  const addHst = true;
  const [sendEmail, setSendEmail] = useState(true);
  const [quickSale, setQuickSale] = useState(false);   // walk-in, no customer details, nothing emailed
  // How a quick sale was paid. No default, so nobody is booked as cash unless somebody said so ('unpaid' = leave open).
  const [paidNow, setPaidNow] = useState('');
  const [hideHst, setHideHst] = useState(false);        // cash + tax-in: customer copy leaves our HST number off
  const [daysUntilDue, setDaysUntilDue] = useState(14);
  const [invoiceDate, setInvoiceDate] = useState(todayToronto());
  const [memo, setMemo] = useState('');
  // Where the sale came from. Deliberately starts EMPTY rather than defaulting to
  // walk-in: a default is what gets left in place, and a report where nine sales
  // in ten say walk-in because nobody looked is worse than no report.
  const [leadSource, setLeadSource] = useState('');
  const [leadBy, setLeadBy] = useState('');
  // Reps on the commission plan answer this on every sale: it is what pays them.
  const [whose, setWhose] = useState('');
  function pickWhose(v) {
    setWhose(v);
    if (v === 'mine') setLeadBy(myLead);
    else if (leadBy === myLead) setLeadBy('');
  }
  const [deliveryMethod, setDeliveryMethod] = useState('pickup');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [postal, setPostal] = useState('');
  const [billingAddress, setBillingAddress] = useState('');
  const [billingCity, setBillingCity] = useState('');
  const [billingPostal, setBillingPostal] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // A refused below-floor sale, and the admin's deliberate go-ahead for it.
  const [belowFloor, setBelowFloor] = useState(false);
  const [belowFloorOk, setBelowFloorOk] = useState(false);
  const [done, setDone] = useState(null);
  // A rep's ask for an admin to approve the refused sale.
  const [asked, setAsked] = useState(null);
  const [belowFloorRep, setBelowFloorRep] = useState(false);
  const [repNote, setRepNote] = useState('');
  const acDone = useRef(false);
  // A promo code: typed, applied, and re-worked whenever the lines change.
  const [codeBox, setCodeBox] = useState('');
  const [promoCode, setPromoCode] = useState('');
  const [promoNote, setPromoNote] = useState('');
  const promoLines = JSON.stringify(toPayload(withoutPromoLines(items)));
  useEffect(() => {
    if (!promoCode) return undefined;
    let live = true;
    const t = setTimeout(async () => {
      try {
        const res = await fetch('/api/admin/invoices/coupon', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: promoCode, items: JSON.parse(promoLines), email, addHst, taxInclusive: taxMode === 'inclusive', invoiceDate }) });
        const d = await res.json();
        if (!live) return;
        setPromoNote(d.ok ? `${d.code} applied: $${d.amount.toFixed(2)} off.` : d.error || 'Could not check that code.');
        setItems((xs) => {
          const rest = withoutPromoLines(xs);
          return d.ok ? [...rest, creditItem('discount', PROMO_PREFIX + d.code, d.amount.toFixed(2))] : rest;
        });
      } catch { if (live) setPromoNote('Network error — the code was not checked.'); }
    }, 500);
    return () => { live = false; clearTimeout(t); };
  }, [promoCode, promoLines, taxMode, invoiceDate, email, addHst]);
  function removePromo() { setPromoCode(''); setCodeBox(''); setPromoNote(''); setItems((xs) => (xs.some(isPromoLine) ? withoutPromoLines(xs) : xs)); }
  // Sent whenever a code is applied: the server refuses a bad one rather than dropping it silently.
  const couponCode = promoCode;
  const hasMaps = !!mapsKey();

  // Attach Google Places autocomplete the first time the address field is focused.
  // Uses the focused input directly (e.currentTarget) and polls until the async
  // Places library is actually ready — robust against the load timing that broke
  // a mount-time effect. No-op without NEXT_PUBLIC_GOOGLE_MAPS_API_KEY.
  async function attachAutocomplete(e) {
    if (acDone.current) return;
    const input = e.currentTarget;
    await loadGoogleMaps();
    const places = await placesReady();
    if (acDone.current || !places || !input) return;
    acDone.current = true;
    try {
      const ac = new places.Autocomplete(input, {
        componentRestrictions: { country: 'ca' },
        fields: ['address_components'],
        types: ['address']
      });
      ac.addListener('place_changed', () => {
        const comps = ac.getPlace()?.address_components || [];
        const get = (type, short) => comps.find((c) => c.types.includes(type))?.[short ? 'short_name' : 'long_name'] || '';
        const street = [get('street_number'), get('route')].filter(Boolean).join(' ');
        const town = get('locality') || get('postal_town') || get('sublocality_level_1') || '';
        const code = get('postal_code', true);
        if (street) setAddress(street);
        if (town) setCity(town);
        if (code) setPostal(code);
      });
    } catch { acDone.current = false; }
  }

  // Every query word must appear somewhere in the unit's text, so multi-word
  // searches like "kitchenaid dishwasher" match (brand and type sit far apart
  // in the string; a plain substring match needs the whole phrase contiguous).
  // The shared stock search — stove finds ranges, 24\" is a size (lib/stock-match.js).
  const matches = searchStockUnits(inventory, q).units;

  const custQuery = (email || name).trim().toLowerCase();
  const custMatches = custOpen && custQuery.length >= 2
    ? customers.filter((c) => c.search.includes(custQuery) && c.email.toLowerCase() !== email.trim().toLowerCase()).slice(0, 6)
    : [];
  // Fill the whole contact from the client database — phone and the last known
  // delivery address too (the address fields show once Delivery is selected).
  function pickCustomer(c) {
    setName(c.name || '');
    setEmail(c.email || '');
    if (c.phone) setPhone(c.phone);
    if (c.address) setAddress(c.address);
    if (c.city) setCity(c.city);
    if (c.postal) setPostal(c.postal);
    setCustOpen(false);
  }
  function pickInventory(u) {
    // Keep the SKU on the line so the server can delist the unit when paid.
    // A unit still in cleaning or repair has no list price yet — the rep types what it sold for.
    const filled = { description: u.description, amount: priceToType(u.price, taxMode === 'inclusive'), sku: u.id, kind: 'unit', warrantyMonths: u.warrantyMonths || 12 };
    setItems((xs) => {
      const empty = xs.findIndex((it) => !it.description && !it.amount && !it.q);
      return empty >= 0 ? xs.map((it, j) => (j === empty ? filled : it)) : [...xs, filled];
    });
    setQ('');
  }

  // Signed amounts, exactly as the lines are stored (a credit line is negative).
  const free = useFreeDelivery({ lines: toPayload(items), taxInclusive: taxMode === 'inclusive', deliveryMethod, address, city, postal, date: invoiceDate });
  const signed = free.lines.map((it) => Number(it.amount) || 0);
  const preview = previewTotals(signed, taxMode, free.lines.map((it) => it.kind), invoiceDate);
  const { subtotal, hst, total } = preview;
  // What a credit card fee is charged on: the sale without the fee, before tax.
  const feeless = free.lines.filter((it) => !isCardFeeLine(it.kind, it.description));
  const goodsTotals = previewTotals(feeless.map((it) => Number(it.amount) || 0), taxMode, feeless.map((it) => it.kind), invoiceDate);
  const cardFeeBase = goodsTotals.subtotal;

  // Switching only changes how the boxes are READ. The typed figures are left
  // exactly as they are: pick tax-in on 750 + 100 - 50 and the sale is $800 out
  // the door, not $904. Rewriting the boxes on the switch (which this used to
  // do, to hold the total steady) meant choosing "prices include HST" grossed
  // the numbers UP and the customer was quoted the before-tax total plus 13% —
  // the opposite of what the option says.
  const changeTaxMode = setTaxMode;
  const fmt = (n) => '$' + n.toFixed(2);

  // The three things the server refuses a POST for, checked here first so the rep
  // is told which one and can fix it, instead of getting a bare rejection back.
  //
  // The email rule is the one that actually catches people: the browser's own
  // type="email" is happy with "jane@gmail" — no dot, no TLD — and the server is
  // not, so a plain typo came back as a refusal with nothing pointing at it.
  function whatsWrong() {
    if (!quickSale && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim().toLowerCase())) {
      return `“${email.trim() || 'blank'}” isn’t a complete email address — it needs a domain with a dot, like jane@gmail.com.`;
    }
    if (quickSale && !paidNow) return 'Pick how they paid (or “Not paid yet”).';
    const priced = toPayload(items).filter((it) => String(it.description || '').trim() && Number(it.amount) > 0);
    if (!priced.length) {
      const named = items.find((it) => String(it.description || '').trim() && !(Number(it.amount) > 0));
      return named
        ? `“${String(named.description).trim()}” has no price on it. Every invoice needs at least one line with a description AND an amount.`
        : 'Add at least one line item with a description and a positive amount.';
    }
    const stockWrong = stockLineProblem(items);
    if (stockWrong) return stockWrong;
    if (deliveryMethod === 'delivery') {
      const missing = [!address.trim() && 'street address', !city.trim() && 'city', !postal.trim() && 'postal code'].filter(Boolean);
      if (missing.length) return `Delivery needs a ${missing.join(', a ')}. Type it in if the address lookup didn’t fill it.`;
      const noLine = deliveryLineProblem(free.lines, deliveryMethod, { free: free.applied });
      if (noLine) return noLine;
    }
    // Asked for here and not on the server: the server accepts a blank source so
    // that Sarah's phone orders, quote conversions and the storefront can keep
    // raising invoices without one. This is the screen where a person is sitting
    // in front of the answer, so this is where it's insisted on.
    if (myLead && !whose) return 'Say whose lead this is — yours or the company’s. It decides your commission.';
    const lead = whatsWrongWithLead(leadSource, leadBy);
    if (lead) return lead;
    return '';
  }

  async function askAdmin() {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/invoice-approvals', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        // A walk-in quick sale has no name or email of its own.
        body: JSON.stringify({ name: quickSale ? (name || 'Walk-in sale') : name, email: quickSale ? QUICK_SALE_EMAIL : email, items: toPayload(items), addHst, taxInclusive: taxMode === 'inclusive',
          daysUntilDue, memo, deliveryMethod, address, city, postal, phone, sendEmail: quickSale ? false : sendEmail, invoiceDate, leadSource, leadBy, repNote, couponCode })
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error || 'Could not send the request.'); return; }
      setErr(''); setBelowFloor(false); setBelowFloorRep(false); setAsked({ customer: name || email });
      setName(''); setEmail(''); setItems([blankItem()]); setMemo(''); setInvoiceDate(todayToronto());
      setDeliveryMethod('pickup'); setAddress(''); setCity(''); setPostal(''); setPhone('');
      setLeadSource(''); setLeadBy(''); setWhose(''); setRepNote(''); removePromo();
    } catch { setErr('Network error — please try again.'); }
    finally { setBusy(false); }
  }

  async function submit(e) {
    e.preventDefault();
    const wrong = whatsWrong();
    if (wrong) { setErr(wrong); setDone(null); return; }
    setBusy(true); setErr(''); setDone(null);
    try {
      const res = await fetch('/api/admin/invoices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: quickSale ? name : name, email: quickSale ? '' : email, items: toPayload(items), addHst, taxInclusive: taxMode === 'inclusive', belowFloorOk: belowFloorOk,
          daysUntilDue, memo, deliveryMethod, address, city, postal, billingAddress, billingCity, billingPostal, phone, sendEmail, invoiceDate,
          leadSource, leadBy, couponCode, quickSale, paidNow: quickSale ? paidNow : '', hideHstNumber: hideHst && taxMode === 'inclusive' })
      });
      const d = await res.json();
      if (!res.ok) {
        setErr(d.error || 'Could not create the invoice.');
        // Only an admin is offered the override, and only for the save that was
        // just refused — it is a decision on this sale, never a setting.
        setBelowFloor(!!d.belowFloor && !hideCost);
        setBelowFloorRep(!!d.belowFloor && hideCost);
        return;
      }
      setBelowFloor(false); setBelowFloorRep(false);
      setDone(d.invoice);
      if (d.paymentNote) setErr(d.paymentNote);
      setName(''); setEmail(''); setItems([blankItem()]); setMemo(''); setInvoiceDate(todayToronto());
      setDeliveryMethod('pickup'); setAddress(''); setCity(''); setPostal(''); setPhone('');
      // Cleared like every other field: the next customer is a different lead,
      // and a source left over from the last sale is a wrong answer nobody typed.
      setLeadSource(''); setLeadBy(''); setWhose(''); setPaidNow(''); removePromo();
    } catch {
      setErr('Network error — please try again.');
    } finally {
      setBusy(false);
    }
  }

  if (asked) {
    return (
      <div className="notice-box" style={{ lineHeight: 1.6 }}>
        ✓ Sent to the admin for approval — <b>{asked.customer}</b>. The invoice is raised and emailed to the customer the
        moment it is approved, under your name. You will get an email either way, and the answer shows on your dashboard.
        <div style={{ marginTop: 8 }}>
          <button type="button" className="btn" onClick={() => setAsked(null)}>Start another invoice</button>{' '}
          <a href="/admin/dashboard#approvals" className="btn">See my requests</a>
        </div>
      </div>
    );
  }

  if (done) {
    return (
      <div className="notice-box" style={{ lineHeight: 1.6 }}>
        ✓ Invoice <b>{done.number}</b> for <b>{fmt(done.total)}</b>{' '}
        {done.emailed ? <>emailed to <b>{done.email}</b> with e-transfer instructions.</> : /walk-in\.invalid$/.test(done.email || '') ? <>recorded as a quick sale (no customer details, not emailed).</> : <>created (<b>not emailed</b>) — for <b>{done.email}</b>.</>}
        {done.hostedUrl && <> <a href={done.hostedUrl} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>View invoice →</a></>}
        {done.orderNumber && (
          <div style={{ marginTop: 6 }}>
            Order <b>{done.orderNumber}</b> is on the board to fulfil, the sale is on today&apos;s
            revenue, and the unit is off the website. Mark the invoice paid when the money lands.
          </div>
        )}
        {done.contested?.length > 0 && (
          <div className="error-box" style={{ marginTop: 8 }}>
            Heads up — {done.contested.join(', ')} {done.contested.length === 1 ? 'was' : 'were'} already
            held by another order or invoice, so {done.contested.length === 1 ? 'it isn\u2019t' : 'they aren\u2019t'} reserved
            for this one. Check before you promise it.
          </div>
        )}
        <div style={{ marginTop: 10 }}>
          <a className="btn accent" href={`/admin/sign/${encodeURIComponent(done.number)}`}>Get customer signature</a>{' '}
          <button className="btn" onClick={() => setDone(null)}>Create another</button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit}>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, marginBottom: 10 }}
        title="For a walk-in who does not want an invoice. No name or email needed, nothing is sent, and no customer record is made. The sale still counts in revenue, stock and HST.">
        <input type="checkbox" style={{ width: 'auto' }} checked={quickSale} onChange={(e) => setQuickSale(e.target.checked)} />
        <b>Quick sale</b> — no customer details, nothing emailed
      </label>
      {quickSale && (
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
            Paid by
            <select value={paidNow} onChange={(e) => setPaidNow(e.target.value)}>
              <option value="" disabled>Choose…</option>
              <option value="cash">Cash</option><option value="etransfer">E-transfer</option>
              <option value="card">Card</option><option value="unpaid">Not paid yet</option>
            </select>
          </label>
          <label style={{ fontSize: 14 }}>Label (optional){' '}
            <input style={{ width: 200 }} value={name} onChange={(e) => setName(e.target.value)} placeholder="Walk-in sale" />
          </label>
        </div>
      )}
      {taxMode === 'inclusive' && (
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, marginBottom: 10 }}
          title="The HST is still on the invoice and still reported by us. Only our HST registration number is left off the customer's copy.">
          <input type="checkbox" style={{ width: 'auto' }} checked={hideHst} onChange={(e) => setHideHst(e.target.checked)} />
          Leave our HST number off the customer&apos;s copy
        </label>
      )}
      {!quickSale && <><div className="form-2col">
        <div className="field">
          <label>Customer name</label>
          <input value={name} onChange={(e) => { setName(e.target.value); setCustOpen(true); }} placeholder="Jane Smith" />
        </div>
        <div className="field">
          <label>Customer email *</label>
          <input type="email" required={!quickSale} value={email} onChange={(e) => { setEmail(e.target.value); setCustOpen(true); }} placeholder="jane@example.com" autoComplete="off" />
        </div>
      </div></>}
      {custMatches.length > 0 && (
        <div style={{ border: '1px solid var(--line)', borderRadius: 8, margin: '-6px 0 12px', maxHeight: 200, overflowY: 'auto' }}>
          <div style={{ fontSize: 12, color: 'var(--muted)', padding: '6px 11px', borderBottom: '1px solid var(--line-soft)' }}>Existing customers</div>
          {custMatches.map((c) => (
            <button type="button" key={c.email} onClick={() => pickCustomer(c)}
              style={{ display: 'flex', justifyContent: 'space-between', gap: 12, width: '100%', textAlign: 'left', padding: '8px 11px', background: 'none', border: 'none', borderBottom: '1px solid var(--line-soft)', cursor: 'pointer', fontSize: 13.5, color: 'var(--ink)' }}>
              <span>{c.name || '(no name)'}<span style={{ color: 'var(--muted)' }}> · {c.email}</span>
                {c.address ? <span style={{ display: 'block', fontSize: 12, color: 'var(--muted)' }}>{[c.address, c.city].filter(Boolean).join(', ')}</span> : null}</span>
              <span style={{ whiteSpace: 'nowrap', color: 'var(--muted)' }}>{c.phone || ''}</span>
            </button>
          ))}
        </div>
      )}

      {inventory.length > 0 && (
        <div className="field">
          <label>Add from stock</label>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search everything we hold — model, name, SKU, serial…" />
          {matches.length > 0 && (
            <div style={{ border: '1px solid var(--line)', borderRadius: 8, marginTop: 4, maxHeight: 230, overflowY: 'auto' }}>
              {matches.map((u) => (
                <button type="button" key={u.id} onClick={() => pickInventory(u)}
                  style={{ display: 'flex', justifyContent: 'space-between', gap: 12, width: '100%', textAlign: 'left', padding: '8px 11px', background: 'none', border: 'none', borderBottom: '1px solid var(--line-soft)', cursor: 'pointer', fontSize: 13.5, color: 'var(--ink)' }}>
                  <span>{u.description}{u.status && <span style={{ display: 'block', fontSize: 12, color: 'var(--muted)' }}>{u.status}</span>}</span>
                  <span style={{ whiteSpace: 'nowrap', color: 'var(--muted)', fontWeight: 600 }}>{u.price > 0 ? `$${u.price.toFixed(2)}` : 'no list price'}</span>
                </button>
              ))}
            </div>
          )}
          <div className="hint">Everything on the tracker that isn&apos;t sold — including units still in cleaning or repair. Picking one fills a line with its name, SKU and price (if it has one); you can change the amount.</div>
        </div>
      )}

      <InvoiceLines cardFeeBase={cardFeeBase} items={items} setItems={setItems} services={INVOICE_SERVICES} showCost={!hideCost || repCost} stock={inventory}
        taxInclusive={taxMode === 'inclusive'} />

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '6px 0' }}>
        <label style={{ fontSize: 14 }}>Promo code{' '}
          <input style={{ width: 160, textTransform: 'uppercase' }} value={codeBox} onChange={(e) => setCodeBox(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); setPromoCode(codeBox.trim().toUpperCase()); } }} />
        </label>
        <button type="button" className="btn" disabled={!codeBox.trim()} onClick={() => setPromoCode(codeBox.trim().toUpperCase())}>Apply</button>
        {promoCode && <button type="button" className="btn" onClick={removePromo}>Remove</button>}
        {promoNote && <span className="hint" style={{ margin: 0 }}>{promoNote}</span>}
      </div>

      <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap', margin: '6px 0 12px' }}>
        <TaxMode mode={taxMode} onChange={changeTaxMode} onDate={invoiceDate} />
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}
          title="Backdate for a sale you rang up late. Revenue counts on THIS date — the day the sale was made — not the day the money clears.">
          Invoice date
          <input style={{ width: 150 }} type="date" max={todayToronto()} value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
          Due in
          <input style={{ width: 70 }} type="number" min="1" max="90" value={daysUntilDue} onChange={(e) => setDaysUntilDue(e.target.value)} /> days
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} /> Email this invoice to the customer
        </label>
      </div>

      <div className="field">
        <label>Fulfilment</label>
        <div style={{ display: 'flex', gap: 18, margin: '2px 0 6px' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, fontWeight: 400 }}>
            <input type="radio" name="dm" style={{ width: 'auto' }} checked={deliveryMethod === 'pickup'} onChange={() => { setDeliveryMethod('pickup'); setItems(withoutAutoDeliveryLine); }} /> Pickup
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, fontWeight: 400 }}>
            <input type="radio" name="dm" style={{ width: 'auto' }} checked={deliveryMethod === 'delivery'} onChange={() => { setDeliveryMethod('delivery'); setItems(withDeliveryLine); }} /> Delivery
          </label>
        </div>
        <div className="hint" style={{ marginTop: 0 }}>A matching <b>{deliveryMethod}</b> order goes onto the Operations board as soon as you create this invoice — so you can schedule it on a deposit — and its units come off the website straight away.</div>
        {deliveryMethod === 'delivery' && (
          <div style={{ marginTop: 8 }}>
            <input onFocus={attachAutocomplete} autoComplete="off" style={{ marginBottom: 8 }} value={address} onChange={(e) => setAddress(e.target.value)} placeholder={hasMaps ? 'Start typing the street address…' : 'Street address'} />
            <div style={{ display: 'flex', gap: 8 }}>
              <input value={city} onChange={(e) => setCity(e.target.value)} placeholder="City" />
              <input style={{ width: 150 }} value={postal} onChange={(e) => setPostal(e.target.value)} placeholder="Postal code" />
            </div>
            {hasMaps && <div className="hint" style={{ marginTop: 4 }}>Pick the address from the dropdown and the city + postal fill in automatically.</div>}
          </div>
        )}
        {free.note && <div className="hint" style={{ color: 'var(--ok)', marginTop: 6, fontWeight: 600 }}>✓ {free.note}</div>}
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Billing address (the address on the customer&rsquo;s card)</div>
          {deliveryMethod === 'delivery' && address.trim() && (
            <button type="button" className="btn" style={{ fontSize: 12, marginBottom: 6 }} onClick={() => { setBillingAddress(address); setBillingCity(city); setBillingPostal(postal); }}>Same as shipping address</button>
          )}
          <input style={{ marginBottom: 8 }} value={billingAddress} onChange={(e) => setBillingAddress(e.target.value)} placeholder="Billing street address" />
          <div style={{ display: 'flex', gap: 8 }}>
            <input value={billingCity} onChange={(e) => setBillingCity(e.target.value)} placeholder="City" />
            <input style={{ width: 150 }} value={billingPostal} onChange={(e) => setBillingPostal(e.target.value)} placeholder="Postal code" />
          </div>
          <div className="hint" style={{ marginTop: 4 }}>Enter it exactly as the card issuer has it, so the card payment&rsquo;s address check passes. Shipping can be somewhere else.</div>
        </div>
        <input style={{ marginTop: 8 }} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Customer phone (optional)" />
      </div>

      {myLead && (
        <div className="field">
          <label>Whose lead is this? *</label>
          <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
            {[['mine', `My lead (${myLead}) — pays me per sale`], ['company', 'Company lead']].map(([v, label]) => (
              <label key={v} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 14, fontWeight: 400 }}>
                <input type="radio" name="whose-lead" style={{ width: 'auto' }} checked={whose === v} onChange={() => pickWhose(v)} /> {label}
              </label>
            ))}
          </div>
        </div>
      )}
      <LeadSource source={leadSource} setSource={setLeadSource} by={leadBy} setBy={setLeadBy} senders={myLead ? [myLead, ...senders] : senders} />

      <div className="field">
        <label>Memo / notes (optional)</label>
        <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="Shown on the invoice" />
      </div>

      {/* Sits WITH the button, not at the top of the form. This is a long form:
          with the message up by the customer name, a rep who scrolled down to
          click Create saw the page not move and reported that invoicing was
          dead. The error has to appear where the eyes already are. */}
      {err && <div className="error-box" style={{ marginTop: 12 }}>{err}</div>}
      {belowFloor && (
        <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 8, fontSize: 13.5 }}>
          <input type="checkbox" checked={belowFloorOk} onChange={(e) => setBelowFloorOk(e.target.checked)} />
          <span>
            Sell it under the floor anyway. <span className="hint" style={{ margin: 0 }}>
              We still owe the vendor their cost in full, so the shortfall comes out of our own money. Admin only, and only this sale.
            </span>
          </span>
        </label>
      )}

      {belowFloorRep && (
        <div style={{ marginTop: 8 }}>
          <input value={repNote} onChange={(e) => setRepNote(e.target.value)} placeholder="Why this price? (optional, shown to the admin)" style={{ width: '100%', marginBottom: 6 }} />
          <button type="button" className="btn" disabled={busy} onClick={askAdmin}>Ask the owner to approve this price</button>
          <span className="hint" style={{ marginLeft: 8 }}>They get an email and a card on their dashboard; approving sends the invoice for you.</span>
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 8 }}>
        <div style={{ fontSize: 14, color: 'var(--muted)' }}>
          Subtotal {fmt(subtotal)}{addHst ? ` · HST ${fmt(hst)}` : ''} · <b style={{ color: 'var(--charcoal)' }}>Total {fmt(total)}</b>
          {/* In tax-in mode the rep typed the total, so show it back to them —
              the subtotal beside it is the part they never keyed. */}
          {taxMode === 'inclusive' && <span> — the {fmt(preview.quoted)} you typed</span>}
        </div>
        <button className="btn accent" disabled={busy}>{busy ? 'Creating…' : (quickSale ? 'Record quick sale' : sendEmail ? 'Create & send invoice' : 'Create invoice')}</button>
      </div>
    </form>
  );
}
