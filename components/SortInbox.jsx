'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { money } from '../lib/constants';
import { TAG_WORDS } from '../lib/sort-suggest';
import CategoryPicker, { CategoryButtons } from './CategoryPicker';
import PaymentApply from './PaymentApply';

// One list of everything waiting to be sorted, biggest first. One card is open at a time; pressing a category
// sorts it, the next card opens, and Undo is right there. Nothing needs a dropdown or a Save button.
const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });
const back = (iso, n) => { const t = new Date(`${iso}T12:00:00Z`); t.setUTCDate(t.getUTCDate() - n); return t.toISOString().slice(0, 10); };
const mondayOf = (iso) => back(iso, (new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7);
const PERIODS = [['all', 'Everything'], ['week', 'This week'], ['month', 'This month'], ['older', 'Before this month']];
const inPeriod = (d, p, today) => p === 'week' ? d >= mondayOf(today) : p === 'month' ? d >= `${today.slice(0, 7)}-01` : p === 'older' ? d < `${today.slice(0, 7)}-01` : true;

const box = { background: 'var(--card)', border: '1px solid var(--line)', borderRadius: 14 };
const chip = (on) => ({ padding: '9px 14px', borderRadius: 999, border: `1px solid ${on ? 'var(--charcoal)' : 'var(--line)'}`, background: on ? 'var(--charcoal)' : 'transparent', color: on ? 'var(--card)' : 'var(--charcoal)', fontSize: 15, cursor: 'pointer', fontWeight: 600 });
const field = { padding: '9px 11px', borderRadius: 10, border: '1px solid var(--line)', background: 'transparent', color: 'var(--charcoal)', fontSize: 15 };
const muted = { fontSize: 14, color: 'var(--muted)' };
const go = { padding: '12px 20px', borderRadius: 10, border: 0, background: '#2f9e6f', color: '#fff', fontWeight: 700, fontSize: 16, cursor: 'pointer' };
const pill = (color) => ({ fontSize: 12, fontWeight: 700, padding: '2px 9px', borderRadius: 999, border: `1px solid ${color}`, color });

async function api(body) {
  const res = await fetch('/api/admin/sort-queue', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || 'That failed.');
  return d;
}

function useWide() {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const m = window.matchMedia('(min-width: 1100px)');
    const f = () => setWide(m.matches);
    f(); m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return wide;
}

export default function SortInbox({ initialPeriod = 'all' }) {
  const [data, setData] = useState(null);
  const [period, setPeriod] = useState(PERIODS.some(([k]) => k === initialPeriod) ? initialPeriod : 'all');
  const [kind, setKind] = useState('all');
  const [search, setSearch] = useState('');
  const [openKey, setOpenKey] = useState(null);
  const [skipped, setSkipped] = useState(() => new Set());
  const [picked, setPicked] = useState(() => new Set());
  const [bulkCat, setBulkCat] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState(null);
  const [toApply, setToApply] = useState([]);   // supplier payments just filed, waiting to be tied to what they paid
  const wide = useWide();

  const load = useCallback(async () => {
    try { setData(await api()); } catch (e) { setErr(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const cards = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    const list = data.cards
      .map((c) => {
        const items = c.items.filter((i) => inPeriod(i.date, period, data.today));
        return { ...c, items, total: items.reduce((t, i) => t + i.amount, 0) };
      })
      .filter((c) => c.items.length && (kind === 'all' || c.kind === kind))
      .filter((c) => !q || c.items.some((i) => `${i.who} ${i.bankDesc} ${i.memo} ${i.note} ${i.amount.toFixed(2)}`.toLowerCase().includes(q)));
    return [...list.filter((c) => !skipped.has(c.key)), ...list.filter((c) => skipped.has(c.key))];
  }, [data, period, kind, search, skipped]);

  const open = cards.find((c) => c.key === openKey)?.key ?? cards[0]?.key ?? null;

  const totals = useMemo(() => {
    const t = { bank: [0, 0], expense: [0, 0] };
    for (const c of data?.cards || []) for (const i of c.items) if (inPeriod(i.date, period, data.today)) { t[i.kind][0]++; t[i.kind][1] += i.amount; }
    return t;
  }, [data, period]);

  // Several cards at once. Only what is on screen counts, so a filter or search never files something hidden.
  const selected = cards.filter((c) => picked.has(c.key));
  const selectedItems = selected.flatMap((c) => c.items);
  const allPicked = cards.length > 0 && selected.length === cards.length;
  const togglePick = (key) => setPicked((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const sortSelected = async () => {
    if (!bulkCat || !selectedItems.length) return;
    if (selectedItems.length > 500) { setErr('At most 500 lines at once. Narrow it with a search or a period.'); return; }
    await sort(selectedItems, bulkCat);
    setPicked(new Set()); setBulkCat('');
  };

  async function run(fn) {
    setBusy(true); setErr('');
    try { await fn(); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  const sort = (items, category, { remember = false, taxMode = '', who = '' } = {}) => run(async () => {
    const lines = items.map((i) => ({ kind: i.kind, id: i.id }));
    const r = await api({ action: 'sort', items: lines, category, remember, taxMode });
    const sum = items.reduce((t, i) => t + i.amount, 0);
    setToast({
      text: `${money(sum)}${who ? ` to ${who}` : ''} filed under ${category}${r.rules.length ? '. Future ones will file themselves.' : '.'}${r.failed.length ? ` ${r.failed.length} could not be saved: ${r.failed[0]}` : ''}`,
      undo: r.undo
    });
    if (r.supplierPayments?.length) setToApply((q) => [...new Set([...q, ...r.supplierPayments])]);
    setOpenKey(null);
    await load();
  });
  const undo = () => run(async () => { await api({ action: 'undo', undo: toast.undo }); setToApply([]); setToast({ text: 'Put back.' }); await load(); });
  const rename = (items, name) => run(async () => { await api({ action: 'name', items: items.map((i) => ({ kind: i.kind, id: i.id })), name }); setOpenKey(null); await load(); });
  const split = (activityId, parts) => run(async () => { await api({ action: 'split', activityId, parts }); setToast({ text: 'Split and filed.' }); await load(); });
  const addCategory = async () => {
    const name = window.prompt('Name the new category (for a supplier, start with "Supplier Payment - ")');
    if (!name?.trim()) return null;
    try { const r = await api({ action: 'add_category', name }); await load(); return r.category; }
    catch (e) { setErr(e.message); return null; }
  };
  const findNames = () => run(async () => {
    const r = await api({ action: 'find_names' });
    const n = Object.keys(r.maybe || {}).length;
    setToast({ text: `${r.named ? `Named ${r.named} from Interac's emails.` : 'No new certain names.'}${n ? ` ${n} more have possible names shown on their cards.` : ''}` });
    await load();
  });

  if (!data) return <p className="hint">{err || 'Loading…'}</p>;
  const all = totals.bank[0] + totals.expense[0];

  return (
    <div>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', margin: '0 0 14px' }}>
        {[['bank', 'Not in profit yet', 'Transfers nobody has said anything about', '#e5636b'], ['expense', 'Check the guess', 'Already counted under the bank’s guess', '#d9a441']].map(([k, title, sub, color]) => (
          <button key={k} onClick={() => setKind(kind === k ? 'all' : k)} aria-pressed={kind === k}
            style={{ ...box, flex: '1 1 320px', textAlign: 'left', padding: 18, cursor: 'pointer', color: 'var(--charcoal)', borderColor: kind === k ? color : 'var(--line)', borderWidth: kind === k ? 2 : 1 }}>
            <div style={{ ...muted, color, fontWeight: 700 }}>{title}</div>
            <div style={{ fontSize: 32, fontWeight: 800 }}>{money(totals[k][1])}</div>
            <div style={muted}>{totals[k][0]} line{totals[k][0] === 1 ? '' : 's'} · {sub}</div>
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        {PERIODS.map(([k, label]) => <button key={k} style={chip(period === k)} onClick={() => setPeriod(k)}>{label}</button>)}
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or amount" style={{ ...field, flex: '1 1 160px' }} />
        <button style={chip(false)} disabled={busy} onClick={findNames} title="Reads Interac's confirmation emails to fill in who each e-transfer went to">{busy ? 'Working…' : 'Find missing names'}</button>
      </div>

      {err && <div className="error-box" style={{ marginBottom: 10 }}>{err}</div>}
      {toApply.length > 0 && (
        <div style={{ ...box, borderColor: '#2f9e6f', borderWidth: 2, padding: 16, marginBottom: 14 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
            <b style={{ flex: 1, fontSize: 18 }}>What did this supplier payment pay for?{toApply.length > 1 ? ` (${toApply.length} to go)` : ''}</b>
            <button style={chip(false)} onClick={() => setToApply((q) => q.slice(1))}>{toApply.length > 1 ? 'Next one' : 'Done'}</button>
          </div>
          <PaymentApply key={toApply[0]} expenseId={toApply[0]} />
        </div>
      )}
      {!all && <div style={{ ...box, padding: 28, textAlign: 'center' }}><div style={{ fontSize: 20, fontWeight: 800 }}>All sorted</div><div style={muted}>Nothing is waiting{period === 'all' ? '' : ' in this period'}.</div></div>}
      {all > 0 && !cards.length && <div style={{ ...box, padding: 18 }}>Nothing matches.</div>}

      {cards.length > 1 && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', margin: '0 0 10px' }}>
          <button style={chip(allPicked)} onClick={() => setPicked(allPicked ? new Set() : new Set(cards.map((c) => c.key)))}>{allPicked ? 'Clear selection' : `Select all ${cards.length} shown`}</button>
          <span style={muted}>Or tick the box on any cards to file them together. Search first to narrow the list.</span>
        </div>
      )}

      {(() => {
        const openCard = cards.find((c) => c.key === open);
        const shared = { busy, categories: data.categories, picks: data.picks, maybe: data.maybe || {}, onSort: sort, onName: rename, onSplit: split, onAddCategory: addCategory };
        const detail = (c) => <Detail key={c.key} card={c} {...shared} onSkip={() => { setSkipped((x) => new Set(x).add(c.key)); setOpenKey(null); }} />;
        const rows = cards.map((c) => (
          <div key={c.key}>
            <Row card={c} picked={picked.has(c.key)} onPick={() => togglePick(c.key)} open={c.key === open} busy={busy} onOpen={() => setOpenKey(c.key)} onSort={sort} />
            {!wide && c.key === open && <div style={{ ...box, borderTop: 0, borderTopLeftRadius: 0, borderTopRightRadius: 0, marginTop: -10, marginBottom: 10 }}>{detail(c)}</div>}
          </div>
        ));
        if (!wide) return rows;
        return (
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(420px, 5fr) minmax(520px, 6fr)', gap: 20, alignItems: 'start' }}>
            <div>{rows}</div>
            <div style={{ position: 'sticky', top: 12, maxHeight: 'calc(100vh - 24px)', overflowY: 'auto' }}>
              {openCard ? <div style={box}>{detail(openCard)}</div> : null}
            </div>
          </div>
        );
      })()}

      {(toast || selected.length > 0) && (
        <div style={{ position: 'sticky', bottom: 12, zIndex: 5, display: 'grid', gap: 8 }}>
          {toast && (
            <div role="status" style={{ ...box, borderColor: '#2f9e6f', padding: '12px 14px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', boxShadow: '0 6px 20px rgba(0,0,0,.35)' }}>
              <span style={{ flex: 1, minWidth: 200 }}>{toast.text}</span>
              {toast.undo && <button style={chip(true)} disabled={busy} onClick={undo}>Undo</button>}
              <button style={chip(false)} onClick={() => setToast(null)}>Close</button>
            </div>
          )}
          {selected.length > 0 && (
            <div style={{ ...box, borderColor: 'var(--charcoal)', padding: '12px 14px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', boxShadow: '0 6px 20px rgba(0,0,0,.45)' }}>
              <b style={{ flex: '1 1 180px' }}>{selectedItems.length} line{selectedItems.length === 1 ? '' : 's'} selected · {money(selectedItems.reduce((t, i) => t + i.amount, 0))}</b>
              <CategoryPicker ariaLabel="Category for the selected lines" categories={data.categories} picks={data.picks} value={bulkCat} onChange={setBulkCat} placeholder="File them all as…" style={{ flex: '1 1 200px' }} />
              <button style={{ ...go, opacity: bulkCat ? 1 : 0.5 }} disabled={busy || !bulkCat} onClick={sortSelected}>{busy ? 'Saving…' : 'File'}</button>
              <button style={chip(false)} onClick={() => setPicked(new Set())}>Clear</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Row({ card, picked, onPick, open, busy, onOpen, onSort }) {
  const first = card.items[0];
  const named = first.named;
  const isBank = card.kind === 'bank';
  const title = named ? first.who : card.items.length > 1 ? `E-transfers tagged ${first.tag}, no name` : /e-?\s?(tfr|transfer)/i.test(first.bankDesc) ? 'E-transfer, name not known' : first.bankDesc || 'Bank transfer';
  const dates = card.items.length === 1 ? day(first.date) : `${card.items.length} payments, ${day(card.items[card.items.length - 1].date)} to ${day(first.date)}`;
  const tags = [...new Set(card.items.map((i) => i.tag).filter(Boolean))];
  return (
    <div style={{ ...box, marginBottom: 10, borderLeft: `4px solid ${isBank ? '#e5636b' : '#d9a441'}`, outline: open ? '2px solid var(--charcoal)' : 'none' }}>
      <div onClick={onOpen} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onOpen(); }}
        style={{ display: 'flex', gap: 14, padding: '16px 18px', cursor: open ? 'default' : 'pointer', alignItems: 'center', flexWrap: 'wrap' }}>
        <input type="checkbox" aria-label={`Select ${title}`} checked={picked} onChange={onPick} onClick={(e) => e.stopPropagation()} style={{ width: 22, height: 22, flex: '0 0 auto', margin: 0, cursor: 'pointer' }} />
        <div style={{ flex: '1 1 200px', minWidth: 0 }}>
          <div style={{ fontWeight: 800, fontSize: 18, overflowWrap: 'anywhere' }}>{title}</div>
          <div style={{ ...muted, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <span>{dates}</span>
            {tags.map((t) => <span key={t} style={pill('#6ea8fe')}>{TAG_WORDS[t]}</span>)}
            {!isBank && <span style={pill('#d9a441')}>Counted as {card.current || (first.current ? 'mixed' : 'nothing')}</span>}
          </div>
        </div>
        <div style={{ fontSize: 22, fontWeight: 800 }}>{money(card.total)}</div>
        {!open && card.suggest && (
          <button style={{ ...go, padding: '9px 14px', fontSize: 14 }} disabled={busy} onClick={(e) => { e.stopPropagation(); onSort(card.items, card.suggest.category, { remember: !isBank && named, who: named ? first.who : '' }); }}>✓ {card.suggest.category}</button>
        )}
      </div>
    </div>
  );
}

function Detail({ card, busy, categories, picks, maybe, onSort, onName, onSplit, onAddCategory, onSkip }) {
  const [off, setOff] = useState(() => new Set());
  const [name, setName] = useState('');
  const [remember, setRemember] = useState(true);
  const [parts, setParts] = useState(null);
  const first = card.items[0];
  const chosen = card.items.filter((i) => !off.has(i.key));
  const named = first.named;
  const title = named ? first.who : card.items.length > 1 ? `E-transfers tagged ${first.tag}, no name` : /e-?\s?(tfr|transfer)/i.test(first.bankDesc) ? 'E-transfer, name not known' : first.bankDesc || 'Bank transfer';
  const dates = card.items.length === 1 ? day(first.date) : `${card.items.length} payments, ${day(card.items[card.items.length - 1].date)} to ${day(first.date)}`;
  const isBank = card.kind === 'bank';
  const supplier = /^\s*supplier payment/i.test(card.suggest?.category || '');
  const pick = (category) => onSort(chosen, category, { remember: !isBank && named && remember, who: named ? first.who : '' });
  const names = [...new Set(card.items.flatMap((i) => maybe[i.key] || []))];
  const total = Math.round(first.amount * 100) / 100;
  const left = parts ? Math.round((total - parts.reduce((t, p) => t + (Number(p.amount) || 0), 0)) * 100) / 100 : 0;

  return (
    <div style={{ padding: '16px 18px 20px' }}>
          <div style={{ display: 'flex', gap: 12, alignItems: 'baseline', flexWrap: 'wrap', marginBottom: 12 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 800, fontSize: 22, overflowWrap: 'anywhere' }}>{title}</div>
              <div style={muted}>{dates}</div>
            </div>
            <div style={{ fontSize: 26, fontWeight: 800 }}>{money(card.total)}</div>
          </div>
          <div style={{ marginBottom: 12, maxHeight: 340, overflowY: 'auto' }}>
            {card.items.map((i) => (
              <div key={i.key} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '5px 0', fontSize: 15, color: 'var(--charcoal)' }}>
                {card.items.length > 1 && <input type="checkbox" aria-label={`Include ${money(i.amount)} on ${day(i.date)}`} style={{ width: 17, height: 17, flex: '0 0 auto', margin: 0 }} checked={!off.has(i.key)} onChange={() => setOff((s) => { const n = new Set(s); if (n.has(i.key)) n.delete(i.key); else n.add(i.key); return n; })} />}
                <span style={{ flex: '0 0 auto', whiteSpace: 'nowrap' }}>{day(i.date)}</span>
                <span style={{ ...muted, flex: '1 1 0', minWidth: 0, overflowWrap: 'anywhere' }}>{[i.bankDesc, i.memo, i.note.replace(/^Recipient from Interac.*$/, '')].filter(Boolean).join(' · ') || 'The bank sent nothing more'}</span>
                <b style={{ flex: '0 0 auto' }}>{money(i.amount)}</b>
              </div>
            ))}
          </div>
          {card.items.length > 1 && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
              <b>{chosen.length} of {card.items.length} ticked · {money(chosen.reduce((t, i) => t + i.amount, 0))}</b>
              <button style={chip(false)} onClick={() => setOff(off.size ? new Set() : new Set(card.items.map((i) => i.key)))}>{off.size ? 'Tick all' : 'Untick all'}</button>
              <span style={muted}>Different things? Tick only the ones that match.</span>
            </div>
          )}

          {!named && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
              {names.length > 0 && <span style={muted}>Could be:</span>}
              {names.map((n) => <button key={n} style={chip(false)} disabled={busy} onClick={() => onName(chosen, n)}>{n}</button>)}
              <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) onName(chosen, name); }} placeholder="Who was it? Type a name" style={{ ...field, flex: '1 1 200px' }} />
              {name.trim() && <button style={chip(true)} disabled={busy} onClick={() => onName(chosen, name)}>Save name</button>}
            </div>
          )}

          {card.suggest && (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
              <button style={go} disabled={busy || !chosen.length} onClick={() => pick(card.suggest.category)}>✓ {card.suggest.category}</button>
              <span style={muted}>Suggested: {card.suggest.why}</span>
            </div>
          )}
          {supplier && <p style={{ ...muted, margin: '0 0 12px' }}>After you file it you can tick the invoices or consigned units it paid. <a href="/admin/apply-payments" style={{ textDecoration: 'underline' }}>Earlier supplier payments are here.</a></p>}

          <div style={{ ...muted, fontWeight: 700, marginBottom: 8 }}>{card.suggest ? 'Or it was:' : 'What was it?'}</div>
          <CategoryButtons categories={categories} picks={picks} onPick={pick} disabled={busy || !chosen.length}>
            <button style={chip(false)} disabled={busy} onClick={async () => { const c = await onAddCategory(); if (c) pick(c); }}>+ New category</button>
            {isBank && card.items.length === 1 && <button style={chip(!!parts)} onClick={() => setParts(parts ? null : [{ category: '', amount: '' }, { category: '', amount: '' }])}>Split it</button>}
            <button style={chip(false)} onClick={onSkip}>Skip for now</button>
          </CategoryButtons>
          {!isBank && named && (
            <label style={{ ...muted, display: 'block', marginTop: 10 }}>
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> File future payments to {first.who} the same way
            </label>
          )}

          {parts && (
            <div style={{ marginTop: 12 }}>
              {parts.map((p, n) => (
                <div key={n} style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                  <CategoryPicker ariaLabel={`Category for part ${n + 1}`} categories={categories} picks={picks} value={p.category} onChange={(c) => setParts(parts.map((x, i) => (i === n ? { ...x, category: c } : x)))} style={{ flex: '1 1 200px' }} />
                  <input type="number" step="0.01" min="0" value={p.amount} onChange={(e) => setParts(parts.map((x, i) => (i === n ? { ...x, amount: e.target.value } : x)))} placeholder="Amount" style={{ ...field, width: 120 }} />
                </div>
              ))}
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <button style={chip(false)} onClick={() => setParts([...parts, { category: '', amount: left > 0 ? String(left) : '' }])}>+ Part</button>
                <button style={go} disabled={busy || left !== 0 || parts.some((p) => !p.category || !(Number(p.amount) > 0))} onClick={() => onSplit(first.id, parts.map((p) => ({ category: p.category, amount: Number(p.amount) })))}>Save split</button>
                <span style={muted}>{left === 0 ? 'Adds up.' : `${money(left)} still to place`}</span>
              </div>
            </div>
          )}
        </div>
  );
}
