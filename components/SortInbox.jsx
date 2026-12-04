'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { money } from '../lib/constants';
import { TAG_WORDS } from '../lib/sort-suggest';

// One list of everything waiting to be sorted, biggest first. One card is open at a time; pressing a category
// sorts it, the next card opens, and Undo is right there. Nothing needs a dropdown or a Save button.
const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });
const back = (iso, n) => { const t = new Date(`${iso}T12:00:00Z`); t.setUTCDate(t.getUTCDate() - n); return t.toISOString().slice(0, 10); };
const mondayOf = (iso) => back(iso, (new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7);
const PERIODS = [['all', 'Everything'], ['week', 'This week'], ['month', 'This month'], ['older', 'Before this month']];
const inPeriod = (d, p, today) => p === 'week' ? d >= mondayOf(today) : p === 'month' ? d >= `${today.slice(0, 7)}-01` : p === 'older' ? d < `${today.slice(0, 7)}-01` : true;

// Plain-words buttons. Each picks categories out of the real list, so nothing here can invent one.
const GROUPS = [
  ['Stock from a supplier', (c) => /^\s*supplier payment/i.test(c)],
  ['Wages', (c) => /^(wages|commission)$|contractor|tech$/i.test(c)],
  ['Fuel', (c) => /^fuel/i.test(c)],
  ['Truck & delivery', (c) => /^(truck|delivery|product pick up|garbage)/i.test(c)],
  ['Rent & bills', (c) => /^(rent|utilities|insurance|software)/i.test(c)],
  ['Ads', (c) => /advertising|marketing|indeed/i.test(c)],
  ['Parts & supplies', (c) => /tools|parts|repair|meals/i.test(c)],
  ['Bank fees & loans', (c) => /fees|interest|loan/i.test(c)],
  ['Owner draw', (c) => /^owner draw/i.test(c)],
  ['Not a cost', (c) => /refund|receipt payback|passed on|auction hold/i.test(c)]
];
const shortName = (c, group) => group === 'Stock from a supplier' ? c.replace(/^\s*supplier payment[\s-]*/i, '') || c
  : group === 'Owner draw' ? c.replace(/^owner draw[\s-]*/i, '') || 'Unnamed' : c;

const box = { background: 'var(--card)', border: '1px solid var(--line)', borderRadius: 14 };
const chip = (on) => ({ padding: '9px 14px', borderRadius: 999, border: `1px solid ${on ? 'var(--charcoal)' : 'var(--line)'}`, background: on ? 'var(--charcoal)' : 'transparent', color: on ? 'var(--card)' : 'var(--charcoal)', fontSize: 14, cursor: 'pointer', fontWeight: 600 });
const field = { padding: '9px 11px', borderRadius: 10, border: '1px solid var(--line)', background: 'transparent', color: 'var(--charcoal)', fontSize: 14 };
const muted = { fontSize: 13, color: 'var(--muted)' };
const go = { padding: '11px 18px', borderRadius: 10, border: 0, background: '#2f9e6f', color: '#fff', fontWeight: 700, fontSize: 15, cursor: 'pointer' };
const pill = (color) => ({ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, border: `1px solid ${color}`, color });

async function api(body) {
  const res = await fetch('/api/admin/sort-queue', body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || 'That failed.');
  return d;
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
    setOpenKey(null);
    await load();
  });
  const undo = () => run(async () => { await api({ action: 'undo', undo: toast.undo }); setToast({ text: 'Put back.' }); await load(); });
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
    <div style={{ maxWidth: 860 }}>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', margin: '0 0 14px' }}>
        {[['bank', 'Not in profit yet', 'Transfers nobody has said anything about', '#e5636b'], ['expense', 'Check the guess', 'Already counted under the bank’s guess', '#d9a441']].map(([k, title, sub, color]) => (
          <button key={k} onClick={() => setKind(kind === k ? 'all' : k)} aria-pressed={kind === k}
            style={{ ...box, flex: '1 1 240px', textAlign: 'left', padding: 14, cursor: 'pointer', color: 'var(--charcoal)', borderColor: kind === k ? color : 'var(--line)', borderWidth: kind === k ? 2 : 1 }}>
            <div style={{ ...muted, color, fontWeight: 700 }}>{title}</div>
            <div style={{ fontSize: 26, fontWeight: 800 }}>{money(totals[k][1])}</div>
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
      {!all && <div style={{ ...box, padding: 28, textAlign: 'center' }}><div style={{ fontSize: 20, fontWeight: 800 }}>All sorted</div><div style={muted}>Nothing is waiting{period === 'all' ? '' : ' in this period'}.</div></div>}
      {all > 0 && !cards.length && <div style={{ ...box, padding: 18 }}>Nothing matches.</div>}

      {cards.length > 1 && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', margin: '0 0 10px' }}>
          <button style={chip(allPicked)} onClick={() => setPicked(allPicked ? new Set() : new Set(cards.map((c) => c.key)))}>{allPicked ? 'Clear selection' : `Select all ${cards.length} shown`}</button>
          <span style={muted}>Or tick the box on any cards to file them together. Search first to narrow the list.</span>
        </div>
      )}

      {cards.map((c) => (
        <Card key={c.key} card={c} picked={picked.has(c.key)} onPick={() => togglePick(c.key)} open={c.key === open} busy={busy} categories={data.categories} maybe={data.maybe || {}}
          onOpen={() => setOpenKey(c.key)} onSort={sort} onName={rename} onSplit={split} onAddCategory={addCategory}
          onSkip={() => { setSkipped((s) => new Set(s).add(c.key)); setOpenKey(null); }} />
      ))}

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
              <select aria-label="Category for the selected lines" value={bulkCat} onChange={(e) => setBulkCat(e.target.value)} style={{ ...field, flex: '1 1 200px', background: 'var(--card)' }}>
                <option value="">File them all as…</option>
                {data.categories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <button style={{ ...go, opacity: bulkCat ? 1 : 0.5 }} disabled={busy || !bulkCat} onClick={sortSelected}>{busy ? 'Saving…' : 'File'}</button>
              <button style={chip(false)} onClick={() => setPicked(new Set())}>Clear</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Card({ card, picked, onPick, open, busy, categories, maybe, onOpen, onSort, onName, onSplit, onAddCategory, onSkip }) {
  const [off, setOff] = useState(() => new Set());
  const [group, setGroup] = useState('');
  const [find, setFind] = useState('');
  const [name, setName] = useState('');
  const [remember, setRemember] = useState(true);
  const [parts, setParts] = useState(null);
  const first = card.items[0];
  const chosen = card.items.filter((i) => !off.has(i.key));
  const named = first.named;
  const title = named ? first.who : card.items.length > 1 ? `E-transfers tagged ${first.tag}, no name` : /e-?\s?(tfr|transfer)/i.test(first.bankDesc) ? 'E-transfer, name not known' : first.bankDesc || 'Bank transfer';
  const dates = card.items.length === 1 ? day(first.date) : `${card.items.length} payments, ${day(card.items[card.items.length - 1].date)} to ${day(first.date)}`;
  const tags = [...new Set(card.items.map((i) => i.tag).filter(Boolean))];
  const isBank = card.kind === 'bank';
  const supplier = /^\s*supplier payment/i.test(card.suggest?.category || '');
  const pick = (category) => onSort(chosen, category, { remember: !isBank && named && remember, who: named ? first.who : '' });
  const names = [...new Set(card.items.flatMap((i) => maybe[i.key] || []))];
  const shown = find.trim()
    ? categories.filter((c) => c.toLowerCase().includes(find.trim().toLowerCase()))
    : group ? categories.filter(GROUPS.find((g) => g[0] === group)[1]) : [];
  const total = Math.round(first.amount * 100) / 100;
  const left = parts ? Math.round((total - parts.reduce((t, p) => t + (Number(p.amount) || 0), 0)) * 100) / 100 : 0;

  return (
    <div style={{ ...box, marginBottom: 10, borderLeft: `4px solid ${isBank ? '#e5636b' : '#d9a441'}` }}>
      <div onClick={onOpen} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onOpen(); }}
        style={{ display: 'flex', gap: 12, padding: '14px 16px', cursor: open ? 'default' : 'pointer', alignItems: 'center', flexWrap: 'wrap' }}>
        <input type="checkbox" aria-label={`Select ${title}`} checked={picked} onChange={onPick} onClick={(e) => e.stopPropagation()} style={{ width: 20, height: 20, flex: '0 0 auto', margin: 0, cursor: 'pointer' }} />
        <div style={{ flex: '1 1 200px', minWidth: 0 }}>
          <div style={{ fontWeight: 800, fontSize: 16, overflowWrap: 'anywhere' }}>{title}</div>
          <div style={{ ...muted, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <span>{dates}</span>
            {tags.map((t) => <span key={t} style={pill('#6ea8fe')}>{TAG_WORDS[t]}</span>)}
            {!isBank && <span style={pill('#d9a441')}>Counted as {card.current || (first.current ? 'mixed' : 'nothing')}</span>}
          </div>
        </div>
        <div style={{ fontSize: 20, fontWeight: 800 }}>{money(card.total)}</div>
        {!open && card.suggest && (
          <button style={{ ...go, padding: '8px 12px', fontSize: 13 }} disabled={busy} onClick={(e) => { e.stopPropagation(); pick(card.suggest.category); }}>✓ {card.suggest.category}</button>
        )}
      </div>

      {open && (
        <div style={{ borderTop: '1px solid var(--line)', padding: '12px 16px 16px' }}>
          <div style={{ marginBottom: 12, maxHeight: 230, overflowY: 'auto' }}>
            {card.items.map((i) => (
              <div key={i.key} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '4px 0', fontSize: 13, color: 'var(--charcoal)' }}>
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
          {supplier && <p style={{ ...muted, margin: '0 0 12px' }}>Filing a stock payment does not mark any supplier invoice paid. <a href="/admin/financial" style={{ textDecoration: 'underline' }}>Mark paid is on the Financial page.</a></p>}

          <div style={{ ...muted, marginBottom: 6 }}>{card.suggest ? 'Or it was:' : 'What was it?'}</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {GROUPS.filter(([, match]) => categories.some(match)).map(([label, match]) => {
              const only = categories.filter(match);
              return <button key={label} style={chip(group === label)} disabled={busy} onClick={() => { setFind(''); if (only.length === 1) pick(only[0]); else setGroup(group === label ? '' : label); }}>{label}</button>;
            })}
          </div>
          {shown.length > 0 && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10, padding: 10, borderRadius: 10, border: '1px dashed var(--line)' }}>
              {shown.map((c) => <button key={c} style={chip(false)} disabled={busy || !chosen.length} onClick={() => pick(c)}>{find ? c : shortName(c, group)}</button>)}
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 12 }}>
            <input value={find} onChange={(e) => { setFind(e.target.value); setGroup(''); }} placeholder="Search all categories" style={{ ...field, flex: '1 1 180px' }} />
            <button style={chip(false)} disabled={busy} onClick={async () => { const c = await onAddCategory(); if (c) pick(c); }}>+ New category</button>
            {isBank && card.items.length === 1 && <button style={chip(!!parts)} onClick={() => setParts(parts ? null : [{ category: '', amount: '' }, { category: '', amount: '' }])}>Split it</button>}
            <button style={chip(false)} onClick={onSkip}>Skip for now</button>
          </div>
          {!isBank && named && (
            <label style={{ ...muted, display: 'block', marginTop: 10 }}>
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> File future payments to {first.who} the same way
            </label>
          )}

          {parts && (
            <div style={{ marginTop: 12 }}>
              {parts.map((p, n) => (
                <div key={n} style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                  <select value={p.category} onChange={(e) => setParts(parts.map((x, i) => (i === n ? { ...x, category: e.target.value } : x)))} style={{ ...field, flex: '1 1 200px', background: 'var(--card)' }}>
                    <option value="">Category…</option>
                    {categories.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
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
      )}
    </div>
  );
}
