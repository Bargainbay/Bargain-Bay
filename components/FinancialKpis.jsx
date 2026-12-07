'use client';
// The Financial health cards, each one clickable to show what is inside it.
// All figures come from the server (financialDashboard) — nothing is recomputed
// here, so a breakdown can never disagree with the card it opens from.
import { useState } from 'react';
import { money } from '../lib/constants';
import { rollUp } from '../lib/category-picks';

const num = (v) => Number(v || 0);

function Table({ cols, rows, empty = 'Nothing in this period.' }) {
  if (!rows.length) return <p className="hint" style={{ margin: 0 }}>{empty}</p>;
  return (
    <div className="table-wrap" style={{ maxHeight: 360, overflow: 'auto' }}>
      <table className="admin">
        <thead><tr>{cols.map((c) => <th key={c.h} style={c.right ? { textAlign: 'right' } : null}>{c.h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i}>{cols.map((c) => <td key={c.h} style={c.right ? { textAlign: 'right', whiteSpace: 'nowrap' } : null}>{c.f(r)}</td>)}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function Line({ label, value, strong, note }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '6px 0', borderBottom: '1px solid var(--line-soft)', fontWeight: strong ? 700 : 400 }}>
      <span>{label}{note ? <span className="hint" style={{ marginLeft: 8, margin: 0 }}>{note}</span> : null}</span>
      <span style={{ whiteSpace: 'nowrap' }}>{value}</span>
    </div>
  );
}

export default function FinancialKpis({ d, periodLabel }) {
  const [open, setOpen] = useState(null);
  const k = d.kpis;
  const det = d.detail || {};
  const lines = det.lines || [];
  const missingCost = lines.filter((l) => l.cost == null && l.sku).length;
  const notCosts = d.notCosts || 0;
  const leftOut = d.leftOut || [];

  const cards = [
    { key: 'revenue', label: 'Sales', value: money(k.revenue), sub: 'invoiced, before HST' },
    { key: 'gross', label: 'Gross profit', value: money(k.grossProfit), sub: `${k.marginPct.toFixed(1)}% margin · cost of goods ${money(k.cogs)}` },
    { key: 'labor', label: 'Labour', value: money(k.labor || 0), sub: 'earned in this period, plus contractors' },
    { key: 'opex', label: 'Running costs', value: money(k.expenses), sub: 'bills for this period, before HST' },
    { key: 'net', label: 'Net profit', value: money(k.netProfit), sub: 'gross − labour − running costs' },
    { key: 'inv', label: 'Stock on hand', value: money(k.inventoryCost), sub: 'what it cost us' }
  ];

  let body = null;
  if (open === 'revenue') {
    body = (<>
      <p className="hint" style={{ marginTop: 0 }}>Sales in {periodLabel}, before HST, excluding sellers&apos; share. {det.orders.length} orders.</p>
      <Table rows={det.orders} cols={[
        { h: 'Order', f: (r) => r.ref }, { h: 'Date', f: (r) => r.day }, { h: 'Customer', f: (r) => r.who },
        { h: 'Status', f: (r) => r.status }, { h: 'Pre-tax', right: true, f: (r) => money(r.amount) }]} />
    </>);
  } else if (open === 'gross') {
    body = (<>
      <p className="hint" style={{ marginTop: 0 }}>Revenue {money(k.revenue)} − cost of goods {money(k.cogs)} = <strong>{money(k.grossProfit)}</strong>. Cost of goods is the unit cost of what sold, line by line.
        {missingCost > 0 ? <> <strong>{missingCost} line{missingCost === 1 ? '' : 's'} have no cost on record</strong> and count as pure profit.</> : null}</p>
      <Table rows={lines} cols={[
        { h: 'Order', f: (r) => r.ref }, { h: 'Unit', f: (r) => r.title || r.sku || '—' },
        { h: 'Price', right: true, f: (r) => money(r.price) },
        { h: 'Cost', right: true, f: (r) => (r.cost == null ? (r.sku ? 'missing' : '—') : money(r.cost)) },
        { h: 'Profit', right: true, f: (r) => money(r.price - num(r.cost)) }]} />
    </>);
  } else if (open === 'labor') {
    const others = (det.expenseRows || []).filter((r) => r.isWage && r.category !== 'Wages earned');
    body = (<>
      <p className="hint" style={{ marginTop: 0 }}>Pay <strong>earned</strong> in {periodLabel}, whenever it is sent: clocked hours and pay entered as owed. Somebody who never clocks counts when paid. {money(k.wagesPaid)} of wage payments went out in this period. See <a href="/admin/payroll" style={{ textDecoration: 'underline' }}>Payroll</a>.</p>
      <Table rows={d.wages || []} cols={[{ h: 'Person', f: (r) => r.name }, { h: 'Earned', right: true, f: (r) => money(r.earned) }]} />
      {others.length > 0 && (<>
        <h3 style={{ margin: '14px 0 6px' }}>Contractors, commission and piece work</h3>
        <Table rows={others} cols={[
          { h: 'Date', f: (r) => r.day }, { h: 'What', f: (r) => r.category }, { h: 'Paid to', f: (r) => r.vendor || '—' },
          { h: 'Amount', right: true, f: (r) => money(r.amount) }]} />
      </>)}
      <Line label="Labour" value={money(k.labor || 0)} strong />
      <h3 style={{ margin: '14px 0 6px' }}>Wage payments sent (for reference, not what is counted)</h3>
      <Table rows={det.wagePayments || []} cols={[
        { h: 'Date', f: (r) => r.day }, { h: 'Paid to', f: (r) => r.vendor || '—' }, { h: 'Amount', right: true, f: (r) => money(r.amount) }]} />
    </>);
  } else if (open === 'opex') {
    body = (<>
      {notCosts > 0 && (
        <p className="hint" style={{ marginTop: 0 }}>
          <strong>{money(notCosts)} left out</strong> because it is money moving, not a cost: stock payments (the unit is a cost when it sells), owner draws, loan repayments, tax payments, paybacks and money passed on.
          {' '}{leftOut.map((e) => `${e.category} ${money(e.amount)}`).join(' · ')}
        </p>
      )}
      <h3 style={{ margin: '14px 0 6px' }}>By category</h3>
      <Table rows={rollUp(d.expensesByCategory).flatMap((m) => m.subs.map((x) => ({ ...x, main: m.main, mainAmount: m.amount })))} cols={[{ h: 'Main category', f: (r) => `${r.main} (${money(r.mainAmount)})` }, { h: 'Subcategory', f: (r) => r.sub }, { h: 'Amount', right: true, f: (r) => money(r.amount) }]} />
      <h3 style={{ margin: '14px 0 6px' }}>Every cost counted, biggest first</h3>
      <Table rows={(det.expenseRows || []).filter((r) => !r.isWage)} cols={[
        { h: 'Counted on', f: (r) => r.day }, { h: 'Category', f: (r) => r.category }, { h: 'Vendor', f: (r) => r.vendor || '—' },
        { h: 'Note', f: (r) => r.note }, { h: 'Before HST', right: true, f: (r) => money(r.amount) }]} />
    </>);
  } else if (open === 'net') {
    body = (<>
      <Line label="Sales (before HST)" value={money(k.revenue)} />
      <Line label="− Cost of goods sold" value={money(k.cogs)} />
      <Line label="= Gross profit" value={money(k.grossProfit)} strong />
      {k.otherIncome > 0 && <Line label="+ Scrap and other income" value={money(k.otherIncome)} />}
      <Line label="− Labour" value={money(k.labor || 0)} />
      <Line label="− Running costs" value={money(k.expenses)} />
      <Line label="= Net profit" value={money(k.netProfit)} strong />
      <p className="hint" style={{ marginTop: 10 }}>The same figure as the Sales dashboard and the <a href="/admin/monthly-pnl" style={{ textDecoration: 'underline' }}>Monthly P&amp;L</a>. Costs are before HST, in the month each bill is for. Corporate tax, depreciation and a warranty allowance are not taken off.</p>
    </>);
  } else if (open === 'inv') {
    const inv = d.inventory || {};
    body = (<>
      <p className="hint" style={{ marginTop: 0 }}>What the unsold stock cost us: {inv.units} units, {inv.unitsWithCost} with a cost recorded. Priced to sell at {money(inv.suggestedValue || 0)}.</p>
      <Table rows={inv.byCategory || []} cols={[
        { h: 'Category', f: (r) => r.category }, { h: 'Units', right: true, f: (r) => r.units },
        { h: 'Cost', right: true, f: (r) => money(r.cost) }, { h: 'Listed at', right: true, f: (r) => money(r.suggested) },
        { h: 'Profit', right: true, f: (r) => money(r.profit) }]} />
    </>);
  }
  const current = cards.find((c) => c.key === open);
  const monthNote = d.short && d.monthOnly.carriers > 0 && (open === 'net' || open === 'opex') ? (
    <p className="hint" style={{ marginTop: 10 }}>{money(d.monthOnly.carriers)} of carrier bills dated in {periodLabel} is judged in the month view, not here.</p>
  ) : null;
  const rent = d.rent || { counted: 0, paid: 0 };
  const rentNote = (rent.counted > 0 || rent.paid > 0) && (open === 'net' || open === 'opex') ? (
    <p className="hint" style={{ marginTop: 10 }}>Rent is counted by the day: <strong>{money(rent.counted)}</strong> belongs to {periodLabel}; {money(rent.paid)} was paid for it. Rent not yet paid is not counted.</p>
  ) : null;

  return (
    <>
      <div className="dash-kpis">
        {cards.map((c) => (
          <button key={c.key} type="button" onClick={() => setOpen(open === c.key ? null : c.key)}
            className="kpi-card" aria-expanded={open === c.key}
            style={{ textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit', outline: open === c.key ? '2px solid var(--accent, #3ddc97)' : 'none' }}>
            <div className="kpi-value">{c.value}</div>
            <div className="kpi-label">{c.label}</div>
            {c.sub ? <div className="kpi-sub">{c.sub}</div> : null}
            <div className="kpi-sub" style={{ opacity: .7 }}>{open === c.key ? 'Hide breakdown ▴' : 'See breakdown ▾'}</div>
          </button>
        ))}
      </div>
      {current && (
        <div className="panel" style={{ marginTop: 14 }}>
          <h2 style={{ marginTop: 0, color: 'var(--charcoal)' }}>{current.label} · {periodLabel}</h2>
          {rentNote}
          {monthNote}
          {body}
        </div>
      )}
    </>
  );
}
