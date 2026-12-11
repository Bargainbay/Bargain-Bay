'use client';
import { Fragment, useEffect, useState } from 'react';
import Receipts from './Receipts';
import OpsSection from './OpsSection';
import CategoryPicker from './CategoryPicker';
import { openBankSignIn } from './plaid-link';

const CATS = ['Wages', 'Rent / storage', 'Utilities', 'Insurance', 'Software', 'Truck (lease, plates, upkeep)', 'Fuel', 'Delivery (carriers we pay)',
  'Tools / supplies', 'Advertising - Google', 'Advertising - Facebook / Instagram', 'Advertising - Other', 'Card & bank fees', 'Interest charges', 'Loan repayment', 'Owner draw - Ravi', 'Owner draw - Sai', 'Other'];
const NEW_CAT = '__new';
const SPLIT = '__split';
const ADD_CAT = [NEW_CAT, '+ Add a category…'];
const pickStyle = { minHeight: 34, padding: '4px 10px', fontSize: 14, minWidth: 150 };
const catLabel = (c) => (c === 'Wages' ? 'Wages / salary' : c);

// The first thing on the Financial page: what we have right now, then the way to add to it.
// Cash SALES are never typed here (they are already in the system as cash payments); what is typed is
// cash SPENT, on a receipt, and the odd bit of cash or bank movement that has no document.
const cad = (v) => (v == null ? '—' : new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' }).format(v));
const signed = (v) => `${v < 0 ? '−' : '+'}${cad(Math.abs(v))}`;
const ago = (m) => (m == null ? 'never' : m < 2 ? 'just now' : m < 90 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`);

// Your own cash going into the bank. Not income: the sale was already counted when the cash was taken.
const ATM_DEPOSIT = 'ATM cash deposit';
const INCOME_CATS = [ATM_DEPOSIT, 'Product sale', 'Service sale', 'Deposit on an order', 'Refund or credit received', 'Loan or owner money in', 'Scrap or other sale'];

export default function Bankroll({ initial, canLink = false }) {
  const [d, setD] = useState(initial);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [other, setOther] = useState({ kind: 'cash', direction: 'in', amount: '', note: '', date: initial.date });
  const [count, setCount] = useState('');
  const [thru, setThru] = useState({ direction: 'out', amount: '', payee: '', category: 'Wages', note: '', date: initial.date });
  const [countDate, setCountDate] = useState(initial.date);
  const [typedBank, setTypedBank] = useState('');
  const [dep, setDep] = useState({ amount: '', date: initial.date });
  async function saveDeposit(e) {
    e.preventDefault();
    const r = await call({ action: 'cash_deposit', amount: dep.amount, date: dep.date }, 'dep');
    if (r) { setDep((x) => ({ ...x, amount: '' })); setMsg('Deposit recorded. The till is down. The deposit itself shows up by itself when the bank feed updates, so it is not added here.'); }
  }
  const [payTo, setPayTo] = useState({});
  const [openRow, setOpenRow] = useState(null);
  const cats = [...new Set([...CATS, ...(d.categories || []), ...(d.customCategories || [])])];
  // Every spending-category choice on this page: most used as one tap, then group, or type a few letters.
  const picker = (value, onChange, { placeholder = 'Choose…', extras = [], ariaLabel = 'Category' } = {}) => (
    <CategoryPicker categories={cats} picks={d.picks || []} value={value} onChange={(v) => v && onChange(v)} disabled={!!busy}
      placeholder={placeholder} extras={[...extras, ADD_CAT]} ariaLabel={ariaLabel} style={pickStyle} />
  );
  // Picking "+ Add a category…" asks for a name, saves it for everybody, then carries on with it as the choice.
  async function withCategory(value, then) {
    if (value !== NEW_CAT) return then(value);
    const name = window.prompt('Name the new category (for example "Packaging")');
    if (!name || !name.trim()) return null;
    const r = await call({ action: 'add_category', name }, 'cat');
    if (!r) return null;
    const added = (r.customCategories || []).find((c) => c.toLowerCase() === name.trim().replace(/\s+/g, ' ').toLowerCase()) || name.trim();
    return then(added);
  }
  const [split, setSplit] = useState(null); // { key, id, total, parts: [{ category, amount }] }
  const startSplit = (l) => setSplit({ key: l.key, id: l.activityId, total: Math.round(Math.abs(l.amount) * 100) / 100, parts: [{ category: '', amount: '' }, { category: '', amount: '' }] });
  const splitLeft = split ? Math.round((split.total - split.parts.reduce((t, p) => t + (Number(p.amount) || 0), 0)) * 100) / 100 : 0;
  async function saveSplit() {
    const r = await call({ action: 'split', activityId: split.id, parts: split.parts.map((p) => ({ category: p.category, amount: Number(p.amount) })) }, 'cat');
    if (r) { setSplit(null); setMsg('Split. Each part is now its own expense in its category.'); }
  }

  // The server refreshes the bank itself every 30 minutes; the page re-reads what it holds every 5 minutes while it is open
  // (no call to the bank, so no charge) so a tab left up keeps showing the latest.
  useEffect(() => {
    const t = setInterval(async () => {
      if (document.hidden) return;
      try { const r = await (await fetch(`/api/admin/bankroll?days=${d.days}`)).json(); if (r && !r.error) setD(r); } catch { /* try again next time */ }
    }, 5 * 60 * 1000);
    return () => clearInterval(t);
  }, [d.days]);

  async function call(body, label, url = '/api/admin/bankroll') {
    setBusy(label); setErr(''); setMsg('');
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ viewDate: d.date, date: d.date, days: d.days, ...body }) });
      const r = await res.json();
      if (res.status === 409 && r.needsConfirm) {
        return window.confirm(r.error) ? await call({ ...body, confirmDouble: true }, label, url) : null;
      }
      if (!res.ok) throw new Error(r.error || 'That failed.');
      setD(r);
      // A bank waiting for a sign-in already has its own box with the button; don't say it twice more.
      const notes = (r.notes || []).filter((n) => !(r.bankSignIn?.length && n.includes('ITEM_LOGIN_REQUIRED')));
      if (notes.length) setErr(notes.join(' · '));
      return r;
    } catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  // The bank's sign-in has expired: open its window here, then re-read the page's figures.
  function signIn(bank) {
    setBusy('signin'); setErr(''); setMsg('');
    openBankSignIn({
      itemId: bank.itemId,
      onDone: async (r) => {
        await range(d.days);
        setBusy('');
        if (r.errors && r.errors.length) setErr(r.errors.join(' · '));
        else setMsg(`Signed in to ${r.institution} again. ${r.added || 0} new line${r.added === 1 ? '' : 's'} pulled in.`);
      },
      onError: (m) => { setErr(m); setBusy(''); },
      onClose: () => setBusy('')
    });
  }
  async function range(days) {
    setBusy('day'); setErr('');
    try { const r = await (await fetch(`/api/admin/bankroll?days=${days}`)).json(); if (r.error) throw new Error(r.error); setD(r); }
    catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  // Re-categorise one bank line from the live list. Wages carry no HST.
  async function setCategory(row, category) {
    setBusy('cat'); setErr(''); setMsg('');
    try {
      const res = await fetch('/api/admin/categorize', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'categorize', ids: [row.expenseId], category, taxMode: category === 'Wages' ? 'none' : '' }) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'That failed.');
      await range(d.days);
    } catch (e) { setErr(e.message); } finally { setBusy(''); }
  }
  async function assignPay(row) {
    const person = (payTo[row.expenseId] || '').trim();
    if (!person) { setErr('Type who it was paid to.'); return; }
    const r = await call({ action: 'pay', person, amount: Math.abs(row.amount), date: row.date, how: 'bank', expenseId: row.expenseId, days: d.days }, 'assign', '/api/admin/pay');
    if (r) setMsg(`Counted as a payment to ${person}.`);
  }
  async function addOther(e) {
    e.preventDefault();
    const r = await call({ action: 'add', ...other }, 'other');
    if (r) { setOther((o) => ({ ...o, amount: '', note: '' })); setMsg('Added.'); }
  }
  async function addThru(e) {
    e.preventDefault();
    const r = await call({ action: 'add', kind: 'pending', direction: thru.direction, amount: thru.amount, date: thru.date,
      note: thru.note || (thru.payee ? `${thru.direction === 'out' ? 'To' : 'From'} ${thru.payee}` : ''), category: thru.direction === 'out' ? thru.category : '', payee: thru.payee }, 'thru');
    if (r) { setThru((t) => ({ ...t, amount: '', payee: '', note: '' })); setMsg('Added. It counts in the bankroll now. When the bank shows it, press "Bank shows it" and it is sorted for you.'); }
  }
  // An entry the bank balance already carries: stop it deducting, and (optionally) count it in the books under its category.
  async function alreadyInBank(row, alsoBooks) {
    const r = await call({ action: 'clear', id: row.entryId, line: null }, 'row');
    if (!r) return;
    if (alsoBooks) { const r2 = await call({ action: 'entry_to_books', id: row.entryId }, 'row'); if (r2) setMsg('Done. It no longer deducts, and it is counted in the books.'); }
    else setMsg('It no longer deducts from the bankroll.');
  }
  async function changePaymentMethod(row, method) {
    if (!window.confirm(`Change this ${row.invoice?.number || ''} payment from cash to ${method === 'etransfer' ? 'an e-transfer' : method}? It comes out of the cash total. The invoice and the amount do not change.`)) return;
    const r = await call({ action: 'payment_method', paymentId: row.paymentId, method }, 'cat');
    if (r) setMsg('Changed. It no longer counts as cash.');
  }
  async function sortIncomeLine(row, category) {
    const r = await call({ action: 'sort_income', activityId: row.incomeId, category }, 'cat');
    if (!r) return;
    if (category !== ATM_DEPOSIT) { setMsg('Saved.'); return; }
    // The till has to go down once, and only once: skip it if "Record deposit" already did.
    const recorded = (r.live || []).some((x) => x.tag === 'Cash' && Math.abs(x.amount + row.amount) < 0.005
      && Math.abs(Date.parse(x.date) - Date.parse(row.date)) <= 4 * 864e5);
    if (recorded) { setMsg('Saved. That cash was already taken out of the till.'); return; }
    if (!window.confirm(`Take ${cad(row.amount)} out of the cash on hand too?\n\nOK if you have not recorded this deposit yet. Cancel if you already did.`)) { setMsg('Saved. Cash on hand not changed.'); return; }
    const r2 = await call({ action: 'cash_deposit', amount: row.amount, date: row.date }, 'cat');
    if (r2) setMsg('Saved, and taken out of the cash on hand.');
  }
  async function promote(row, category) {
    const r = await call({ action: 'promote', activityId: row.activityId, category }, 'cat');
    if (r) setMsg('Sorted. It is now an expense in that category.');
  }
  async function saveBank(e) {
    e.preventDefault();
    const r = await call({ action: 'add', kind: 'bank', amount: typedBank, note: 'Bank balance typed from the TD app' }, 'bankbal');
    if (r) { setTypedBank(''); setMsg('Bank balance saved. The bankroll uses it until the bank feed reads again.'); }
  }
  async function saveCount(e) {
    e.preventDefault();
    const r = await call({ action: 'add', kind: 'count', amount: count, date: countDate, note: 'Cash counted' }, 'count');
    if (r) { setCount(''); setMsg('Cash count saved. From now on cash sales and cash spent move it.'); }
  }

  // `d.bank` is the dollar figure; the bank's own details (when it was read, how old) are `d.bankInfo`.
  const bank = d.bankInfo;
  const { cashParts } = d;
  const open = d.entries.filter((e) => e.kind === 'pending' && !e.cleared && !e.voided);
  return (
    <div className="bankroll">
      <div className="panel" style={{ textAlign: 'center' }}>
        <div className="hint" style={{ margin: 0 }}>Bankroll — what we have right now</div>
        <div style={{ fontSize: 44, fontWeight: 800, margin: '4px 0' }}>{cad(d.total)}</div>
        <div className="hint" style={{ margin: 0 }}>
          bank <b>{d.bankKnown ? cad(d.bank) : 'not read yet'}</b> · cash <b>{d.cashKnown ? cad(d.cash) : 'not counted'}</b> · on its way <b>{cad(d.pending)}</b> · card not deposited yet <b>{cad(d.card || 0)}</b>
        </div>
        {d.cardTransit && d.cardTransit.inTransit.length > 0 && (
          <p className="hint" style={{ margin: '4px 0 0', fontSize: 12 }}>
            Card on its way (estimate, before the processor's fee): {d.cardTransit.inTransit.map((p) => `${p.number || 'payment'} ${cad(p.amount)} (${p.date})`).join(' · ')}.
            It drops out when a card-processor deposit lands in the bank; label that bank line "Card sales deposit" if it does not drop out by itself. Payments older than 5 days count as deposited.
          </p>
        )}
        {d.cashKnown && (
          <p className="hint" style={{ margin: '4px 0 0', fontSize: 12 }}>
            Cash = {cad(cashParts.count)} counted for {cashParts.countedOn}
            {' '}+ {cad(cashParts.sales)} cash sales{cashParts.other ? ` ${cashParts.other < 0 ? '−' : '+'} ${cad(Math.abs(cashParts.other))} other cash` : ''} − {cad(cashParts.spent)} spent on receipts
          </p>
        )}
        <p className="hint" style={{ margin: '10px 0 0', color: bank.stale ? 'var(--danger)' : undefined }}>
          {bank.at
            ? <>{bank.source === 'typed' ? <>Bank balance <b>typed in{bank.by ? ` by ${bank.by}` : ''}</b>, </> : 'Bank figure from '}<b>{ago(bank.minutesOld)}</b> ({new Date(bank.at).toLocaleString('en-CA')}).{bank.stale ? ' That is old — get the live balance, or type the balance from the TD app, before you trust the total.' : ''}</>
            : 'No bank balance has been read yet, so the total above leaves the bank out.'}
        </p>
        {d.bankNewest && (
          <p className="hint" style={{ margin: '6px 0 0' }}>
            Newest line TD has sent us: <b>{d.bankNewest}</b>.{d.bankNewest < d.date ? <> Anything since is <b>not here yet</b>. TD passes lines on a business day at a time, so a weekend&apos;s e-transfers show up on Monday. Add them below so the bankroll is right now.</> : ''}
          </p>)}
        <button className="btn accent" disabled={!!busy} onClick={() => call({ action: 'live' }, 'live')} style={{ marginTop: 8 }}>
          {busy === 'live' ? 'Asking the bank…' : 'Get live balance'}
        </button>
        <p className="hint" style={{ margin: '6px 0 0', fontSize: 12 }}>Asks TD itself and pulls any new lines. A small per-call charge from Plaid applies.</p>
        <form onSubmit={saveCount} style={{ marginTop: 10, display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
          <span className="hint" style={{ margin: 0 }}>{d.cashKnown ? 'Recount the till:' : 'Count the till and enter it:'}</span>
          <input type="number" step="0.01" min="0" value={count} onChange={(e) => setCount(e.target.value)} placeholder="$ in the till" required style={{ width: 130 }} />
          <span className="hint" style={{ margin: 0 }}>at the end of</span>
          <input type="date" value={countDate} onChange={(e) => setCountDate(e.target.value)} />
          <button className="btn" disabled={!!busy}>{busy === 'count' ? 'Saving…' : 'Save count'}</button>
        </form>
        <form onSubmit={saveDeposit} style={{ marginTop: 8, display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
          <span className="hint" style={{ margin: 0 }}>Took cash to the bank:</span>
          <input type="number" step="0.01" min="0" value={dep.amount} onChange={(e) => setDep((x) => ({ ...x, amount: e.target.value }))} placeholder="$ deposited" required style={{ width: 130 }} />
          <input type="date" value={dep.date} onChange={(e) => setDep((x) => ({ ...x, date: e.target.value }))} />
          <button className="btn" disabled={!!busy}>{busy === 'dep' ? 'Saving…' : 'Record deposit'}</button>
        </form>
        <form onSubmit={saveBank} style={{ marginTop: 10, display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
          <span className="hint" style={{ margin: 0 }}>Bank feed down? Type what the TD app shows:</span>
          <input type="number" step="0.01" value={typedBank} onChange={(e) => setTypedBank(e.target.value)} placeholder="$ in the bank" required style={{ width: 140 }} />
          <button className="btn" disabled={!!busy}>{busy === 'bankbal' ? 'Saving…' : 'Save bank balance'}</button>
        </form>
        <p className="hint" style={{ margin: '4px 0 0', fontSize: 12 }}>It stands in for the bank figure until the feed reads again. Anything you already moved that the app does not show yet stays under &quot;on its way&quot;.</p>
        {(d.owed.count > 0 || d.waitingForBank > 0) && (
          <p className="hint" style={{ margin: '10px 0 0' }}>
            {d.owed.count > 0 && <>Owed back to people: <b>{cad(d.owed.amount)}</b> ({d.owed.count} receipt{d.owed.count === 1 ? '' : 's'}). </>}
            {d.waitingForBank > 0 && <>{d.waitingForBank} card receipt{d.waitingForBank === 1 ? '' : 's'} waiting for the bank to show {d.waitingForBank === 1 ? 'it' : 'them'}.</>}
          </p>
        )}
      </div>

      {(d.bankSignIn || []).map((b) => (
        <div key={b.itemId} className="error-box" style={{ marginTop: 10, display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span style={{ flex: '1 1 320px' }}>
            <b>{b.institution} needs you to sign in again.</b> No new bank lines or balance come in until you do.
            {canLink ? '' : ' Ask the owner to do it.'}
          </span>
          {canLink && (
            <button type="button" className="btn accent" disabled={!!busy} onClick={() => signIn(b)}>
              {busy === 'signin' ? 'Waiting for the bank…' : 'Sign in again'}
            </button>
          )}
        </div>
      ))}
      {err && <div className="error-box" style={{ marginTop: 10 }}>{err}</div>}
      {msg && <div className="notice-box" style={{ marginTop: 10 }}>{msg}</div>}

      <OpsSection scope="fin" id="thru" title="Sent or received through the bank — not showing yet" defaultOpen>
      <div className="panel" style={{ marginTop: 18 }}>
        <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>Sent or received through the bank — not showing yet</h2>
        <form onSubmit={addThru} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end' }}>
          <label>Which way<br />
            <select value={thru.direction} onChange={(e) => setThru({ ...thru, direction: e.target.value })}>
              <option value="out">I sent money</option><option value="in">I received money</option></select></label>
          <label>Amount<br /><input type="number" step="0.01" min="0" value={thru.amount} onChange={(e) => setThru({ ...thru, amount: e.target.value })} required style={{ width: 110 }} /></label>
          <label>{thru.direction === 'out' ? 'Paid to' : 'From'}<br /><input list="live-names" value={thru.payee} onChange={(e) => setThru({ ...thru, payee: e.target.value })} placeholder="name" style={{ width: 150 }} /></label>
          {thru.direction === 'out' && (
            <div>Category<br />
              {picker(thru.category, (c) => withCategory(c, (v) => setThru((t) => ({ ...t, category: v }))))}</div>)}
          <label>Date<br /><input type="date" value={thru.date} onChange={(e) => setThru({ ...thru, date: e.target.value })} /></label>
          <label style={{ flex: '1 1 160px' }}>Note<br /><input value={thru.note} onChange={(e) => setThru({ ...thru, note: e.target.value })} style={{ width: '100%' }} /></label>
          <button className="btn accent" disabled={!!busy}>{busy === 'thru' ? 'Adding…' : 'Add'}</button>
        </form>
        <p className="hint" style={{ margin: '8px 0 0' }}>
          For what you did today that TD has not passed on yet (it lags by a business day). It counts in the bankroll straight away.
          When the bank shows the line, press <b>Bank shows it</b> and the category and name are put on it, so you do not type it twice.
        </p>
      </div>
      </OpsSection>

      <OpsSection scope="fin" id="live" title="Live transactions" defaultOpen>
      <div className="panel" style={{ marginTop: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
          <h2 style={{ margin: 0, color: 'var(--charcoal)' }}>Live transactions</h2>
          {[[1, 'Today'], [7, '7 days'], [30, '30 days']].map(([n, l]) => (
            <button key={n} type="button" className={'dash-filter' + (d.days === n ? ' active' : '')} disabled={!!busy} onClick={() => range(n)}>{l}</button>))}
          <span className="hint" style={{ margin: 0 }}>Everything in one list. Click a row for the details. Refreshes itself every 30 minutes.</span>
        </div>
        <datalist id="live-names">{(d.pay?.names || []).map((n) => <option key={n} value={n} />)}</datalist>
        <div className="table-wrap"><table className="admin">
          <thead><tr><th>Date</th><th>Type</th><th>Who / what</th><th>Category</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
          <tbody>
            {d.live.map((l) => (
              <Fragment key={l.key}>
                <tr onClick={() => setOpenRow(openRow === l.key ? null : l.key)} style={{ cursor: 'pointer', opacity: l.pending ? 0.8 : 1 }}>
                  <td style={{ whiteSpace: 'nowrap' }}><span aria-hidden="true">{openRow === l.key ? '▾' : '▸'}</span> {l.date}</td>
                  <td style={{ fontSize: 12.5 }}>{l.tag}{l.pending && <span className="hint" style={{ marginLeft: 4 }}>(pending)</span>}</td>
                  <td>
                    {l.invoice
                      ? <><a href={l.invoice.href} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}><b>{l.invoice.number}</b></a> · {l.invoice.customer || 'no name on the invoice'}</>
                      : (l.who || '—')}
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    {l.expenseId ? (
                      <>
                        {picker(l.category || '', (c) => withCategory(c, (v) => setCategory(l, v)), { ariaLabel: `Category for ${l.who || 'this line'}` })}
                        {l.category === 'Wages' && !l.inPayroll && (
                          <span style={{ display: 'inline-flex', gap: 4, marginLeft: 6 }}>
                            <input list="live-names" placeholder="paid to…" value={payTo[l.expenseId] || ''} onChange={(e) => setPayTo((p) => ({ ...p, [l.expenseId]: e.target.value }))} style={{ width: 120, minHeight: 34, padding: '4px 8px', fontSize: 14 }} />
                            <button type="button" className="dash-filter active" disabled={!!busy} onClick={() => assignPay(l)}>Count as pay</button>
                          </span>
                        )}
                        {l.inPayroll && <span className="hint" style={{ marginLeft: 6 }}>in payroll</span>}
                      </>
                    ) : l.activityId ? (
                      picker('', (c) => (c === SPLIT ? startSplit(l) : withCategory(c, (v) => promote(l, v))), { placeholder: 'Sort this…', extras: [[SPLIT, 'Split into several…']], ariaLabel: `Sort ${l.who || 'this transfer'}` })
                    ) : l.incomeId ? (
                      <select value={l.incomeCategory || ''} disabled={!!busy} onChange={(e) => { const v = e.target.value; if (v === '__other') { const t = window.prompt('What was it? (write the category)'); if (t && t.trim()) sortIncomeLine(l, t.trim()); } else sortIncomeLine(l, v); }} style={{ minHeight: 34, padding: '4px 8px', fontSize: 14 }} title="What was this money for?">
                        <option value="">What was it?</option>
                        {INCOME_CATS.map((c) => <option key={c} value={c}>{c}</option>)}
                        {l.incomeCategory && !INCOME_CATS.includes(l.incomeCategory) && <option value={l.incomeCategory}>{l.incomeCategory}</option>}
                        <option value="__other">Other (write it in)…</option>
                      </select>
                    ) : l.paymentId ? (
                      <select value="" disabled={!!busy} onClick={(e) => e.stopPropagation()} onChange={(e) => e.target.value && changePaymentMethod(l, e.target.value)} style={{ minHeight: 34, padding: '4px 8px', fontSize: 14 }} title="Recorded as cash by mistake? Say how it was really paid. The invoice and the amount stay as they are.">
                        <option value="">Not cash?…</option>
                        <option value="etransfer">It was an e-transfer</option>
                        <option value="card">It was a card</option>
                        <option value="cheque">It was a cheque</option>
                        <option value="other">Other</option>
                      </select>
                    ) : l.entryId ? (
                      <span>{l.category || ''}
                        {l.openEntry && (
                          <span style={{ display: 'inline-flex', gap: 4, marginLeft: 6, flexWrap: 'wrap' }}>
                            {l.category && l.outgoing && <button type="button" className="dash-filter active" disabled={!!busy} onClick={(e) => { e.stopPropagation(); alreadyInBank(l, true); }} title="For a payment the bank balance already includes: stops it deducting from the bankroll and counts it in the books under its category.">Already in the bank: don&apos;t deduct, count in books</button>}
                            <button type="button" className="dash-filter" disabled={!!busy} onClick={(e) => { e.stopPropagation(); alreadyInBank(l, false); }} title="Stops it deducting from the bankroll. Nothing is added to the books.">Stop deducting</button>
                          </span>)}
                        {l.recordable && <button type="button" className="dash-filter active" style={{ marginLeft: 6 }} disabled={!!busy} onClick={(e) => { e.stopPropagation(); call({ action: 'entry_to_books', id: l.entryId }, 'cat'); }} title="Counts it in that category's total in the books. The bankroll does not change.">Count in the books</button>}
                        {l.inBooks && <span className="hint" style={{ marginLeft: 6 }}>in the books</span>}
                      </span>
                    ) : (l.category || '')}
                  </td>
                  <td style={{ textAlign: 'right', fontWeight: 700, color: l.noMoney ? 'var(--muted)' : undefined }}>{l.noMoney && l.tag === 'Till count' ? cad(l.amount) : signed(l.amount)}</td>
                </tr>
                {split && split.key === l.key && (
                  <tr>
                    <td colSpan={5} style={{ background: 'var(--card-2)', padding: '10px 16px' }}>
                      <b>Split {cad(split.total)} into parts</b>
                      {split.parts.map((p, i) => (
                        <div key={i} style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                          {picker(p.category, (c) => withCategory(c, (v) => setSplit((s) => ({ ...s, parts: s.parts.map((x, j) => (j === i ? { ...x, category: v } : x)) }))), { placeholder: 'Category…', ariaLabel: `Category for part ${i + 1}` })}
                          <input type="number" step="0.01" placeholder="amount" value={p.amount} onChange={(e) => setSplit((s) => ({ ...s, parts: s.parts.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)) }))} style={{ width: 120, minHeight: 34, padding: '4px 8px', fontSize: 14 }} />
                          {split.parts.length > 2 && <button type="button" className="dash-filter" onClick={() => setSplit((s) => ({ ...s, parts: s.parts.filter((_, j) => j !== i) }))}>Remove</button>}
                        </div>))}
                      <div style={{ marginTop: 8, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <button type="button" className="dash-filter" onClick={() => setSplit((s) => ({ ...s, parts: [...s.parts, { category: '', amount: splitLeft > 0 ? String(splitLeft) : '' }] }))}>+ Add a part</button>
                        <span className="hint" style={{ margin: 0 }}>{splitLeft === 0 ? 'Adds up.' : `${cad(Math.abs(splitLeft))} ${splitLeft > 0 ? 'still to place' : 'too much'}`}</span>
                        <button type="button" className="dash-filter active" disabled={!!busy || splitLeft !== 0 || split.parts.some((p) => !p.category || !(Number(p.amount) > 0))} onClick={saveSplit}>Save split</button>
                        <button type="button" className="dash-filter" onClick={() => setSplit(null)}>Cancel</button>
                      </div>
                    </td>
                  </tr>)}
                {openRow === l.key && (
                  <tr>
                    <td colSpan={5} style={{ background: 'var(--card-2)', padding: '10px 16px' }}>
                      {(l.detail?.fields || []).length === 0 && !(l.detail?.links || []).length && <span className="hint">Nothing more recorded on this one.</span>}
                      <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '4px 14px', margin: 0, fontSize: 14 }}>
                        {(l.detail?.fields || []).map(([k, v]) => (<Fragment key={k}><dt style={{ color: '#c3cad8', fontWeight: 600 }}>{k}</dt><dd style={{ margin: 0, wordBreak: 'break-word' }}>{v}</dd></Fragment>))}
                      </dl>
                      {(l.detail?.links || []).length > 0 && (
                        <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          {l.detail.links.map((x) => (<a key={x.href} className="dash-filter active" href={x.href} target="_blank" rel="noreferrer">{x.label} →</a>))}
                        </div>)}
                    </td>
                  </tr>)}
              </Fragment>))}
            {!d.live.length && <tr><td colSpan={5} className="hint">Nothing in this range.</td></tr>}
          </tbody></table></div>
        <p className="hint" style={{ margin: '8px 0 0' }}>
          New bank lines show here after <b>Get live balance</b>. Pick a category on any bank line; choose <b>Wages</b> and name who was paid to put it on that person&apos;s payroll balance.
        </p>
      </div>
      </OpsSection>

      <OpsSection scope="fin" id="receipts" title="Receipts" defaultOpen>
        <Receipts d={d} setD={setD} />
      </OpsSection>

      <div className="panel" style={{ marginTop: 18 }}>
        <b>Payroll</b>{' '}
        <span className="hint" style={{ margin: 0 }}>hours, what each person earned, owed and paid:</span>{' '}
        <a href="/admin/payroll" style={{ textDecoration: 'underline' }}>open Payroll →</a>
        {(d.pay?.people || []).filter((p) => p.balance > 0).length > 0 && (
          <div className="hint" style={{ margin: '6px 0 0' }}>
            Owed now: {(d.pay.people || []).filter((p) => p.balance > 0).map((p) => `${p.person} ${cad(p.balance)}`).join(' · ')}
          </div>)}
      </div>

      <details className="panel" style={{ marginTop: 18 }}>
        <summary style={{ cursor: 'pointer', fontWeight: 700 }}>Other money in or out — the odd one with no receipt</summary>
        <form onSubmit={addOther} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'end', marginTop: 10 }}>
          <label>What<br />
            <select value={other.kind} onChange={(e) => setOther((o) => ({ ...o, kind: e.target.value }))}>
              <option value="cash">Cash, outside a sale or receipt</option>
              <option value="pending">Through the bank, not showing yet</option>
            </select></label>
          <label>Direction<br />
            <select value={other.direction} onChange={(e) => setOther((o) => ({ ...o, direction: e.target.value }))}>
              <option value="in">Money in</option><option value="out">Money out</option>
            </select></label>
          <label>Amount<br /><input type="number" step="0.01" min="0" value={other.amount} onChange={(e) => setOther((o) => ({ ...o, amount: e.target.value }))} required style={{ width: 110 }} /></label>
          <label>Date<br /><input type="date" value={other.date} onChange={(e) => setOther((o) => ({ ...o, date: e.target.value }))} /></label>
          <label style={{ flex: '1 1 200px' }}>Note<br /><input value={other.note} onChange={(e) => setOther((o) => ({ ...o, note: e.target.value }))} placeholder="scrap yard, cash sale with no invoice, cash deposited…" style={{ width: '100%' }} /></label>
          <button className="btn accent" disabled={!!busy}>{busy === 'other' ? 'Adding…' : 'Add'}</button>
        </form>
        <p className="hint" style={{ margin: '8px 0 0' }}>
          Cash sales with an invoice are already counted — do not add them here. Use this for cash that came in with no sale
          (scrap yard, a cash sale with no invoice), cash taken out to deposit, or a transfer you sent that the bank has not shown yet.
        </p>
      </details>

      {open.length > 0 && (
        <OpsSection scope="fin" id="onway" title="On its way through the bank" count={open.length} defaultOpen>
        <div className="panel" style={{ marginTop: 18 }}>
          <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>On its way through the bank ({open.length})</h2>
          <div className="table-wrap"><table className="admin"><tbody>
            {open.map((e) => (
              <tr key={e.id}>
                <td>{e.date}</td><td>{e.note || '—'}{e.category && <div className="hint" style={{ margin: 0, fontSize: 12 }}>will be sorted as {catLabel(e.category)}{e.payee ? ` · ${e.payee}` : ''}</div>}</td>
                <td style={{ textAlign: 'right', fontWeight: 700 }}>{signed(e.amount)}</td>
                <td style={{ fontSize: 12 }}>{e.bankShows ? <b style={{ color: 'var(--c1)' }}>The bank now shows {cad(e.bankShows.gross)} to {e.bankShows.who} on {e.bankShows.date}</b> : ''}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <button className="dash-filter active" disabled={!!busy} onClick={() => call({ action: 'clear', id: e.id, line: e.bankShows ? { kind: e.bankShows.kind, id: e.bankShows.id } : null }, 'row')}>Mark received</button>{' '}
                  <button className="dash-filter" disabled={!!busy} onClick={() => window.confirm('Void this entry?') && call({ action: 'void', id: e.id }, 'row')}>Void</button>
                </td>
              </tr>))}
          </tbody></table></div>
        </div>
        </OpsSection>
      )}

    </div>
  );
}
