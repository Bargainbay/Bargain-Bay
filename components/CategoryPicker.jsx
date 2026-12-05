'use client';
// Choosing a category: your most used as one-tap buttons, then a group, then the detail, or type a few letters.
// CategoryButtons is the panel itself; CategoryPicker is a button that opens it, where a dropdown used to be.
import { useRef, useState } from 'react';
import { findCategories, groupsFor, shortName } from '../lib/category-picks';

const chip = (on) => ({ padding: '9px 14px', borderRadius: 999, border: `1px solid ${on ? 'var(--charcoal)' : 'var(--line)'}`, background: on ? 'var(--charcoal)' : 'transparent', color: on ? 'var(--card)' : 'var(--charcoal)', fontSize: 14, cursor: 'pointer', fontWeight: 600 });
const field = { padding: '9px 11px', borderRadius: 10, border: '1px solid var(--line)', background: 'transparent', color: 'var(--charcoal)', fontSize: 14 };
const label = { fontSize: 13, color: 'var(--muted)', margin: '0 0 6px' };
const row = { display: 'flex', gap: 8, flexWrap: 'wrap' };

export function CategoryButtons({ categories, picks = [], value = '', onPick, disabled = false, autoFocus = false, children }) {
  const [group, setGroup] = useState('');
  const [find, setFind] = useState('');
  const groups = groupsFor(categories);
  const found = findCategories(categories, find);
  const shown = find.trim() ? found : groups.find(([g]) => g === group)?.[1] || [];
  const pick = (c) => { setFind(''); setGroup(''); onPick(c); };
  const button = (c, text = c, style = chip(c === value)) => <button type="button" key={c} style={style} disabled={disabled} onClick={() => pick(c)}>{text}</button>;
  return (
    <div>
      {picks.length > 0 && (
        <div style={{ marginBottom: 12 }}>
          <div style={label}>Most used</div>
          <div style={row}>{picks.map((c) => button(c))}</div>
        </div>
      )}
      <div style={label}>By kind</div>
      <div style={row}>
        {groups.map(([g, list]) => (
          <button type="button" key={g} style={chip(group === g)} disabled={disabled} aria-expanded={list.length > 1 ? group === g : undefined}
            onClick={() => { setFind(''); if (list.length === 1) pick(list[0]); else setGroup(group === g ? '' : g); }}>{g}</button>
        ))}
      </div>
      <div style={{ ...row, alignItems: 'center', marginTop: 12 }}>
        <input value={find} autoFocus={autoFocus} aria-label="Find a category" placeholder="Or type to find it"
          onChange={(e) => { setFind(e.target.value); setGroup(''); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (found.length && !disabled) pick(found[0]); } }}
          style={{ ...field, flex: '1 1 180px' }} />
        {children}
      </div>
      {shown.length > 0 && (
        <div style={{ ...row, marginTop: 10, padding: 10, borderRadius: 10, border: '1px dashed var(--line)' }}>
          {shown.map((c) => button(c, find.trim() ? c : shortName(c, group)))}
        </div>
      )}
      {find.trim() && !found.length && <div style={{ ...label, marginTop: 8 }}>No category matches that.</div>}
    </div>
  );
}

/** `extras` are choices that are not categories, e.g. "Any category" on a filter: [value, text]. */
export default function CategoryPicker({ categories, picks, value = '', onChange, placeholder = 'Category…', extras = [], disabled = false, style, ariaLabel }) {
  const ref = useRef(null);
  const [open, setOpen] = useState(false);
  const show = () => { setOpen(true); ref.current?.showModal(); };
  const close = () => ref.current?.close();
  const choose = (v) => { close(); onChange(v); };
  const text = extras.find(([v]) => v === value)?.[1] || value || placeholder;
  return (
    <>
      <button type="button" disabled={disabled} onClick={show} aria-label={ariaLabel} aria-haspopup="dialog"
        style={{ ...field, background: 'var(--card)', cursor: 'pointer', textAlign: 'left', display: 'inline-flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', ...style }}>
        <span style={{ overflowWrap: 'anywhere' }}>{text}</span><span aria-hidden="true">▾</span>
      </button>
      <dialog ref={ref} onClose={() => setOpen(false)} onClick={(e) => { if (e.target === ref.current) close(); }}
        style={{ padding: 0, border: '1px solid var(--line)', borderRadius: 14, background: 'var(--card)', color: 'var(--charcoal)', width: 'min(560px, calc(100vw - 24px))', maxHeight: 'calc(100vh - 40px)', textAlign: 'left', whiteSpace: 'normal' }}>
        {open && (
          <div style={{ padding: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 10 }}>
              <b style={{ fontSize: 16 }}>Pick a category</b>
              <button type="button" style={chip(false)} onClick={close}>Close</button>
            </div>
            {extras.length > 0 && <div style={{ ...row, marginBottom: 12 }}>{extras.map(([v, t]) => <button type="button" key={v} style={chip(v === value)} onClick={() => choose(v)}>{t}</button>)}</div>}
            <CategoryButtons categories={categories} picks={picks} value={value} onPick={choose} />
          </div>
        )}
      </dialog>
    </>
  );
}
