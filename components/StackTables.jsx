'use client';
import { useEffect } from 'react';

// The portal's tables are 760–1000px wide, so on a phone every one was read by
// dragging sideways with the column names off screen. This copies each column
// heading onto its cells (data-label) and marks the table `stack`; globals.css
// turns each row into a card under 700px. A table without a <thead> is left alone,
// and `data-nostack` opts one out.
export function labelTables(root) {
  for (const t of root.querySelectorAll('table.admin:not([data-nostack])')) {
    const head = t.tHead?.rows[t.tHead.rows.length - 1];
    if (!head) continue;
    const names = [];
    for (const th of head.cells) for (let i = 0; i < th.colSpan; i++) names.push(th.textContent.trim());
    if (!t.classList.contains('stack')) t.classList.add('stack');
    for (const section of [...t.tBodies, t.tFoot].filter(Boolean)) {
      for (const tr of section.rows) {
        let col = 0;
        for (const td of tr.cells) {
          const name = td.colSpan > 1 ? '' : names[col] || '';
          if (td.getAttribute('data-label') !== name) td.setAttribute('data-label', name);
          col += td.colSpan;
        }
      }
    }
  }
}

export default function StackTables() {
  useEffect(() => {
    let frame = 0;
    const run = () => { frame = 0; labelTables(document.body); };
    run();
    // Portal tables load, filter and page after mount.
    const mo = new MutationObserver(() => { if (!frame) frame = requestAnimationFrame(run); });
    mo.observe(document.body, { childList: true, subtree: true });
    return () => { mo.disconnect(); cancelAnimationFrame(frame); };
  }, []);
  return null;
}
