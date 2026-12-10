'use client';
import { useState } from 'react';
import LeadSource, { whatsWrongWithLead } from './LeadSource';
import { searchStockUnits } from '../lib/stock-match';
import { quoteQty, QUOTE_MAX_QTY } from '../lib/constants';
import ProfitPanel from './ProfitPanel';
import AskOwner from './AskOwner';

const blankItem = () => ({ description: '', retail: '', amount: '', sku: '', qty: '1', cost: '' });
// A Vesta SKU is a model we order in; any other SKU is one machine on the floor.
const oneOnly = (sku) => !!sku && !/^VS-\d+$/i.test(sku);

// Tie one quote line to the unit it sells. Same search as the invoice form
// (lib/stock-match.js): stove finds ranges, 24" is a size, a word nothing in
// stock has is set aside and said rather than emptying the list.
function LineStock({ inventory, exclude, initial, onPick }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const r = searchStockUnits(inventory, q || initial, { exclude, limit: 6 });
  if (!open) {
    return (
      <div className="hint" style={{ margin: '-4px 0 8px' }}>
        Not tied to a unit ·{' '}
        <button type="button" onClick={() => setOpen(true)}
          style={{ background: 'none', border: 0, padding: 0, color: 'var(--link, #0a58ca)', cursor: 'pointer', fontSize: 'inherit' }}>
          find it in stock{r.units.length ? ` (${r.units.length} match${r.units.length === 1 ? '' : 'es'})` : ''}
        </button>
      </div>
    );
  }
  return (
    <div style={{ margin: '-2px 0 10px' }}>
      <input value={q} onChange={(e) => setQ(e.target.value)} autoFocus
        placeholder="Find the appliance in stock — model, brand, SKU or serial…" />
      {r.ignored.length > 0 && r.units.length > 0 && (
        <div className="hint" style={{ margin: '4px 0' }}>Nothing in stock says “{r.ignored.join('”, “')}” — showing matches for the rest.</div>
      )}
      {r.units.map((u) => (
        <button type="button" key={u.id} onClick={() => { onPick(u); setOpen(false); }}
          style={{ display: 'flex', justifyContent: 'space-between', gap: 12, width: '100%', textAlign: 'left', padding: '7px 10px', background: 'var(--card, #fff)', border: '1px solid var(--line)', borderTop: 0, cursor: 'pointer', fontSize: 13.5, color: 'var(--ink)' }}>
          <span>{u.description}<span style={{ display: 'block', fontSize: 12, color: 'var(--muted)' }}>{u.status}</span></span>
          <span style={{ whiteSpace: 'nowrap', color: 'var(--muted)', fontWeight: 600 }}>{u.price > 0 ? fmt(u.price) : 'no list price'}</span>
        </button>
      ))}
      {!r.units.length && <div className="hint" style={{ margin: '4px 0' }}>Nothing matches. It may not be booked in yet — ask the warehouse.</div>}
      <button type="button" className="btn" style={{ fontSize: 12.5, marginTop: 6 }} onClick={() => setOpen(false)}>Quote it without a unit</button>
    </div>
  );
}
const fmt = (n) => '$' + (Number(n) || 0).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// editQuote = { quoteId, number, bundlePct, cashDeal, freeDelivery, addHst, daysValid, memo, leadSource, leadBy }
// switches the builder into edit-in-place mode: same Q- number, PATCH instead of create.
// `profit` = { services, threshold } turns on the live profit panel; the page passes it ONLY to a
// login that may see cost (sales or admin), and the cost route refuses anyone else.
export default function QuoteBuilder({ inventory = [], customers = [], initial = null, editQuote = null, senders = [], profit = null }) {
  const [name, setName] = useState(initial?.name || '');
  const [email, setEmail] = useState(initial?.email || '');
  const [items, setItems] = useState(
    initial?.items?.length
      ? initial.items.map((it) => ({ description: it.description || '', retail: it.retail || '', amount: it.amount || '', sku: it.sku || '', qty: String(it.qty || 1), cost: it.cost || '' }))
      : [blankItem()]
  );
  const sourceQuoteId = editQuote ? null : (initial?.sourceQuoteId || null);
  const [q, setQ] = useState('');
  const [custOpen, setCustOpen] = useState(false);
  const [bundlePct, setBundlePct] = useState(editQuote?.bundlePct ?? 10);
  const [cashDeal, setCashDeal] = useState(editQuote?.cashDeal ?? '');
  const [freeDelivery, setFreeDelivery] = useState(!!editQuote?.freeDelivery);
  const [addHst, setAddHst] = useState(editQuote ? editQuote.addHst !== false : true);
  const [daysValid, setDaysValid] = useState(editQuote?.daysValid ?? 14);
  const [memo, setMemo] = useState(editQuote?.memo || '');
  // Where the lead came from, asked HERE rather than at conversion. This is when
  // the lead actually arrived — by the time somebody converts the quote, the rep
  // who took the call is a fortnight away from the question. It rides onto the
  // invoice, and so onto the order the report reads.
  const [leadSource, setLeadSource] = useState(editQuote?.leadSource || initial?.leadSource || '');
  const [leadBy, setLeadBy] = useState(editQuote?.leadBy || initial?.leadBy || '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(null);

  const setItem = (i, k, v) => setItems((xs) => xs.map((it, j) => (j === i ? { ...it, [k]: v } : it)));
  const addRow = () => setItems((xs) => [...xs, blankItem()]);
  // A CHARGED service is a real line on the quote (the customer pays it); an INCLUDED one is not a line at all.
  const setServiceLine = (serviceId, line) => setItems((xs) => {
    const rest = xs.filter((it) => it.serviceId !== serviceId);
    if (!line) return rest.length ? rest : [blankItem()];
    const empty = rest.findIndex((it) => !it.description && !it.amount && !it.sku);
    const row = { description: line.description, retail: '', amount: line.amount, sku: '', qty: '1', cost: '', serviceId };
    return empty >= 0 ? rest.map((it, j) => (j === empty ? row : it)) : [...rest, row];
  });
  // Asking for more than one of a unit in stock unties it: it becomes a bulk line
  // for that model, and the machines are picked once it's invoiced.
  const setQty = (i, v) => setItems((xs) => xs.map((it, j) => {
    if (j !== i) return it;
    if (quoteQty(v) < 2 || !oneOnly(it.sku)) return { ...it, qty: v };
    return { ...it, qty: v, sku: '', description: it.description.replace(` (${it.sku})`, '') };
  }));
  const removeRow = (i) => setItems((xs) => (xs.length > 1 ? xs.filter((_, j) => j !== i) : xs));

  // Tokenize: every word in the query must appear somewhere in the unit's
  // searchable text, so "kitchenaid dishwasher" matches even though brand and
  // type sit far apart in the string. (A plain substring match needs the whole
  // phrase contiguous and silently finds nothing.)
  // The shared stock search — stove finds ranges, 24\" is a size (lib/stock-match.js).
  const matches = searchStockUnits(inventory, q).units;

  const custQuery = (email || name).trim().toLowerCase();
  const custMatches = custOpen && custQuery.length >= 2
    ? customers.filter((c) => c.search.includes(custQuery) && c.email.toLowerCase() !== email.trim().toLowerCase()).slice(0, 6)
    : [];
  function pickCustomer(c) {
    setName(c.name || '');
    setEmail(c.email || '');
    setCustOpen(false);
  }
  function pickInventory(u) {
    const filled = { description: u.description, retail: u.retail ? String(u.retail) : '', amount: String(u.price), sku: u.id, qty: '1', cost: '' };
    setItems((xs) => {
      const empty = xs.findIndex((it) => !it.description && !it.amount);
      return empty >= 0 ? xs.map((it, j) => (j === empty ? filled : it)) : [...xs, filled];
    });
    setQ('');
  }

  // Live preview — mirrors the authoritative math on the server (lib/quotes).
  const retailSubtotal = items.reduce((a, it) => a + (Number(it.retail) || 0) * quoteQty(it.qty), 0);
  const subtotal = items.reduce((a, it) => a + (Number(it.amount) || 0) * quoteQty(it.qty), 0);
  const pct = Math.min(Math.max(Number(bundlePct) || 0, 0), 90);
  const bundlePrice = subtotal * (1 - pct / 100);
  const hst = addHst ? bundlePrice * 0.13 : 0;
  const bundleTotal = bundlePrice + hst;
  const cash = Number(cashDeal) > 0 ? Number(cashDeal) : null;
  const total = cash != null ? cash : bundleTotal;

  async function submit(e) {
    e.preventDefault();
    // Same rule as the new-invoice form on a NEW quote. On an edit it only
    // refuses to clear one that was recorded — a quote raised before this
    // existed has no answer, and making somebody guess produces a guess that
    // then counts.
    const hadSource = !!(editQuote?.leadSource);
    if (editQuote && hadSource && !leadSource) {
      setErr('This quote already says where it came from — pick a source rather than clearing it.');
      return;
    }
    const leadWrong = (editQuote && !hadSource && !leadSource) ? '' : whatsWrongWithLead(leadSource, leadBy);
    if (leadWrong) { setErr(leadWrong); return; }
    // A line with no unit is allowed — a quote is often for something that
    // hasn't arrived — but it is never the DEFAULT. Say which lines they are,
    // because at conversion they become invoice lines that mark nothing sold.
    const untied = items.filter((it) => !it.sku && !it.serviceId && quoteQty(it.qty) < 2 && it.description.trim() && Number(it.amount) > 0);
    if (untied.length && !window.confirm(
      `${untied.length} line${untied.length === 1 ? " isn't" : "s aren't"} tied to a unit in stock:\n\n`
      + untied.map((it) => `  • ${it.description.trim()}`).join('\n')
      + '\n\nWhen this quote becomes an invoice, nothing will be marked sold for them and they will sit on Stock gaps.'
      + '\n\nSend it anyway?')) return;
    setBusy(true); setErr(''); setDone(null);
    try {
      const res = await fetch('/api/admin/quotes', {
        method: editQuote ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editQuote
          ? { action: 'update', quoteId: editQuote.quoteId, name, email, items, bundlePct: pct, cashDeal, freeDelivery, addHst, daysValid, memo, leadSource, leadBy }
          : { name, email, items, bundlePct: pct, cashDeal, freeDelivery, addHst, daysValid, memo, sourceQuoteId, leadSource, leadBy })
      });
      const d = await res.json();
      if (!res.ok) { setErr(d.error || (editQuote ? 'Could not update the quote.' : 'Could not create the quote.')); return; }
      setDone(d.quote);
      if (!editQuote) { setName(''); setEmail(''); setItems([blankItem()]); setMemo(''); setCashDeal(''); setFreeDelivery(false); setLeadSource(''); setLeadBy(''); }
    } catch {
      setErr('Network error — please try again.');
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="notice-box" style={{ lineHeight: 1.6 }}>
        ✓ Quote <b>{done.number}</b> for <b>{fmt(done.total)}</b> {editQuote ? 'updated and re-emailed to' : 'created and emailed to'} <b>{done.email}</b>.
        {done.hostedUrl && <> <a href={done.hostedUrl} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>Open quote / copy link →</a></>}
        <div className="hint" style={{ marginTop: 4 }}>Nothing is reserved — the units stay live until you convert this quote to an invoice.</div>
        <div style={{ marginTop: 10 }}>
          {editQuote
            ? <a className="btn" href="/admin/quotes">← Back to quotes</a>
            : <button className="btn" onClick={() => setDone(null)}>Build another</button>}
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit}>
      {err && <div className="error-box">{err}</div>}
      <AskOwner error={err} what={`Quote for ${name || email}: ${items.map((i) => `${quoteQty(i.qty)} x ${i.description} $${i.amount} each`).join('; ')} (bundle ${bundlePct || 0}%${cashDeal ? `, cash deal $${cashDeal}` : ''})`} />
      {sourceQuoteId && (
        <div className="notice-box" style={{ marginBottom: 12 }}>
          Pricing a customer request — set your bundle discount and send. The original request is filed away once you send this quote.
        </div>
      )}
      <div className="form-2col">
        <div className="field">
          <label>Customer name</label>
          <input value={name} onChange={(e) => { setName(e.target.value); setCustOpen(true); }} placeholder="Jane Smith" />
        </div>
        <div className="field">
          <label>Customer email *</label>
          <input type="email" required value={email} onChange={(e) => { setEmail(e.target.value); setCustOpen(true); }} placeholder="jane@example.com" autoComplete="off" />
        </div>
      </div>
      {custMatches.length > 0 && (
        <div style={{ border: '1px solid var(--line)', borderRadius: 8, margin: '-6px 0 12px', maxHeight: 200, overflowY: 'auto' }}>
          <div style={{ fontSize: 12, color: 'var(--muted)', padding: '6px 11px', borderBottom: '1px solid var(--line-soft)' }}>Existing customers</div>
          {custMatches.map((c) => (
            <button type="button" key={c.email} onClick={() => pickCustomer(c)}
              style={{ display: 'flex', justifyContent: 'space-between', gap: 12, width: '100%', textAlign: 'left', padding: '8px 11px', background: 'none', border: 'none', borderBottom: '1px solid var(--line-soft)', cursor: 'pointer', fontSize: 13.5, color: 'var(--ink)' }}>
              <span>{c.name || '(no name)'}<span style={{ color: 'var(--muted)' }}> · {c.email}</span></span>
              <span style={{ whiteSpace: 'nowrap', color: 'var(--muted)' }}>{c.phone || ''}</span>
            </button>
          ))}
        </div>
      )}

      {inventory.length > 0 && (
        <div className="field">
          <label>Add from inventory</label>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your stock by model, name, or SKU…" />
          {matches.length > 0 && (
            <div style={{ border: '1px solid var(--line)', borderRadius: 8, marginTop: 4, maxHeight: 230, overflowY: 'auto' }}>
              {matches.map((u) => (
                <button type="button" key={u.id} onClick={() => pickInventory(u)}
                  style={{ display: 'flex', justifyContent: 'space-between', gap: 12, width: '100%', textAlign: 'left', padding: '8px 11px', background: 'none', border: 'none', borderBottom: '1px solid var(--line-soft)', cursor: 'pointer', fontSize: 13.5, color: 'var(--ink)' }}>
                  <span>{u.description}</span>
                  <span style={{ whiteSpace: 'nowrap', color: 'var(--muted)', fontWeight: 600 }}>{fmt(u.price)}</span>
                </button>
              ))}
            </div>
          )}
          <div className="hint">Everything on the tracker that isn&apos;t sold — including units still in cleaning or repair. Adds a line with the unit&apos;s name, SKU, retail and our price. A line you type by hand can be tied to its unit underneath.</div>
        </div>
      )}

      <label style={{ fontSize: 13, fontWeight: 500, display: 'block', margin: '4px 0 6px' }}>Line items</label>
      <div style={{ display: 'flex', gap: 8, fontSize: 11.5, color: 'var(--muted)', padding: '0 2px 4px' }}>
        <span style={{ flex: 1 }}>Item</span>
        <span style={{ width: 70 }}>Qty</span>
        {profit && <span style={{ width: 95 }}>Our cost (each)</span>}
        <span style={{ width: 95 }}>Retail (each)</span>
        <span style={{ width: 110 }}>Our price (each)</span>
        <span style={{ width: 34 }} />
      </div>
      {items.map((it, i) => (
        <div key={i}>
          <div className="inv-line">
            <input className="inv-desc" value={it.description} onChange={(e) => setItem(i, 'description', e.target.value)} autoComplete="off" autoCorrect="off" spellCheck={false} placeholder="e.g. 24&quot; Whirlpool WRT112CZJZ fridge" />
            <input className="inv-qty" type="number" inputMode="numeric" min="1" max={QUOTE_MAX_QTY} step="1" value={it.qty} onChange={(e) => setQty(i, e.target.value)}
              onBlur={() => setItem(i, 'qty', String(quoteQty(it.qty)))} aria-label="Quantity" placeholder="qty" />
            {profit && (
              <input className="inv-cost" type="number" inputMode="decimal" min="0" step="0.01" value={it.cost || ''} disabled={!!it.serviceId}
                onChange={(e) => setItem(i, 'cost', e.target.value)} aria-label="Our cost each" title="Only your team sees this"
                placeholder={it.sku ? 'from stock' : 'our cost'} style={{ background: 'var(--tint)' }} />
            )}
            <input className="inv-cost" type="number" inputMode="decimal" min="0" step="0.01" value={it.retail} onChange={(e) => setItem(i, 'retail', e.target.value)} placeholder="retail" />
            <input className="inv-amt" type="number" inputMode="decimal" min="0" step="0.01" value={it.amount} onChange={(e) => setItem(i, 'amount', e.target.value)} placeholder="price" />
            <button type="button" className="btn inv-del" onClick={() => removeRow(i)} aria-label="Remove line">×</button>
          </div>
          {/* The SKU is what carries through to the invoice at conversion and
              marks the unit sold. A typed quote line becomes a typed invoice
              line, which is the gap this closes. */}
          {quoteQty(it.qty) > 1 ? (
            <div className="hint" style={{ margin: '-4px 0 8px' }}>
              {quoteQty(it.qty)} × {fmt(it.amount)} = <b>{fmt(quoteQty(it.qty) * (Number(it.amount) || 0))}</b>
              {!it.sku && !it.serviceId ? ' · bulk line: the units get picked after it’s invoiced' : ''}
            </div>
          ) : it.sku ? (
            <div className="hint" style={{ margin: '-4px 0 8px' }}>
              From stock: <b style={{ fontFamily: 'monospace' }}>{it.sku}</b> ·{' '}
              <button type="button" onClick={() => setItem(i, 'sku', '')}
                style={{ background: 'none', border: 0, padding: 0, color: 'var(--link, #0a58ca)', cursor: 'pointer', fontSize: 'inherit' }}>
                untie it
              </button>
            </div>
          ) : (it.description.trim() || Number(it.amount) > 0) && (
            <LineStock inventory={inventory} exclude={new Set(items.map((x) => x.sku).filter((s) => s && !/^VS-\d+$/.test(s)))}
              initial={it.description}
              onPick={(u) => setItems((xs) => xs.map((x, j) => (j === i
                ? { ...x, sku: u.id, description: u.description, retail: u.retail ? String(u.retail) : x.retail, amount: x.amount || (u.price > 0 ? String(u.price) : '') }
                : x)))} />
          )}
        </div>
      ))}
      <button type="button" className="btn" onClick={addRow} style={{ marginBottom: 12 }}>+ Add line</button>

      <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap', margin: '6px 0 12px' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
          Bundle discount
          <input style={{ width: 70 }} type="number" min="0" max="90" value={bundlePct} onChange={(e) => setBundlePct(e.target.value)} /> %
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
          Cash deal (all-in, optional)
          <input style={{ width: 110 }} type="number" min="0" step="0.01" value={cashDeal} onChange={(e) => setCashDeal(e.target.value)} placeholder="e.g. 2650" />
        </label>
      </div>
      <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap', margin: '0 0 12px' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={addHst} onChange={(e) => setAddHst(e.target.checked)} /> Add 13% HST
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={freeDelivery} onChange={(e) => setFreeDelivery(e.target.checked)} /> Include free delivery
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
          Valid for
          <input style={{ width: 70 }} type="number" min="1" max="120" value={daysValid} onChange={(e) => setDaysValid(e.target.value)} /> days
        </label>
      </div>

      <LeadSource source={leadSource} setSource={setLeadSource} by={leadBy} setBy={setLeadBy} senders={senders} />

      <div className="field">
        <label>Note to customer (optional)</label>
        <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="Shown on the quote" />
      </div>

      <div className="panel" style={{ background: 'var(--tint)', borderColor: 'var(--line-soft)' }}>
        {profit && <ProfitPanel items={items} bundlePct={pct} cashDeal={cashDeal} addHst={addHst} freeDelivery={freeDelivery}
          services={profit.services} threshold={profit.threshold} setServiceLine={setServiceLine} />}
        <div className="summary-row"><span>Retail value</span><span style={{ textDecoration: 'line-through', color: 'var(--muted)' }}>{fmt(retailSubtotal)}</span></div>
        <div className="summary-row"><span>Our price subtotal</span><span>{fmt(subtotal)}</span></div>
        {pct > 0 && <div className="summary-row"><span>Bundle discount ({pct}%)</span><span>−{fmt(subtotal - bundlePrice)}</span></div>}
        <div className="summary-row"><span>Bundle price</span><span>{fmt(bundlePrice)}</span></div>
        {addHst && <div className="summary-row"><span>HST (13%)</span><span>{fmt(hst)}</span></div>}
        <div className="summary-row total"><span>{cash != null ? 'Bundle total' : 'Total'}</span><span>{fmt(bundleTotal)}</span></div>
        {cash != null && <div className="summary-row total" style={{ color: 'var(--ok)' }}><span>Cash deal (all-in)</span><span>{fmt(cash)}</span></div>}
        {freeDelivery && <div className="hint" style={{ color: 'var(--ok)', marginTop: 4 }}>✓ Free delivery included</div>}
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
        <button className="btn accent" disabled={busy}>
          {busy ? 'Saving…' : editQuote ? `Update & resend ${editQuote.number}` : 'Create & send quote'}
        </button>
      </div>
    </form>
  );
}
