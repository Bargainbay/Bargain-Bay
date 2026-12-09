'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import PendingBadge from './PendingBadge';
import { searchPages } from '../lib/nav-registry';

// The grouped owner/sales nav plus the ⌘K "go to a page" box. Built from
// lib/nav-registry.js, so the menu and the search can never disagree.
// A group with several pages opens a dropdown; a standalone tab is a plain link.
export default function NavMenu({ groups, pages, active, showRecordSearch }) {
  const [open, setOpen] = useState(null);       // group key whose dropdown is open
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const [focus, setFocus] = useState(false);
  const root = useRef(null);
  const box = useRef(null);

  const activeGroup = (pages.find((p) => p.key === active) || {}).group;
  const hits = useMemo(() => searchPages(pages, q).slice(0, 8), [pages, q]);
  const rows = useMemo(() => {
    const r = hits.map((p) => ({ href: p.href, label: p.label, sub: (groups.find((g) => g.key === p.group) || {}).label }));
    if (showRecordSearch && q.trim().length >= 2) {
      r.push({ href: '/admin/search?q=' + encodeURIComponent(q.trim()), label: 'Search records for “' + q.trim() + '”', sub: 'customers, orders, invoices, quotes' });
    }
    return r;
  }, [hits, q, groups, showRecordSearch]);

  useEffect(() => { setHi(0); }, [q]);
  useEffect(() => {
    const down = (e) => { if (root.current && !root.current.contains(e.target)) { setOpen(null); setFocus(false); } };
    const key = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); box.current && box.current.focus(); }
      if (e.key === 'Escape') { setOpen(null); setFocus(false); box.current && box.current.blur(); }
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, []);

  const go = (row) => { if (row) window.location.href = row.href; };
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, rows.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); go(rows[hi]); }
  };

  return (
    <div className="nav-menu" ref={root}>
      {groups.map((g) => {
        const items = pages.filter((p) => p.group === g.key);
        if (g.href) {
          if (!items.length) return null;
          return <a key={g.key} href={g.href} className={'admin-nav-link' + (activeGroup === g.key ? ' active' : '')}>{g.label}</a>;
        }
        if (!items.length) return null;
        const on = open === g.key;
        return (
          <div key={g.key} className="nav-group">
            <button type="button" aria-haspopup="true" aria-expanded={on}
              className={'admin-nav-link nav-group-btn' + (activeGroup === g.key ? ' active' : '')}
              onClick={() => { setOpen(on ? null : g.key); setFocus(false); }}>
              {g.label} <span aria-hidden="true" className="nav-caret">▾</span>
              {g.key === 'home' && <PendingBadge url="/api/team?summary=1" field="total" />}
              {g.key === 'customers' && <PendingBadge />}
            </button>
            {on && (
              <div className="nav-drop" role="menu">
                {items.map((p) => (
                  <a key={p.key} href={p.href} role="menuitem" className={'nav-drop-item' + (p.key === active ? ' active' : '')}>
                    {p.label}
                    {p.key === 'team' && <PendingBadge url="/api/team?summary=1" field="total" />}
                    {p.key === 'resellers' && <PendingBadge />}
                  </a>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <div className="nav-search">
        <input ref={box} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey}
          onFocus={() => { setFocus(true); setOpen(null); }} autoComplete="off"
          placeholder="Go to a page… (⌘K)" aria-label="Find a page" />
        {focus && q.trim() && (
          <div className="nav-results" role="listbox">
            {rows.length === 0 && <div className="nav-result-none">No page matches “{q}”.</div>}
            {rows.map((r, i) => (
              <a key={r.href + i} href={r.href} role="option" aria-selected={i === hi}
                className={'nav-result' + (i === hi ? ' hi' : '')} onMouseEnter={() => setHi(i)}>
                <span>{r.label}</span><small>{r.sub}</small>
              </a>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
