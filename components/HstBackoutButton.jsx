'use client';
import { useState } from 'react';

export default function HstBackoutButton({ expect, hst }) {
  const [state, setState] = useState({ busy: false, msg: '' });
  async function go() {
    if (!window.confirm(`Back out HST on ${expect} invoices (${hst} HST)? Totals do not change.`)) return;
    setState({ busy: true, msg: '' });
    try {
      const r = await fetch('/api/admin/hst-backout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expect }) });
      const j = await r.json();
      setState({ busy: false, msg: r.ok ? `Done: ${j.done} invoices, ${j.hstAdded} HST stated. ${j.failed?.length || 0} failed, ${j.skipped?.length || 0} left alone. Reload to see the page empty.` : (j.error || 'Failed') });
    } catch (e) { setState({ busy: false, msg: e.message }); }
  }
  return (<div style={{ margin: '12px 0' }}>
    <button className="btn" disabled={state.busy} onClick={go}>{state.busy ? 'Working…' : `Back out HST on ${expect} invoices`}</button>
    {state.msg && <p style={{ marginTop: 8 }}><b>{state.msg}</b></p>}
  </div>);
}
