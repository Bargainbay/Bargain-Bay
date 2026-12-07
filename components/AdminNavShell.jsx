'use client';
import { useState } from 'react';

// On a phone the portal's forty-odd tabs wrapped into a full screen of links
// above every page. There they fold behind one button naming the page you are on;
// search and the clock stay visible. Desktop is unchanged.
export default function AdminNavShell({ current, collapse, children }) {
  const [open, setOpen] = useState(false);
  return (
    <nav className={'admin-nav' + (collapse ? ' collapsible' : '') + (open ? ' open' : '')}>
      {collapse && (
        <button type="button" className="btn admin-nav-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? '✕ Close' : `☰ ${current || 'Menu'}`}
        </button>
      )}
      {children}
    </nav>
  );
}
